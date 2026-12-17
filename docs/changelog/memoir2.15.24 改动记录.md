# memoir 2.15.24 改动记录

> 上一版（2.15.22/23）把「该不该清灰」收成了一份实现；这一版收的是那份实现的判据，
> 以及它旁边几份各自为政的名单和几档拍脑袋的时长。

## 1. 起点：改前体检查出的 7 项

见 `memoir2.15.24 改前大总结.md`。落地情况：

| # | 问题 | 处置 |
| --- | --- | --- |
| B1 | 待审判据带 `status`，任何一次 status 写入都让凭证失效 | 已改：只看 `pending`（+ `chatKey` 归属） |
| B2 | 「丢弃重来」文案说不再自动生成，行为却在下一句话就重来 | 已改：`draft-discarded` 进冻结集合 |
| B3 | journal 白名单散落 7 处，`saved` / `originals-restored` 会被抹掉 | 已改：`isJournalSettled` / `isJournalUndoable` / `isJournalTerminal` 三份语义分明的实现 |
| B4 | `schedule()` 在同一个 `active` 上叠多份 `.then` | 已改：`attachedTo` 去重 |
| B5 | 非草稿残留 `pending` 让 `schedule()` 直接返回、连兜底都不排 | **不单独修**，理由见 §5 |
| B6 | 草稿生成后的 `draft-resume` 100ms 调度是死代码 | 已删 |
| B7 | `check end result=ran` 在异步闸门前打印，会误导排查 | 已改：`started` / 真实码 |

## 2. 最关键的一处：凭证是唯一权威

```js
// 旧：三个条件缺一不可 → status 被人写一次，凭证就"不算数"了
config.mode === "draft" && config.status === "awaiting-review" && config.pending

// 新：有本聊天的凭证就是待审
isAwaitingReview(config, chatKey)
```

2.15.21 的事故现场是「status 被事件层抹回 idle → 判据说不用留 → 同一区间又生成一份」。
根因不是漏了一个条件，而是**把一个可展示字段当成了判据**。`status` 的用途是告诉人
「现在在干什么」，`generating / committing / waiting / idle` 每个流程节点都会改它；
`pending` 才是「有一份结果等着你」这份承诺本身。

顺带修掉两个同源的口子：

- 自动模式下 `reason=result-needs-review` 也会留 `pending`，原来被 `mode === "draft"` 拦住；
- 待审判据放开之后，**异聊残留**会让当前聊天永久停在 `skip("pending")`（清灰被挡、又没草稿可点），
  所以加了 `pending.chatKey !== chatKey → 不算待审`，异聊凭证照旧在执行入口清掉。

面板和执行侧现在读同一份判断（`automation-ui.js` 的 state 映射、`resume.disabled` 都走它），
不会再出现「面板说待审核、执行侧说可以跑」。

## 3. journal 三份白名单的语义

| 函数 | 真值 | 用来回答 |
| --- | --- | --- |
| `isJournalSettled` | completed / undone / invalidated / **saved / originals-restored** | 活儿做完了吗？能开新一批吗？别的页算在跑吗？能抹记录吗？ |
| `isJournalTerminal` | completed / undone / invalidated | `recover()` 还有事可做吗？ |
| `isJournalUndoable` | completed / **saved / originals-restored** | 撤销能动它吗？ |

替换的 7 处：`app.js` 清灰块、`execute()` 的强制复位与 `skip`、失败收尾的 `unresolved`、
收尾二次对账、`manual()` 的 `recovery-required`、`activeJournalId()`、面板的
`unresolved` 与 `undo.disabled`。`undo()` 入口本身也改成读 `isJournalUndoable`——
这样「按钮亮着」和「点下去能用」保证一致。

开机块里那个空 `if` 一起删了：抹除动作早就搬走，只剩判断和空壳，读代码的人会以为它在做事。

## 4. 节奏改造

| 位置 | 之前 | 现在 |
| --- | --- | --- |
| 忙时短退避 | 500ms × 2 | 120 / 300 / 700ms（约 1.1 秒） |
| 等忙完的兜底 | 固定 30s × 6 轮（最坏 3 分钟） | 8s → 20s → 45s，三轮封顶（约 73 秒） |
| 兜底醒 vs 事件醒 | 不区分 | 回调带 `{ timedOut: true }`，兜底醒可以再挂下一轮 |
| 同一批的续跑回调 | 每条事件挂一个 `.then` | 同一批只挂一次 |

「兜底醒 vs 事件醒」是这一版里唯一的隐蔽坑：`onIdle` 原来不区分来源，兜底一响就等于
「被事件叫醒」，于是 `wokenByEvent = true` → 走短退避 → 三轮阶梯永远只用得上第一轮。
写用例时才发现（`automation-idle-event.test.mjs` 的「三轮封顶」那条）。

## 5. 计划里没做的三件事（以及为什么）

1. **事件后 120ms settle 复查。** 它要治的是「事件比 `isGenerating` 落回 false 早」和
   「正好撞上存盘」。前者已被退避首步 120ms 覆盖（被事件叫醒仍忙 → 120ms 后再看），
   后者在锁内本来就有 `saveWaitMs` 等待 + 退锁补跑。而 settle 会把**本来能立刻跑的那一次**
   也推迟 120ms——为了一个已经解决的情况牺牲正常路径的延迟，不划算。少一个定时器。
2. **「非草稿残留 pending 不再堵死 schedule()」。** 待审判据放开之后，任何 `pending` 都代表
   一份等人的结果；放过它 = 覆盖事故。真正要修的是异聊残留，已按 `chatKey` 处理。
   这条从「bug」降级为「设计」。
3. **`idle wait arm/expire` 限流日志。** 每条消息最多 3 行，手机上刷屏的代价大于收益；
   「在等」这件事已由 skip 码、面板原因、请求日志三处覆盖。可观测性靠 `check end result=started`
   这一处就够定位「发出去了没」。

## 6. 十条自检（对改动本身）

| # | 关注点 | 结论 |
| --- | --- | --- |
| 1 | 目的 | 凭证不被展示字段连累；撤销入口不被清灰抹掉；忙等上界从 3 分钟收到 73 秒 |
| 2 | 逻辑 | 唤醒可以廉价重复（`attempt` 幂等），判定只能有一份；凭证与状态分离 |
| 3 | 方案 | 见 §2–§4 |
| 4 | 坑点 | ① 兜底醒不能算事件醒（已修，否则阶梯失效）；② 待审判据放开必须带 `chatKey`（已修，否则异聊残留会把当前聊天按停）；③ `attachedTo` 要随 `cancel()` 归零（已做），否则下一轮以为已挂而谁都不叫醒 |
| 5 | 性能 | 长回复期间 0 次判定；一次回复结束 1–2 次；闲时 0；常驻仍是 2 秒显隐兜底（未动） |
| 6 | 与其他功能 | 只动等待节奏与守卫；闸门顺序、`manual()` 通道、撤销 / 融合 / API 筛选 / 注入链未动 |
| 7 | 绝对不影响其他功能 | 三份 journal 名单逐处比对语义后替换；`recover()` 特意留在更窄的 `isJournalTerminal`，否则 `saved` 再也补写不了收尾 |
| 8 | 其他 | 删了一个空 `if`、一段死代码；`check end` 日志语义改正 |
| 9 | 反思 | 上上版教训是「同一规则写三份」，上一版是「判据选了可写字段」，这一版是「同一概念有三份名单」——都是同一种病：把「人看的」和「机器判的」混在一起 |
| 10 | 螺旋 | 信号泵（`forceCheck` 窗口 / `schedule()` 三级等待 / `saveRetry` / `generationRetry` 四套装置收敛成一处）仍留给 2.16.0 |

## 7. 验收

- 全量：44 文件 **352 例**通过（guard 6→12、idle-event 9→13，其余文件例数未变）。
- 新增用例：
  - guard：status 写坏仍待审、自动模式待审、异聊凭证不算、`draft-discarded` 冻结、三份 journal 名单。
  - idle-event：`whenIdle` 按 `guardMs` 响且上报 `timedOut`、兜底逐轮加长且三轮封顶、status 写坏仍拦得住、`draft-discarded` 不被解开。
- i18n：引用 446 键，zh/en 缺失 0，单向独有 0。
- 布局：`workspacePage` 30/30、`summaryPage` 3/3、`settingsPage` 99/99，三处结构检查 OK。

## 8. 真机待验（下一轮）

1. 草稿待审时连发两条消息 → 只应有一份草稿、一个 draft ID。
2. 「丢弃重来」后发一句话 → 自动化应保持暂停，面板显示「草稿已丢弃并暂停」；点恢复才重做。
3. 生成一条长回复（> 8 秒）→ 日志里应看到「兜底醒」后自动挂下一轮，而不是一次就放弃。
4. 手动改 `chat_metadata` 把 journal 停在 `saved` → 面板撤销按钮应保持可点，发消息后仍可撤销。
