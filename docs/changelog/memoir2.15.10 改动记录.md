# Memoir 2.15.10 改动记录 — 一次抽风不该停掉自动化

## 一、问题现象

2.15.9 装好后，237-238 正常就绪，`check start` → `check end result=ran`，自动化确实跑起来了。四分钟后界面变成「已暂停」。

请求日志：

```
05:22:15 · 120.0s · 失败 timeout · 总结接口超过 120 秒没有响应
05:24:15 · 118.0s · 重试 · 失败 20 · signal is aborted without reason
```

## 二、根因（两个，叠在一起）

**根因一：两层超时打架，这次重试从一开始就没有机会。**

- 单次请求上限 `REQUEST_TIMEOUT_MS = 120_000`（`providers/custom-provider.js:5`）
- 整次生成上限 `GENERATION_TIMEOUT_MS = 240_000`（`automation-service.js:25`），包住「首试 + 等 2 秒 + 重试」

首试吃满 120 秒，总预算只剩 120 秒。而重试自己也要跑满 120 秒才判超时——它永远差那 2 秒，必被总预算掐死。

时间线（秒级吻合）：

| 时刻 | 事件 |
| --- | --- |
| 05:20:15 | `check start` → 首试开始，240 秒总预算起算 |
| 05:22:15 | 首试跑满 120 秒，判 `timeout` |
| 05:22:17 | 传输层认为超时可重试，2 秒后重试 |
| 05:24:15 | 总预算到点（05:20:15 + 240s）→ `onTimeout()` → `controller.abort()` |
| 05:24:15 | 重试的 fetch 被掐，抛 `AbortError`（跑了 118 秒） |
| 05:24:15 | 上层拿到 `timeout` 码 → 生成类失败 → `paused = true` |

`transport-retry.js` 自己的原则写得很清楚：「只给再试一次很可能就成的错误第二次机会」。而跑满 120 秒零输出恰恰是「再试也不会成」的那种，却被列进了可重试名单。

**根因二：一次失败就永久暂停。**

生成类失败一律 `paused = true`。暂停后只有 `execute()` 能解除，而进 `execute()` 又要先过暂停检查——用户不手动点，自动化就停在那儿了。

## 三、改法

**改动一：超时不再重试（`src/services/transport-retry.js`）**

```js
// 这个码的来历是「跑满 120 秒一个字都没吐」，不是「几秒内被拒」。
if (code === "timeout") return { retryable: false, reason: "timeout" };
```

429 / 5xx / 网络瞬断仍然重试——它们几秒内就失败，240 秒预算的余量够用。

**改动二：接口类失败连续两次才暂停（`src/services/automation-service.js`）**

新增模块级计数器 `generationFailures`，三处清零：

- 一批真的生成出来（`processRange` 返回之后）
- 换聊天（`chatChanged()`）
- 用户点恢复（`resetGenerationFailures()`）

失败时：

```js
if (isTransientGenerationFailure(failureCode, error)) {
    generationFailures += 1;
    if (generationFailures < 2) {
        config.paused = false;
        config.status = config.pending ? "awaiting-review" : "waiting";
        config.reason = "";
        notify();
        return;
    }
} else {
    generationFailures = 0;
}
```

**改动三：区分「接口抖动」与「确定性失败」（新增 `isTransientGenerationFailure()`）**

只有这几个码算抖动：`timeout`、`generation-failed`、`empty-response`、`relay-empty`、`relay-http` 的 429/5xx。

其余（`source-changed`、`settings-changed`、`injection-disabled`、`provider-incomplete`、锁冲突）**立刻停**。它们重试一百次结果一样，糊成「等下次再试」反而把真问题藏起来。

这一条是改到一半被测试逼出来的：第一版把所有失败都纳入「连续两次」，结果三条用例立刻红——它们期待 `reason` 是 `source-changed` / `settings-changed` / `injection-disabled`，而新逻辑把 `reason` 清空了。测试是对的，改的是代码。

## 四、为什么不清零就白改

`generationFailures` 如果只在失败时累加、成功时不清零，那么：

- 第一批成功（计数还是旧值 1）
- 第二批失败一次 → 计数变 2 → 立刻暂停

等于「成功也拦不住暂停」，比不改还糟。所以清零点的位置比计数本身更重要：

- **不能放在 `execute()` 开头**：一进去就清零，退化成无限重试（2.15.8 踩过一模一样的坑，那时是 `retryCount`）。
- **不能放在 `forceCheck` 的「清灰」块里**：每次触发都清，`generationFailures` 永远攒不到 2，接口彻底坏了也会每句话都试一次。
- **放在 `processRange` 之后**才对：那一刻这一批确实生成成功了。

## 五、对其他正常功能的影响

| 功能 | 影响 |
| --- | --- |
| 原文被改 / 设置被改 / 注入不可用 | 行为完全不变，仍立刻暂停并写明原因 |
| 用户主动取消 | 走 `cancelled` / `request-aborted` 分支，不消耗这次机会 |
| 读盘失败 | 走 `retryDelays`，与生成计数互不相干 |
| 空回重试（`retry-policy`） | 不动，它管的是「通了但内容空」 |
| 429 / 5xx / 断网 | 仍然重试一次，行为不变 |
| 手动操作、撤销、隐藏、注入 | 完全不经过这条分支 |

## 六、验证

- 全量 37 文件 **279 例全绿**（2.15.9 基线 277 + 新增 2）
- 新增用例：
  - `一次生成失败不暂停，连续第二次才停`
  - `点恢复会把连续失败计数一起清零`
- 改写用例：
  - `超时算可重试` → `超时不重试`
  - `没被取消的失败照常报出来` → 断言「第一次不停、第二次停」，保留留痕要求
- i18n 未新增 key（本次复用了接口自己抛的中文消息，434 引用全部对齐）

## 七、残留

- `GENERATION_TIMEOUT_MS = 240_000` 现在是纯兜底，正常路径 120 秒就结束了。要不要降到 150 秒（120 + 2 + 缓冲）可以再议，但那是体验优化，不是缺陷。
- 单次超时 120 秒本身偏长。你的成功记录是 8.9s / 39.9s / 42.9s，正常都在 45 秒内。压到 90 秒能更早收场，但会误伤长输入（8,256 字那条要 40 秒），暂不动。
- 连续失败的计数只在内存里，刷新页面就归零。这是有意的：刷新本来就该算「重新开始」。