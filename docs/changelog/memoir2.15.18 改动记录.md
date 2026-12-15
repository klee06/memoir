# Memoir 2.15.18 改动记录

日期：2026-12-16
上一版：2.15.17（`807827d`）

## 起因

用户拿真实存档（25.68MB / 242 行 / 241 楼）在酒馆里复现了一次：

1. 把原档复制成副本，再截断到 231 楼（保留 `0-234`、`235-236` 两条已确认记录），
   打开副本后面板显示「已总结楼层超出当前聊天，待载入或复核」以及「总计 237/231 楼」。
2. 用户的两个疑问：这句话到底指什么？橙色是什么？删楼这种情况本来就极少见。

由此确认三个问题：文案抽象、总计分子大于分母、展示侧没有与执行侧对齐的容忍窗口。

## 改了什么

### 1. 越界提示改为「5 秒静默 + 超时才提示」

- `predictNextRange(messages, ranges, config, options)` 新增第四参数 `options.outOfRangeWaitedMs`。
- 越界且等待时长 `< OUT_OF_RANGE_GRACE_MS`（5000ms，与 `selectAutomaticRange` 同一个常量）
  时返回 `{ state: "loading" }`；超时才返回 `{ state: "stale", recordedFloor, total }`。
- `automation-ui.js` 新增模块级计时 `waitedOutOfRangeMs(scope)`，`scope` 为
  `ownerChatKey + "|" + messages.length`：楼层数一变就重新计时，所以装载过程中的越界
  天然不算数，切聊天也会自然清零（key 变了）。
- 面板收到 `loading` 时 **不触碰 DOM**，保持上一帧；`renderNextLine` 与进度条、总计行三处
  都按「不知道」处理，不按 0% 画。

### 1.0 静默期到点自己补一帧

`loading` 只在下一次重绘时才继续判定，页面安静下来就没有下一次，提示等于永远不会出现。现在进入静默期时按 `OUT_OF_RANGE_GRACE_MS - 已等待` 排一个一次性 `setTimeout`，到点调 `refreshAutomationUi()` 补一帧；任何非 `loading` 状态立刻 `clearTimeout`。

### 1.1 换聊天时先擦掉上一份存档的字

`loading` 保持上一帧有个副作用：从 240 楼的存档切到 231 楼副本，最初 5 秒会显示上一份存档的楼层号。现在模块级记住 `nextLineChatKey`（上次画的是哪份存档），只有同一份存档才允许沿用上一帧；换了存档先清空，判定出来再写。

### 1.2 半自动胶囊改取「默认一次几层」

半自动跑的是 `settings.defaultRangeSize`（手动操作区的「默认一次几层」）且 `keepRecent` 固定为 1，旧胶囊却照抄 `config.batchSize`/`config.keepRecent`，两个数都不对。现在 `mode === "manual"` 时显示「半自动 · 每次 N 楼」（新键 `automation.chipManualSize`），自动与人工审核仍用 `automation.chipBatch`。

### 1.3 顺手修掉两处"显示还在讲上一份存档"

① 保存设置的 toast 原来只看有没有区间，越界/装载中都会说成「全部楼层已总结」，改为只有 `complete` 才这样说，其余报「规则已保存」（新键 `toast.automationSavedOnly`）。② 换存档时「总计 X/Y 楼」与进度条会沿用上一份存档的值，现在记 `lastRenderChatKey`，变了就先清空。

### 2. 越界文案带真实数字

- 主行：`已记录至第 {floor} 楼`，`floor` 取越界区间里最大的 `endMes`（真实数据，不写死）。
- 右侧：越界时总计行改显示 `当前 {total} 楼`（新键 `automation.progressCurrent`），
  不再算 `done/total`，从根上消除「237/231」这种分子大于分母。
- 小字（新键 `automation.nextStaleHint`）：`载入未完成或删过楼；重新载入后再复核`，
  一行 19 字，手机 358px 宽下不折行。样式为新类 `.cc-dash-hint`（block、0.9em、dim）。
- 颜色从橙色（`cc-dash-note is-warn`）降为普通 dim：这不是失败，只是需要用户看一眼。

### 3. 两条锁/存档文案重写

| key | 旧 | 新 |
| --- | --- | --- |
| `automation.reason.another-tab` | 另一页面正在处理此聊天，请稍后恢复。 | 上一项操作尚未结束，本轮未执行；楼层再次变化时会重试。 |
| `automation.reason.stale-tab` | 聊天存档和当前页面不同步（常见于刚创建分支…或另一个标签页刚改过）。一般再点一次就会自动落盘重试；仍不行请到【体检】… | 存档与本页记录不一致，本轮未执行；楼层再次变化时会重试。持续出现时，请到【体检】区点「同步原聊天记忆」或刷新页面。 |

`another-tab` 的来历是 Web Locks `ifAvailable` 拿不到锁（`automation-host-adapter.js:244`），
单页面上「上一个动作还没退出」同样会触发，旧文案把责任推给不存在的第二台设备。

## 没动的部分

- `selectAutomaticRange`、选批、补跑、暂停、撤销、隐藏、注入：一行没改。
- `automation-service.js`：只换 i18n 文案，逻辑未动。
- 越界判定本身（`end >= total`）保持原样，仍是保守失败。

## 验证

- 全量回归：39 文件 **308** 例全绿（基线不变）。
- `automation-policy.test.mjs` 里那条 stale 用例扩写：`0ms` 与 `1200ms` 都必须是 `loading`，
  `5000ms` 才是 `stale`，并断言 `recordedFloor=19`、`total=5`。
- i18n 静态引用 443 条，zh/en 互缺 0；两份 JSON 可正常解析。
- `automation-policy.js`、`automation-ui.js`、`panel.js` 三个文件 `node --check` 通过。
- 真机（本机酒馆 1.19.1）用 231 楼副本复测，见交付说明。

## 风险

- `loading` 是新状态，任何**自己调用** `predictNextRange` 的地方都必须处理它。当前只有
  `automation-ui.js` 两处调用，均已覆盖；后续新增调用点要注意，未处理会把 `undefined`
  显示成空行。
- 计时依赖面板重绘频率：面板不重绘时不会走到 5 秒判定。重绘由状态变化与轮询驱动，
  实际耗时约为 5 秒 + 一个重绘周期，不影响正确性。
## 1.4 半自动切存档后的「0/0」僵住（审计发现）

- 目的：切到 25MB 级存档时，面板不要一直显示「总计 0/0 楼」。
- 现象：半自动模式下切进大存档，面板右上角停在 0/0，要点一下别的控件才刷新。
- 根因：`CHAT_CHANGED` 早于消息到齐，首帧读到 0 楼；全自动随后由 `forceCheck` 的跑批重绘，半自动不走跑批，于是没有任何后续重绘。
- 改法：`src/core/app.js` 的 `CHAT_CHANGED` 处理末尾补两次重绘（2500ms / 6000ms），`getChatMessages().length === 0` 时直接返回；重绘用 `refreshAutomationUi()`（不带 `force`），不覆盖用户正在编辑的表单字段。
- 坑点：不能传 `force=true`，否则会把用户手填的批次/保留重置；两次定时器不清理也不会累积（无引用、一次性）。
- 影响其他功能：只重画 `#cc-automation-next` / 进度条 / 总计文本，不触发跑批、不写盘；`forceCheck` 逻辑未改。
- 验证：全量 39 文件 308 例全绿；真机切副本，0.7s / 4.7s 两处文本为空，7.7s 出「已记录至第 238 楼」+「当前 30 楼」。
