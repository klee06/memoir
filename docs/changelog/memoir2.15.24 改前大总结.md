# memoir 2.15.24 改前大总结

> 目标版本 2.15.24，动手前先体检到「不改也能说清」的程度。
> 本轮只列事实与判断，代码一行未动。

## 1. 本轮体检范围

- `src/core/app.js`：事件层、`forceCheck` 窗口、清灰块、开机解封块、可见性兜底
- `src/services/automation-service.js`：`schedule/attempt`、`execute` 闸门、`manual` 收尾、`commit/finish/undo/recover`
- `src/services/automation-host-adapter.js`：`whenIdle`、`read/readFresh`、回读
- `src/services/automation-guard.js`（2.15.22 新增）
- `src/ui/automation-ui.js`：状态映射、按钮可用性、原因码文案
- `src/ui/draft-panel.js`、`src/ui/reminder-ui.js`
- `i18n/zh-cn.json`、`i18n/en-us.json` 的键覆盖

## 2. 查出的问题（按严重度）

| # | 位置 | 现象 | 严重度 |
| --- | --- | --- | --- |
| B1 | `automation-guard.js` `isAwaitingReview` | 待审凭证的判据里带了 `status === "awaiting-review"`，而 `status` 是任何人都能写的展示字段。2.15.22 的事故本质就是「status 被写坏 → 凭证失效」。`resume()` 也会把 status 写成 `waiting`（目前 UI 用 `!!config.pending` 禁用了 resume，但这是 UI 兜的，不是数据兜的） | 中 |
| B2 | `draft-panel.js` 驳回分支 + `shouldResetLock` | 「丢弃重来」文案是「草稿已丢弃并暂停，**避免再次自动生成同一区间**」，但它写的 `reason="draft-discarded"` 不在冻结集合里；下一条消息事件就会清灰解封，同一区间重新生成。文案与行为相反 | 中 |
| B3 | `app.js:258`、`automation-service.js:1159/1174/1927`、`automation-ui.js:682` | 「非终态 journal」白名单是 `completed/undone/invalidated`，而 `undo()` 接受 `completed/**saved**/**originals-restored**`。崩溃残留停在 `saved` 时：面板显示可撤销，任意一次消息事件就把 journal 抹掉，撤销入口凭空消失 | 低（触发概率）/ 高（后果：丢撤销） |
| B4 | `automation-service.js` `schedule()` | `active` 存在时每次 `schedule()` 都挂一个 `.then(attempt)`，没有去重。事件密集时一次落地会释放 N 个 attempt（幂等，但会连锁再挂 N-1 个） | 低 |
| B5 | `schedule()` 闸门 | 非 draft 模式下同聊残留的 `pending` 会让 `schedule()` 直接 `return`（连兜底都不排），只能等 `forceCheck` 里的 `run()` 救。切到全自动后可能出现「保存了却不检查」 | 低 |
| B6 | `automation-service.js:594-601` | 草稿生成完 100ms 后 `schedule("draft-resume-…")`，2.15.22 起必被 `skip("pending")` 拦住，是死代码 | 清理 |
| B7 | `app.js` `check end result=ran` | 该行在 `run()` 的异步闸门之前打印，实际可能随后 `skip(pending)`。本轮排查时差点据此误判「第二次生成本该被拦住却没拦」 | 可观测性 |

补充说明（不是 bug，但值得记下）：

- `state()` 与 `currentState()` 是两份完全相同的实现（994 / 264），只是作用域不同，保留无碍。
- `resume` 按钮在 `!!config.pending` 时被禁用（`automation-ui.js:690`），所以 B1 目前没有可点的入口，属于「数据层没兜住、UI 层兜住了」。
- 融合连续 4 次 `empty-response`：查了 `reminder-ui` 的触发链，`verifiedSummary` 按签名去重、每次交互事件只提示一次，实际调用来自用户点击，不是重试风暴。

## 3. 十条自检（针对 2.15.24 的改动）

| # | 关注点 | 结论 |
| --- | --- | --- |
| 1 | 目的 | 把「事件驱动」的延迟上界从 30 秒 / 3 分钟收到 8 秒 / 73 秒；让待审凭证不再依赖任何可被写坏的展示字段；补齐三处去重 / 白名单缺口 |
| 2 | 逻辑 | 唤醒可以廉价重复，判定必须只有一份（`attempt` 幂等）；凭证（`pending`）与状态（`status`）分离，凭证是唯一权威 |
| 3 | 方案 | ① 事件后加 120ms settle 复查；② 忙时退避 120/300/700ms；③ 看门狗 8s→20s→45s 三轮、随信号存在而存在；④ `active` 挂载去重；⑤ `isAwaitingReview` 改为 `mode==="draft" && pending`；⑥ `draft-discarded` 进冻结集合；⑦ journal 白名单收敛成常量 |
| 4 | 坑点 | settle 期间被 cancel → epoch 快照作废；看门狗必须消费即销毁，否则变成新的常驻定时器；`active` 永不结算时靠窗口 20 秒转交兜底；冻结 `draft-discarded` 后用户必须手动点恢复（文案已提示） |
| 5 | 手机端 / PC 性能 | 长回复期间 0 次判定（现状已是 0）；一次回复结束 1~2 次；闲时 0；常驻仍是 2 秒显隐兜底（不动） |
| 6 | 与其他功能的联系 | 只动等待节奏与守卫判据；闸门顺序、`manual()` 通道、撤销 / 融合 / API 筛选 / 注入链一行不改 |
| 7 | 绝对不影响其他功能 | journal 白名单换成常量时逐处比对语义（哪一处是「拒绝执行」、哪一处是「抹掉记录」，不能混）；`whenIdle` 缺失时自动回落退避，行为与 2.15.23 等价 |
| 8 | 其他 | 新增一行限流日志（`idle wait arm/expire`），把「在等」这件事变得可见——这是判断型相对轮询唯一的可观测性损失 |
| 9 | 方案反思 | 2.15.22 的教训是「同一规则写三份」；B1 是同一教训的延伸：把可展示字段当成了判据。凡是判据，只允许来自「语义上不可被 UI 改写」的字段 |
| 10 | 螺旋上升 | 最终形态是「信号泵」：所有「该检查了」的理由压成一个带原因和截止时刻的信号，由一处决定唤醒方式，消费即销毁。本轮只做不改结构的部分，信号泵留给 2.16.0 |

## 4. 明确不做

- 不删 `whenIdle` 的兜底（`isChatSaving` 在 ST 侧没有事件，纯事件方案会在「写盘慢」这个最需要人的场景里变成死等）。
- 不改 2 秒显隐兜底（MutationObserver 已是主路径，它只是安全网；3000 楼一次滚动哈希的开销可忽略）。
- 不在 `onManualSettled` 里 `schedule()`：撤销会截断 `approvedRanges`，立刻重排会把刚撤销的区间又总结一遍。
- 不动 `forceCheck` 的 20 秒窗口结构（它是「等忙完」的安全网，跨版本验证过）。

## 5. 验收计划

- 全量基线：44 文件 / 335 例（2.15.23）。
- 新增用例：settle 复查、退避序列、看门狗三轮封顶、`active` 挂载去重、`draft-discarded` 冻结、`isAwaitingReview` 不看 status、journal 白名单保留 `saved`。
- 真机副本：① 生成中插入消息；② 慢存盘；③ 待审 + 发消息不重复生成；④ 丢弃后发消息不再自动重来；⑤ 崩溃残留 `saved` 时撤销仍可点。
