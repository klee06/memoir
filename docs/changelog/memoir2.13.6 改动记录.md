# memoir 2.13.6 改动记录

## 起因

手机实测：把 300–314 楼的自动总结放进累计总结之后，快照栈的「撤销」和「重做」两个按钮同时是灰的，一个都点不了。工作台的「撤销最近自动采用」倒是能用，而且那一步还能被快照栈正常撤销。

也就是说，「最近一次采纳能不能撤」本身是好的，坏的是**采纳之后整条历史不见了**。

## 根因

`ensureHistory()` 恢复持久化历史的判据只有一条：持久化栈顶必须与当前内容完全一致，否则整段作废，然后用当前状态当唯一快照。

触发时序：

1. 刷新页面，内存里的 `stacks` Map 是空的，历史还在 `sessionStorage` 里；
2. 自动总结在用户还没打开总结区时就跑完并写入 store；
3. 「采纳总结」排的微任务里才第一次调到 `ensureHistory()`；
4. 此时 `readDoc()` 已经是采纳后的内容，与刷新前的栈顶不等 → 整段作废；
5. 重建的栈只有当前一格，`index = 0`，`floor = 0`。

结果：`stackUndo = index > floor` 为假、`stackRedo = index < entries.length - 1` 为假、`drifted` 也为假，`canUndo` 与 `canRedo` 双双 false。

「时好时坏」也由此解释：如果用户先点开总结区，`ensureHistory()` 会在采纳之前把旧栈恢复回来，之后再采纳就是正常追加一格，能撤。

与 2.13.4 / 2.13.5 没有因果关系，那两次只是让刷新更频繁、撞上这个时序的概率变高。

## 修法：三档判据

`ensureHistory()` 在恢复失败时改走 `adoptPersisted()`：

| 档 | 判据 | 处理 |
| --- | --- | --- |
| 1 | 当前内容正好等于历史里某一格 | 指针挪到那一格并持久化（撤回后刷新） |
| 2 | 栈顶是当前内容的「前身」 | 保留旧格子，把当前压成新的一格 |
| 3 | 都不是 | 照旧清空 |

「前身」由 `isPrefixDoc(before, after)` 判定：

- 旧正文为空 → 成立（从空开始的第一次采纳）；
- `after.startsWith(before)` 成立，且旧区间是新区间的顺序子集。

区间只比 `startMes` / `endMes`，不比 `index` / `title`——采纳会重排序号，那是显示层的事，拿来判身份会把同一时间线误判成两条。

## 为什么第 3 档必须留着

用户否掉过「一律保留旧历史」的初版方案：`chatKey` 是 `JSON.stringify([kind, owner, file])`，即「角色/群 + 聊天文件名」，**不含 swipe 分支**。一律保留会在切分支之后串线，撤销一步跳到另一个分支的总结。

因此切分支、融合压段（多段压成一段，不构成前缀）、别的标签页整段改写，仍然落在清空档。

## 时间线一致性

用户的原则：只有「撤销退回以前某个时间点，然后做出了和该时间点之后不同的行为」才算新线。

「手动删一段 → 自动采纳」是同一线性上的两次推进，必须能撤两次（先撤采纳、再撤删除）。这个场景落第 2 档：栈顶是删除后的全貌，采纳是往后追加，前缀成立，不会被误杀。正常流程本来也已经正确（删除走 `beginEdit` + `requestRecord`，采纳走 `appendAccepted` → `requestRecord`）。

## 改动文件

- `src/services/state-snapshot-service.js`：新增 `isPrefixDoc()`、`adoptPersisted()`；`ensureHistory()` 改为调用 `adoptPersisted()`
- `tests/history-restore.test.mjs`：新建，4 例
- `manifest.json`：2.13.5 → 2.13.6
- `CHANGELOG.md`：顶部新增 `## [2.13.6]`

## 测试

全量 31 文件 217 用例全绿（基线 213 + 新增 4）。

| 用例 | 覆盖 |
| --- | --- |
| 刷新后自动采纳又推了一步 | 第 2 档，旧历史保留、当前压一格、`canUndo` 为真 |
| 撤回之后刷新 | 第 1 档，指针落回那一格、`canRedo` 为真 |
| 换了分支（内容对不上） | 第 3 档，清空，不串线 |
| 融合把多段压成一段 | 第 3 档，清空 |

测试里自建 `sessionStorage` 桩与 `chatMetadata` store 桩，`simulateReload()` 用「读 raw → `resetHistory(KEY)` → 写回 raw」模拟刷新。

## 不受影响

- 融合的撤销/恢复走 `fusionSnapshots` 独立链（按 `keyBefore` / `keyAfter` 成对查，最多 3 组），本次未改动。
- 工作台「撤销最近自动采用」走 `journal.phase === "completed"` + `validateDraft`，本次未改动。