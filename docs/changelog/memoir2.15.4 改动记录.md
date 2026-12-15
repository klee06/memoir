# memoir 2.15.4 改动记录

日期：2026-12-16
范围：请求日志带上聊天名，混排时能一眼分出归属
前置版本：2.15.3（`9263c75`）

---

## 一、目的

排查时要知道「这条记录是不是当前这个聊天的」。

## 二、现象

请求日志固定 8 条、全酒馆共享。在 A 聊天连着试几次再切到 B，B 里看到的 8 条混着 A 的记录。

真正的影响不在面板里，而在**把诊断贴出来的时候**：看到「22:09 自动总结 · ok」很容易当成当前聊天的成功，实际是另一个聊天跑出来的。判断一错，后面的排查全歪。

## 三、根因

不是缺陷，是设计时只考虑了单聊天场景。`recordRequest()` 只收 `kind / ok / ms / model / provider / code / message / promptChars / replyChars / attempt`，没有任何归属信息。

## 四、改法

### 4.1 存一个 `chat`

```js
export function currentChatLabel() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const id = String(ctx?.chatId || "").trim();
        return id ? id.split(" - ")[0].trim() : "";
    } catch {
        return "";
    }
}
```

`chatId` 形如「聘江山·前传 - 2026-11-30@01h33m05s948ms」，取「 - 」前半段就是人认得的那部分。入库时 `short(chat, 12)`，超长截断带省略号。

**不 import `core/context.js`。** 那个模块 import 了 `/scripts/extensions.js`，而这个 service 目前是零依赖纯模块，node 里能直接跑测试。为一个字段把整条依赖链拖进来不划算。

### 4.2 什么时候取

在 `runSummaryProvider` 的**入口**取，一次请求（含重试）共用一个值：

```js
const chat = currentChatLabel();
return withTransportRetry(
    (attempt) => runSummaryProviderOnce(request, settings, { ...options, attempt, chat }),
    { signal: options.signal },
);
```

不在 `recordRequest` 里取。自动总结跑几十秒到一分多钟，用户很可能在等待时切到别的聊天看东西——结束时再取，标签就记到别人头上了。这正好是最需要标签准确的场景，不能在这里省事。

### 4.3 什么时候显示

```js
export function hasMultipleChats(list) {
    const names = new Set((list || []).map((i) => String(i?.chat || "").trim()).filter(Boolean));
    return names.size > 1;
}
```

只有混了不同聊天才在每行尾部标名字。全是同一个聊天时每行重复同一个名字只是噪声——和「日期只在跨天时加」是同一个判断，代码里两处挨着写。

### 4.4 三个消费点

| 位置 | 处理 |
| --- | --- |
| `panel.js` 列表渲染 | 状态行尾部追加 `<span class="cc-reqlog-chat">· 名字</span>`，淡灰、`0.92em` |
| `panel.js` 复制诊断 | `formatRequestLog()` 行尾追加，` · 名字` |
| `panel.js` 标签页角标 | 不变，仍按总条数算 |

## 五、坑点

- **标签会挤宽状态行**。状态行原本只有「成功 / 失败（code）」，空间富余；但失败 + 全角括号 + 长度 12 的聊天名，在 390px 下理论上能挤到换行。实测最常见形态（成功 + 8 字内聊天名）不换行，接受。
- **`SillyTavern` 全局不存在时**（测试环境、未来 API 变动）返回空串，`recordRequest` 存 `""`，显示时跳过，行为完全退回 2.15.3。不抛错。
- **重试共享同一个标签**：`withTransportRetry` 的重试走同一个 `chat`，符合「同一次用户操作」的语义。

## 六、影响面

- 存储结构只增字段，`memoir:requestLog:v1` 的 key 不变，8 条上限不变，总量多约 0.2KB。旧记录没有 `chat`，`hasMultipleChats` 会忽略它们，不会出现「升级后突然全标名字」。
- `recordRequest` 的签名放宽（新增可选 `chat`），现有调用点只有 `provider-router.js` 两处，都已传。
- 控制台日志一个字没动：仍是内存 200 条、落盘 20 条。

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 265 例全绿（2.15.3 为 262 例） |
| 新增用例 | `request-log` 3 例（解析 / 显示判据 / 截断） |
| 语法 | 改动 3 个文件 `node --check` 通过 |
| i18n | 432 key 无缺失（本次不新增文案） |
| 视觉 | 多聊天 / 单聊天 / 深色三段对照，390px 不换行 |

## 八、未做

- 没有按聊天分桶存储。总配额仍 8 条，多聊天时会互相挤——但标签已经能分辨，分桶会带来 key 膨胀和旧记录迁移，收益不成比例。
- `origin/main` 仍是空的 Initial commit，默认分支是 feat 分支，安装链路不受影响，按判断不动。