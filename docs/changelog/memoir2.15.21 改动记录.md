# memoir 2.15.21 改动记录（体检版）

## 2.0 本版要解决的问题

2.15.20 把触发链补齐之后做了一次全量体检（事件层 / 调度层 / 执行层 / UI 层 / 宿主适配层逐个过）。两条口径来自用户：**不想再有大 bug**，**不想有「隔几秒试一次」**。体检结论：

| 类别 | 结论 |
| --- | --- |
| 误判澄清 | 「设置页保存不触发检查」不是 bug：`action("save")` 保存后会 `schedule()`，`schedule()` 会先判一次区间，当时处于「还差楼层 / 越界容忍期」，按设计不跑。02:50:34 越界超窗后立刻产生 run 并判 `source-changed` 暂停，可证 |
| 真 bug ① | 用户点的「暂停」被下一次消息事件抹掉（事件层清灰块缺 `user-paused` 守卫，执行侧本来有） |
| 真 bug ② | 草稿模式待审的 `config.pending` 被下一次事件吞掉，执行侧 `skip("pending")` 成为死代码 |
| 性能 | 常驻与条件型定时器普查：`schedule()` 500ms × 20 + 30s × 2、检查窗口 500ms 轮询、可见性兜底 1 秒常驻 |

## 2.1 暂停态：只认「恢复」按钮

- `app.js` 事件层清灰块：条件加上 `config.reason !== "user-paused"`。
- `app.js` 开机 1 秒解封块：同上。
- 依据：执行侧 `execute()` 的解封块一直带这条守卫，两处不一致才是 bug——用户点了暂停、发一句话就静默恢复并继续写盘。
- 代价：暂停后刷新页面仍是暂停态，面板显示「已暂停 / 恢复」入口。这是「暂停」应有的语义，不是卡死。

## 2.2 待审草稿：`pending` 只在草稿待审时保留

- 执行侧：解封块先算 `awaitingReview = mode === "draft" && status === "awaiting-review" && pending`，为真时整段解封与 `pending = null` 都跳过，于是下面那道 `skip("pending")` 真正可达。
- 事件层：`if (config.pending) config.pending = null` 改成 `if (pendingIsForeign(config.pending))`——只在 `pending.chatKey` 明确属于另一份聊天时才清。
- 依据：`commit()` 会自己 `config.pending = null`，用户点确认后不会残留；残留只可能来自「生成完、没确认」，那正是要保住的凭证。

## 2.3 忙等改判断型（核心性能改动）

`schedule()` 的三级等待重写：

1. **自己这一批还没落地**（`active` 存在）→ `Promise.resolve(active).then(attempt)`，落地立刻重判，**零定时器**。
2. **酒馆自己在生成**（`host.busy()` 且无 `active`）→ `host.whenIdle(attempt)`，等 `GENERATION_ENDED / GENERATION_STOPPED / MESSAGE_RECEIVED` 任一到达；适配器内 30 秒兜底，`IDLE_WAIT_MAX = 6` 轮封顶。
3. **兜底**（宿主给不了事件、或只有手动操作在跑）→ `scheduleFastLimit` 2 次 × 500ms + `scheduleSlowMs` 8 秒 × 1 次。

- 只有 `host.busy()` 走事件等待，`manualBusy` 不走：融合 / 撤销 / 确认结束不发这一组事件，等事件会把续杯拖到 30 秒兜底上。
- `cancel()` 新增 `cancelIdleWait()`：换聊天、用户暂停、手动操作都会把还在挂的监听撤掉，`epoch` 再兜一层。
- 适配器新增 `whenIdle(callback)`：`eventSource.on` 三个事件各挂一次性监听，任一到达即摘干净全部监听并回调；返回撤销函数；无 `eventSource` 时返回 `null` 让调用方回落兜底。

## 2.4 检查窗口与显隐兜底

- `forceCheck` 的 `tick`：忙时不再固定 500ms，改 `0.5 → 1 → 2 → 4 → 8` 秒退避，20 秒窗口最多 5 次判定（原最多 40 次）。忙完通常有 `GENERATION_ENDED / MESSAGE_RECEIVED` 重开窗口，退避不拖慢正常链路。
- `registerChatVisibilityMonitor`：1 秒 → 2 秒，且 `document.hidden` 或没有打开聊天时直接 `return`。

## 2.5 十条自检

| # | 关注点 | 结论 |
| --- | --- | --- |
| 1 | 目的 | 把 2.15.20 之后剩下的真 bug 清掉，并把「忙就每 500ms 敲一次」换成判断型等待 |
| 2 | 逻辑 | 暂停 / 待审是两个用户意图，事件层与执行层必须同一口径；等待要么挂在已存在的 Promise 上，要么挂在酒馆事件上，实在没有才用定时器 |
| 3 | 方案 | `user-paused` 双处守卫；`awaitingReview` 保留 `pending`；`active.then` / `whenIdle` / 退避三级回落 |
| 4 | 坑点 | ① 等事件把「手动操作」也拖住 → 只在 `host.busy()` 时等；② 事件永不到 → 适配器 30 秒兜底 + 6 轮封顶；③ 旧监听醒在新聊天 → `cancelIdleWait()` + `epoch` 快照；④ `attempt` 抛错变未处理拒绝 → `.catch` 记 warn；⑤ 保 `pending` 可能把自动续杯永久拦住 → `commit()` 必清、异聊必清 |
| 5 | 手机端 / PC 性能 | 正常路径定时器从「10 秒内 20 次 + 之后 2 次」降到 0；窗口内忙等从 40 次降到 ≤5 次；后台不再每秒算滚动哈希 |
| 6 | 与其他功能的联系 | 只动 `schedule()` 的等待方式与两处守卫；`manual()` 通道、撤销 / 融合 / 草稿 / 待确认闸门顺序一行未改；`host` 只多一个可选方法 |
| 7 | 不影响其他功能 | `whenIdle` 缺失时行为等价于旧兜底（次数更少）；`blocked` 的判据集合未变 |
| 8 | 其他 | 等事件期间面板仍显示「等待新增楼层」，与「等存盘」期间同款，不新增状态 |
| 9 | 方案反思 | 直接删掉所有定时器风险太大：酒馆自身 `isChatSaving` 结束不发事件，得留一次长兜底 |
| 10 | 螺旋上升 | 把「忙」拆成三种来源（自己的批次 / 酒馆生成 / 手动操作），各用最省的等待方式，而不是一个 500ms 循环盖住全部 |

## 2.6 验收

- 全量 `run-all.ps1`：**43 文件 / 328 例 / 0 失败**（2.15.20：42 / 320）。
- 新增 `tests/automation-idle-event.test.mjs`（8 例）：事件唤醒、撤销、无事件源回落、忙时等事件、换聊天撤监听、待审 `pending` 保留、异聊 `pending` 清理、`active` 挂载。
- `check-i18n.mjs`：引用 446 键，zh / en 缺失 0。`check-layout.mjs`：30/30、3/3、99/99 全 OK。
