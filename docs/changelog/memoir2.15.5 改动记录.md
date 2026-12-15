# memoir 2.15.5 改动记录

日期：2026-12-16
范围：读盘超时从 15 秒放到 45 秒，超时不再伪装成「生成失败」
前置版本：2.15.4（`b149df1`）

---

## 一、目的

让「读整份聊天文件」这一件事，在长聊天上能读完；读不完时，报出来的原因是真的原因。

## 二、现象

实机（手机端，粉苹果主题）：

- 提示「下一批 315–329 还差 12 楼」，说明还没到该总结的时候；
- 突然弹窗「上次自动总结失败：signal timed out」，工作台变成「已暂停」。

用户的第一反应是「明明还差很多楼，为什么总结失败」。实际上触发动作不是总结，是每次生成完都会做的那次对账（读盘确认上一批隐藏有没有落盘）。

## 三、根因

三层，叠在一起才变成「莫名其妙暂停」。

### 3.1 15 秒对长聊天不够

`automation-host-adapter.js` 的 `read()` 写死 `AbortSignal.timeout(15000)`。

实测一份 25.8MB / 242 楼的存档（`聘江山·前传`）：读盘 102ms + 逐行 parse 53ms + 签名 2ms ≈ 160ms（PC Node）。所以慢的不是算，是**传 26MB 和等后端**。手机端一趟 3-8 秒，撞上流式生成还要排队，15 秒经常不够。

### 3.2 超时被当成了「生成失败」

`AbortSignal.timeout` 抛的是 `DOMException`，`code === 23`（数字），`name === "TimeoutError"`。

- `read()` 只处理 `!response.ok`，浏览器异常直接冒泡；
- `automation-service.js` 的 reason 判定是 `typeof error.code === "string" ? error.code : "generation-failed"`，数字 23 不满足，落到 `generation-failed`；
- 弹窗拿 `error.status || error.code || …`，于是显示 `[错误代码: 23]`。

### 3.3 收尾核对又读一次，把原因覆盖掉

`automation-service.js` 的收尾核对有一个跳过名单：`["another-tab", "stale-tab", "read-failed", "save-unconfirmed"]`。本次的 reason 是 `generation-failed` 或 `23`，都不在名单里，于是再读一次整份存档、再超时一次，`config.reason = failure.code || "save-unconfirmed"` 把原本的原因覆盖掉。

### 3.4 硬暂停

`config.paused = true` 是这一段的固定动作，`aborted` 只在用户主动取消时为真；读文件用的是独立 signal，所以不可能被判成 `cancelled`。于是一次读盘超时 = 自动任务停摆。

## 四、改法

### 4.1 常量

`automation-host-adapter.js` 顶部，回读常量下面：

```js
// 读整份聊天文件的上限（毫秒）。实测 25MB / 242 楼，手机端一趟 3-8 秒，
// 撞上流式生成还要排队。15 秒太紧，45 秒是留足后的值。
const READ_TIMEOUT_MS = 45_000;
```

`READBACK_TIMEOUT_MS` / `READBACK_INTERVAL_MS` 没动——那是保存后回读的轮询预算，和单次读盘上限是两件事。

### 4.2 `read()` 包错

```js
async function read(target) {
    try {
        const response = await fetcher(…, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
        if (!response.ok) throw automationError("read-failed");
        const data = await response.json();
        if (!Array.isArray(data) || !data[0]?.chat_metadata) throw automationError("read-failed");
        return { store: …, messages: data.slice(1) };
    } catch (error) {
        if (typeof error?.code === "string") throw error;
        if (error?.name === "TimeoutError" || error?.name === "AbortError") {
            const wrapped = automationError("read-timeout");
            wrapped.cause = error;
            throw wrapped;
        }
        throw error;
    }
}
```

三个判断的理由：

- **`typeof error?.code === "string"` 而不是 `if (error?.code)`**：`DOMException` 的 `code` 是数字 23，真值。用布尔判断会把超时误认成「自家码」直接透传，等于没包。
- **`response.json()` 也在 try 里**：`AbortSignal.timeout` 覆盖到 body 读完，超时也会在 `json()` 处 reject，不只是 fetch 那一行。
- **只包 timeout**：`TypeError`（网络断、CORS）原样冒泡，不改变现有行为，也不给别的问题贴错标签。

### 4.3 跳过名单

```js
![
    "another-tab",
    "stale-tab",
    "read-failed",
    "read-timeout",
    "save-unconfirmed",
].includes(config.reason)
```

这条不加，4.2 就白做——超时后会再读一次 25MB、再超时一次。

### 4.4 文案

`i18n/zh-cn.json` / `en-us.json` 各加一条 `automation.reason.read-timeout`：

> 读取聊天文件超时。长聊天的存档很大，读盘会慢一些，进度没有丢，请稍后重试。

`automation-ui.js` 的 `reasonText` **不用改**：它按 `automation.reason.${code}` 取，key 存在就显示。`automation-service.js` 的 reason 判定**也不用改**：新码是字符串，`typeof` 判断自动成立。

### 4.5 分支存档

`branch-memory-service.js` 的 `readChatMemory` 同样是整份聊天、同样 15 秒，同步改到 45 秒。它有 `try/catch` 返回 `{ ok: false, reason: "read-failed" }`，不需要改错误码。

## 五、坑点

- **数字码 23 的误判**：`typeof error?.code === "number"` 的情况下一切正常，但如果哪天某个库抛出带字符串 code 的非自家错误，会被透传。目前仓库内只有 `automationError` 产生字符串 code，接受。
- **中间态**：工作台状态行会显示中文，但失败弹窗仍显示 `read-timeout` + `[错误代码: read-timeout]`，因为 `notifySummaryStatus` 直接吃 `error.message`。文案统一留到 2.15.10。
- **文案不能提前承诺重试**：本版还没有退避重试（那是 2.15.8 的 ⑤），所以写「请稍后重试」而不是「会自动重试」。
- **45 秒仍然会超**：26MB 在极端慢的手机上确实可能读不完。本版只是把「经常超」变成「偶尔超」，根治靠 ⑤（静默退避重试）和 ⑨（不再每次全量读盘）。

## 六、影响面

- `read()` 的所有调用方（7 处读盘 + `save()` 内部回读）统一继承新错误码；`save()` 的 `catch` 里 `failure.code || "save-unconfirmed"` 现在可能得到 `read-timeout`，比原来的 `save-unconfirmed` 更准确。
- 错误码从数字 23 变成字符串，`lastError.code` 存的是 `"read-timeout"`，控制台和诊断里能直接读。
- 不改 metadata 结构、不改状态机、不改 UI 布局。
- 分支存档读盘上限同步放宽，只影响「父聊天记忆预览」的等待时长上限。

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 263 例全绿（HEAD 原版实测 259 例，本次 +4） |
| 新增用例 | adapter 3 例（超时两种 name / 网络错误不重贴标签 / 自家码透传）、integration 1 例（超时后 reason 正确且只读一次） |
| 语法 | 改动 3 个源文件 `node --check` 通过 |
| i18n | 静态扫描 432 key 无缺失，另新增 1 条动态 key（中英各一） |
| 布局 | 仅存量 `settingsPage: div open=99 close=100` |

**基线纠正**：2.15.4 的记录写「37 文件 265 例」，实测 HEAD 为 259 例。本次用 `git stash` 对原版跑了完整一轮确认，263 = 259 + 4，没有漏跑。旧记录的数字偏大 6，原因未查明，后续以实测为准。

## 八、未做

- **⑩ 取消**：原计划改 `sourceSignature`，查证后是伪需求。仓库里已有 `visibilitySignature`（`adapter.js:45`）专门负责「只比可见性」；`sourceSignature` 含 `mes` 全文是因为它要承担 `validateDraft` 的「原文是否被改」校验，改成位图会拆掉这道保护。改它只省 2ms，在 26MB 传输面前没有意义。
- **⑤ 未做**：本版仍是一次失败就暂停。静默退避重试在 2.15.8。
- **⑥/⑬ 未做**：弹窗文案与外观统一在 2.15.10。