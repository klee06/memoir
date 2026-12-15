# memoir 2.14.0 改动记录

日期：2026-12-15
范围：自动总结触发、拦截原因、恢复入口、收尾落盘、撤销/重做原因、融合链保留
前置版本：2.13.7（`292d14b`）

---

## 一、触发改状态驱动（P1）

**现象**：手机端到点不总结，通知还晚一层；工作台徽章写「等待新增楼层」，而下一批那行写「可以开始」。

**根因**：`forceCheck` 是事件回调，一次判定不成立就结束。酒馆存盘、正在生成回复、手动操作这些「暂时不能动」的时机本来会自己过去，但过去之后没有第二次问询，必须等下一个能触发的事件。参数 15/1、起始 300 时第 315 楼仍是 user 层（`limitMes = 300+15+1-1 = 315`，缺 1 楼），属正常等待；第 316 楼 AI 回复完就该跑。

**改法**：`forceCheck({ structural })` 起窗口，`CHECK_WINDOW_MS = 20000`、`CHECK_STEP_MS = 500`，模块内共用一个 `checkTimer` / `checkDeadline`。窗口内 busy 就续 500 毫秒，跑完一轮若 `automation.lastSkip?.code === "host-busy"` 继续等，到 deadline 收工。只有 `MESSAGE_DELETED` / `MESSAGE_SWIPED` / `MESSAGE_UPDATED`（`STRUCTURAL_EVENTS`）才 `automation.cancel()`，其它事件不再打断正在跑的一批。

**坑点**：窗口不能无限延长，否则「一直 busy」会永远挂着；20 秒是「等一轮收尾」的量级，超过就当真有别的事。

---

## 二、拦截原因统一出口（P2）

**现象**：徽章、提示条、按钮禁用原因、日志各说一套，手机上分辨不出到底卡哪一步。

**改法**：`automation-service.js` 顶部新增模块级 `lastSkip` 与 `skip(code)`，`execute()` 首行拆成 `no-chat` / `running` / `manual-busy` / `host-busy` / `editing` 五个出口，二道拦截拆成 `manual-mode` / `paused` / `pending` / `draft` / `journal-<phase>`；`capability-unavailable`、`legacy-floors`、`waiting` 三处 return 一并改成 `skip(...)`。返回对象暴露 `get lastSkip()`。

UI 侧 `automation-ui.js` 新增 `BLOCK_TEXT` 映射与 `blockNote(skip)`，超过 60 秒的旧原因不显示；`renderNextLine` 的 `case "ready"` 在「可以开始」后面追加 ` · 原因`，有原因时挂 `is-warn`。

**坑点**：原因必须带时间，否则十分钟前的 `host-busy` 会一直挂在新一轮判定上。

---

## 三、恢复入口不掐正在跑的收尾（P3）

**现象**：点「恢复并检查一批」会把正在写盘的交易打断。

**改法**：`forceCheck` 里的清灰加 `!automation.busy` 前置；强行解锁加 `!["committing","hiding"].includes(config.status)` 保护。

---

## 四、强行解锁范围收窄（P4）

`committing` / `hiding` 期间不再清 journal、pending、paused。收尾中间态被清掉，交易就成了半截，撤销和恢复都读不到它。

---

## 五、落盘失败仍可撤销（P5）

**现象**：收尾落盘失败一次，工作台「撤销最近自动采用」按钮灰到下一批覆盖 journal 为止，只能先点恢复。

**根因**：`saveTerminalPhase` 失败时把 `phase` 降为 `saved` / `originals-restored`，而撤销准入是 `journal.phase === "completed"`。

**改法**：撤销准入放宽到 `completed` / `saved` / `originals-restored`；动手前若阶段不是 `completed`（或带 `saveUnconfirmed`），先 `await saveState(target)` 补写一次，补写成功即把阶段提回 `completed`。UI 的撤销按钮判定同步放宽。

**为什么保留降级**：降级是「恢复」能补写的唯一依据，把阶段伪造成 `completed` 会让 `recover()` 认为无需补写，万一盘上真没写进去就永久丢数据。砍降级属于「修好 A 弄坏 B」。

---

## 六、重绘节流键去重（P6）

`segments-panel.js` 的 `schedule("undo-resume")` 改成 `schedule(\`undo-resume-${Date.now()}\`)`。固定 key 在同一毫秒内的两次重绘会合并，第二次被吞。

---

## 七、撤销/重做灰着能说原因（P7）

**改法**：`historyState()` 新增 `undoReason`（`empty` 一格栈 / `floor` 撤到底 / `none` 其它）与 `redoReason`（`end`），`canUndo` / `canRedo` 提为常量复用。`segments-panel.js` 的 `updateHistoryButtons` 在按钮不可点时把原因写进 `title`（新增 `reasonHint()`），悬停即可分辨「本来就没得撤」和「历史被作废」。

---

## 八、融合链不被过早清空（P8）

**核查后的结论**：融合后第一次撤销不是空转——`syncWithStore` 对相同内容不压步，`pushDoc(truncate)` 保证栈顶等于融合后。

**真缺陷**：`pruneFusionSnapshot()` 按「当前文档不在链上」清链。融合之后又发生一次自动采纳，当前文档自然不在链上，整条融合链被清，撤到融合前就回不去了。

**改法**：清链前先看历史栈（`stacks.get(getCurrentChatKey())`），只要 `entries` 里还留着链上任一端就不清。

---

## 九、文案

中英各新增 10 条：`automation.block.hostBusy` / `running` / `manualBusy` / `editing` / `draft` / `pending` / `journal`，`automation.history.undoEmpty` / `undoFloor` / `redoEnd`。

---

## 十、验证

- 语法：`app.js`、`automation-service.js`、`state-snapshot-service.js`、`automation-ui.js`、`segments-panel.js` 全部 `node --check` 通过。
- 新增用例 2 条：收尾落盘未确认时撤销可用（集成）、灰按钮原因可分辨（历史栈）。
- 全量：32 个测试文件、227 例全绿（2.13.7 基线 225 例 + 2）。
- i18n：引用 key 422 条，中英缺失 0、多余 0。

---

## 十一、未做

- 控制台日志并入「最近请求」（原 P9）拆到 2.15.0，单独一版。
- `settingsPage: div open=95 close=96` 的布局失配是存量（已用 HEAD 版复核），与本版无关，未动。