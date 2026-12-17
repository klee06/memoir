# memoir 2.15.20 改动记录（修复版）

## 2.0 本版要解决的问题

2.15.19 把「该总结却没动」这件事记了下来，但没有动触发链。真机证据指向三处：

1. 消息事件后 100ms 就开检，正好撞上酒馆为 4.5MB 存档写盘。锁内最多等 5 秒，等不到就整轮作废，**且不占位**——下一次事件再来一遍，可能每次都落空。
2. 检查窗口 20 秒到期即丢。生成一条长回复要两分钟，窗口先到点，之后没有人再来检查。
3. `committing` / `hiding` 阶段收到 `MESSAGE_UPDATED` 会 `cancel()` 自己，把只差一次存盘的收尾变成「已取消」。

配套补了两件事：面板与执行侧的全扫对拍（防止两份实现悄悄分裂），以及运行期的分裂自检。

## 2.1 等存盘：锁内只等 1.2 秒，超时退锁补跑

- 参数：`saveWaitMs` 默认 5000 → **1200**；新增 `saveRetryStepMs = 500`、`saveRetryMax = 6`。
- 超时分支：写 `lastSkip = {code:"waiting-save", ms}`、`status = "waiting"`，然后 `scheduleSaveRetry(saveRetry + 1)`。
- `scheduleSaveRetry` 用 `setTimeout` + **epoch 快照**：定时器到点时若 `epoch` 已经变了（换聊天 / 取消 / 暂停），这次补跑直接作废，不会在新存档上跑旧批次。
- 补跑走 `run({ saveRetry })` 而不是直接 `execute()`：必须重新过一遍闸门（`manualBusy` / `host.busy` / 暂停 / 待确认 / 草稿），手动操作永远优先。
- 6 次用完打一行「等酒馆存盘连续超时（已补跑 6 次），等下次楼层变化」，`waiting-save` 留在面板上，不参与 60 秒过期。
- `cancel()` 里一并 `clearTimeout(saveRetryTimer)`。

**为什么不把 5 秒放宽到 30 秒**：那 30 秒是在 Web Lock 里等，会堵住另一个标签页的体检 / 融合 / 撤销；手机上后台标签还会被节流到 1 秒一次。让位比重试更便宜。

## 2.2 检查窗口到期：转交一次

`app.js` 的 `tick` 到期分支：写完 `window-timeout` 后，若距上次转交已超 15 秒，`setTimeout(() => forceCheck(), 10000)` 补检一次，日志 `【Memoir】check defer 10s`。只转交一次、有 15 秒节流，不形成检查风暴。

## 2.3 阶段分级：`MESSAGE_UPDATED` 不再在收尾阶段自砍

`forceCheck` 现在接收事件 `type`。`structural` 为真时：

- `MESSAGE_UPDATED` 且 `automation.committing === true`（`committing` / `hiding` 阶段）→ **不** `cancel()`；
- 其余（`MESSAGE_DELETED` / `MESSAGE_SWIPED` / 非收尾阶段的 `MESSAGE_UPDATED`）→ 照旧 `cancel()`。

依据：`hideChatMessageRange` 只改 `is_system` + `saveChatConditional`，**不发** `MESSAGE_UPDATED`；该事件只由 `slash-commands.js` 的 `/setmessage`、`/editmessage` 发出。

## 2.4 全扫对拍与运行期自检

- `tests/automation-parity.test.mjs`：五种区间形态（空、一批、一批加尾段、中间断档、两层一批）× total 0→80，断言 `predictNextRange().state === "ready"` ⇔ `selectAutomaticRange().range` 存在，且起止楼层一致；另有差一层、越界、跳过 0 楼三个专例。
- `automation-ui.js` 的 `renderNextLine` 在 `ready` 分支：若 `runtime.lastSkip.code === "waiting"`，记一行 `【Memoir】parity-mismatch 面板=ready 后台=waiting`，30 秒节流。只记日志，不改数据、不改显示。

## 2.5 十条自检

| # | 关注点 | 结论 |
| --- | --- | --- |
| 1 | 目的 | 让「该总结却没动」真正跑起来，而不是只留下证据 |
| 2 | 逻辑 | 让位（退锁）+ 补跑（重过闸门）+ 补检（窗口到期）三条口子互相不重叠 |
| 3 | 方案 | 锁内 1.2s 上限；补跑用 setTimeout 而非锁内轮询；窗口到期 10s 转交、15s 节流 |
| 4 | 坑点 | 补跑在旧存档上跑 → epoch 快照作废；补跑插队抢手动 → 走 run() 过闸门；补检风暴 → 15s 节流；定时器挂住进程 → `unref` |
| 5 | 手机端性能 | 锁持有时间从 5s 降到 1.2s，跨标签页阻塞变少；补跑间隔 500ms 在后台被节流也只是晚一点 |
| 6 | 与其他功能的联系 | 只经 `run()` 进入执行，撤销 / 融合 / 草稿 / 待确认的闸门全部原样生效；`cancel()` 多清一个定时器 |
| 7 | 不影响其他功能 | 闸门顺序一行未改；`manual()` 通道未触碰；选批规则未改 |
| 8 | 其他 | `config.status` 在补跑期间会短暂回到 `generating`，面板状态字闪一下，属可接受代价（改它要同时动 catch 里的 abort 分支，风险更高） |
| 9 | 方案反思 | 若在锁里循环等，等于把跨标签页锁变成排队点，不如让位 |
| 10 | 螺旋上升 | 运行期对拍自检 + 全扫单测，把「两份实现分裂」这类无日志故障变成有日志 |

## 2.6 验收

- 全量 `run-all.ps1`：**42 文件 / 320 例 / 0 失败**（2.15.19：41 / 316）。
- 新增：`tests/automation-parity.test.mjs`（8 例）、`tests/automation-save-wait.test.mjs` 扩到 6 例（补跑用尽 / 补跑成功 / 取消作废）。
- 改写：`tests/automation-integration.test.mjs` 的「存盘 3 秒」一例，改为验「第一轮让位 → 补跑接上 → 只生成一次、只落一次账」。
- `check-i18n.mjs`：引用 446 键，zh / en 缺失均 0。`check-layout.mjs`：30/30、3/3、99/99 全 OK。
- `node --check`：`app.js`、`automation-service.js`、`automation-ui.js` 与两个测试文件全过。
