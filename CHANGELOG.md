# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [2.15.23] - 2026-12-18

> 2.15.22 的尾巴：待审凭证保住之后，「丢弃重来」也必须把它清掉，否则恢复按钮会被自己拦住。

### Fixed

- **「丢弃重来」会清掉待审凭证 `pending`。** 它只把状态写成 `paused / draft-discarded`，凭证还挂在 `config.pending` 上；而 2.15.22 起 `skip("pending")` 真的生效，于是「恢复并检查一批」会被自己的旧凭证挡住，表现成「点了没反应」。现在驳回时一并清空，恢复即按下次判定重来。

## [2.15.22] - 2026-12-18

> 2.15.21 只修了一半：执行侧认了「待审」这个中间态，事件层清灰块没认，于是同一段楼层生成了两份草稿，后一份把前一份覆盖掉。

### Fixed

- **草稿待审不再被事件层清灰抹掉。** `forceCheck` 的清灰块与开机 1 秒块只挡住了手动模式和 `user-paused`，没挡 `status === "awaiting-review"`：一个楼层变化就把 `status` 抹回 `idle`，紧接着进入执行侧时 `awaitingReview` 已不成立，`config.pending = null` 被执行、闸门放行，同一段楼层又生成一份草稿。真机表现是两条「草稿已生成」toast、两个不同的 draft ID、楼层区间都是 `#0-1`。
- **「该不该清灰」收敛成一份实现。** 新增 `src/services/automation-guard.js`（`isAwaitingReview` / `shouldResetLock`），事件层清灰、开机解封、执行侧闸门三处共用。这条规则以前散在三处各写一份，2.15.21 的漏项就是「改了一处、忘了另两处」。

### Changed

- **被「忙完事件」叫醒后仍然忙时，不再重挂一轮 30 秒等待。** 酒馆的 `isGenerating` 是在 `finally` 里才落回 `false`，事件可能早几十毫秒到达；此时再挂事件等待，下一个事件可能远到下一句话，兜底就成了 30 秒延迟。现在被事件叫醒仍忙时改走短退避（两次），最坏约 1 秒。

### Notes

- 新增 `tests/automation-guard.test.mjs`（6 例，覆盖手动 / 用户暂停 / 其它原因暂停 / 待审 / 三条件缺一 / 普通模式）；`automation-idle-event.test.mjs` 扩到 9 例，其中一条专盯「待审状态本身也不能被抹掉」，另一条盯「事件叫醒后仍忙走短退避」。
- 全量 44 文件 335 例通过。

## [2.15.21] - 2026-12-18

> 2.15.20 把触发链补齐了；这一版做体检：修两个会把用户意图悄悄抹掉的真 bug，把「忙的时候每 500ms 敲一次」改成判断型等待。

### Fixed

- **用户点的「暂停」不再被下一句话偷偷解掉。** 事件层清灰块与开机 1 秒块都是无条件 `paused = false; reason = ""`，只排除了手动模式，没排除 `reason === "user-paused"`；而执行侧本来就带这条守卫，两处不一致。结果是全自动下点暂停，发一句话就静默恢复自动总结并写盘。现在两处都只认「恢复」按钮。
- **待审草稿的 `pending` 不再被下一次事件吞掉。** 清灰块原来直接 `config.pending = null`，于是执行侧那道 `skip("pending")` 成了永不可达的死代码，草稿模式下「已生成、等确认」的凭证会在用户点确认之前消失。现在草稿模式的 `awaiting-review` 视为正常中间态、保留凭证，异聊残留的 `pending` 仍会被清掉。

### Changed

- **忙的时候不再固定 500ms 空转。** `schedule()` 的三级等待改成判断型：自己这一批还没落地就挂在 `active` 的 then 上；酒馆自己在生成就等 `GENERATION_ENDED / GENERATION_STOPPED / MESSAGE_RECEIVED` 事件（30 秒兜底、最多 6 轮）；只有宿主给不了事件时才用两次短退避 + 一次 8 秒兜底。原来是 500ms × 20 + 30s × 2。
- **检查窗口内的忙等改指数退避。** `0.5 → 1 → 2 → 4 → 8` 秒，20 秒窗口里最多 5 次判定，原先最多 40 次。
- **显隐兜底降频。** 1 秒改 2 秒，且页面在后台、或没有打开聊天时直接跳过——手机切出去以后不再每秒给几千楼算一遍滚动哈希。

### Notes

- 适配器新增 `whenIdle(callback)`（`eventSource` + `idleEvents` 注入），返回撤销函数；`schedule()` 的等待监听在换聊天、取消、用户暂停时都会撤掉。
- `scheduleFastLimit` 默认 20 → 2、`scheduleSlowMs` 30000 → 8000、`scheduleSlowLimit` 2 → 1；这三个只在宿主不支持事件时才生效。
- 新增 8 个用例（`tests/automation-idle-event.test.mjs`）：事件唤醒/撤销/无事件源回落、忙时等事件、换聊天撤监听、待审 pending 保留、异聊 pending 清理、`active` 挂载。全量 43 文件 328 例通过。

## [2.15.20] - 2026-12-18

> 2.15.19 只把「该总结却没动」这件事记了下来；这一版动触发链本身。

### Fixed

- **等酒馆存盘不再占着锁干等 5 秒，也不再一等不到就整轮作废。** 4.5MB 的存档写盘时，`isChatSaving` 通常要几秒。旧代码在 Web Lock 里傻等，等到 5 秒上限就静默放弃（2.15.19 起至少留痕）。现在锁内只等 1.2 秒，超时就**退锁**，500ms 后再来一次，最多 6 次；期间每一次都要重新过闸门，手动操作永远优先。真机上「44 楼该总结却不动」就是这条链断在这里。
- **检查窗口 20 秒到期不再等于「这次算了」。** 生成一条长回复可能两分钟，窗口到点后旧代码直接丢掉，再没人来检查，于是「聊到该总结的楼层却没总结」。现在到期后 10 秒转交一次补检（每 15 秒最多一次，不循环轰炸）。
- **收尾阶段不再自己砍自己。** `committing` / `hiding` 阶段我们自己在写隐藏标记，此时若来一个 `MESSAGE_UPDATED`（斜杠命令 `/setmessage`、`/editmessage` 会发），旧代码一律 `cancel()`，把只差一次存盘的收尾变成「已取消」。现在这一种情况不取消；删楼、刷楼仍一律取消。

### Added

- **面板与执行侧的全扫对拍。** `predictNextRange` 与 `selectAutomaticRange` 是同一道算术的两份实现，历史上出过「面板写 20–39 可以开始、后台却判 waiting 一声不响」的分裂。新增 `tests/automation-parity.test.mjs`：五种区间形态 × total 0→80 逐个对拍，两边结论与起止楼层必须一致；越界、差一层、跳过 0 楼各有专例。
- **运行期对拍自检。** 后台刚判成 `waiting`、面板这一帧却算成「可以开始」时，控制台记一行 `parity-mismatch`（30 秒节流）。只记日志，不改数据也不改显示。

### Notes

- 等存盘新增两个参数 `saveRetryStepMs = 500`、`saveRetryMax = 6`，`saveWaitMs` 默认从 5000 收到 1200。三个都只为让测试传小值，出厂行为固定。
- 补跑用 `setTimeout` + epoch 快照：换聊天、手动操作、用户暂停都会 `cancel()` 掉还没到点的那次，不会在新存档上补跑旧批次。
- 控制台新增两行：`【Memoir】收到执行指令（等存盘补跑第 N 次）`、`【Memoir】check defer 10s`。
- 新增 11 个用例（对拍 8 + 补跑 3）并改写 1 个老用例（存盘 3 秒那条现在验「先让位再由补跑接上」）。全量 42 文件 320 例通过。

## [2.15.19] - 2026-12-18

> 这一版**不改任何触发逻辑**，执行链路与 2.15.18 完全一致，只做一件事：让「该总结却没动」这件事留下能查的证据。

### Added

- **诊断开头多一段「状态」快照。** 以前复制出来的诊断只有请求和控制台，看不到当时机器怎么想。现在先给三行结构化字段：`mode / batch / keep / paused / reason / status`、`floors / ranges(区间) / journal / pending / lastError`。只给字段，不带任何聊天正文，发出去不心疼。
- **总楼层每次变化留一条日志。** `【Memoir】floors total=45`。判断「到底哪一刻楼层够了」以前只能靠翻存档时间轴手工重建，现在日志里直接有。
- **两种「本轮没跑成」的原因变成常驻。** `waiting-save`（等存盘超时）与 `window-timeout`（检查窗口 20 秒到期仍在忙）不再参与 60 秒过期，一直挂在「下一批」那一行旁边，直到下一次真的跑完。文案分别是「存盘太慢，本轮没跑，再变时重试」「忙太久，本轮没跑，再变时重试」。

### Fixed

- **等酒馆存盘超时不再是完全静默的出口。** 锁内等存盘 5 秒等不到时，旧代码只把 `status` 写成 `waiting` 就 `return`：不写 `lastError`、不写 `lastSkip`、不打任何日志。面板上留下的是「等待 + 可以开始 + 一个字都没有」，事后无法复盘。现在会记下 `waiting-save` 和实际等了多少毫秒，并打一行 warn。
- **本插件自己的日志不再被别的扩展挤掉。** 控制台是共用缓冲，200 格按别人的刷新速度只够一百秒；真机上排查「44 楼该总结却不动」时，Memoir 的 `judge`/`check` 一行不剩。现在另开一份只收【Memoir】打点与自家错误的环形（`MINE_MAX = 120`），主缓冲仍 200 格不动：`全部` 视图还是原始时间线，`仅插件与错误` 会把两份合并去重。诊断表头也写明「本插件 N 条」，一眼能看出是否被挤过。

### Notes

- 执行侧只新增一个参数 `saveWaitMs`（默认 5000，与旧行为逐字节一致），提出来是为了让测试能传几十毫秒。
- 新增 6 个用例：自家日志抗冲刷、自家环形封顶、别人家的报错仍可见、存盘超时必留痕且不发起生成、存盘结束立刻对账、`noteSkip` 语义。全量 41 文件 316 例通过。

## [2.15.18] - 2026-12-16

### Fixed

- **「记录比聊天长」不再在加载瞬间乱报。** 刷新页面、切主题、改正则时酒馆会重载聊天，`context.chat` 会短暂只装几层，此时已确认区间必然「越界」。执行侧本来就有 5 秒容忍窗口（`OUT_OF_RANGE_GRACE_MS`），展示侧却是第 0 秒就报警，用户会看到一闪而过的橙字。现在预测函数也接 `outOfRangeWaitedMs`，窗口内返回 `loading`，面板保持上一帧、一个字都不画；超过 5 秒才判定越界。
- **越界提示改说人话，并带上真实楼层号。** 原文案「已总结楼层超出当前聊天，待载入或复核」看不出「超出」指什么。现在主行写「已记录至第 N 楼」（N 取已确认区间最大的 `endMes`，不写死），右侧照旧报「当前 M 楼」，下面一行小字给可能的原因与做法：「载入未完成或删过楼；重新载入后再复核」。颜色从橙改成 dim——它不是失败，只是需要看一眼。
- **总计不再出现分子大于分母。** 越界时 `done` 会把超出的区间也累加，照旧相除就写出「237/231 楼」这种自相矛盾的数。此时改报「当前 231 楼」，记录到哪由「下一批」那一行负责，两个数字各说一件事。
- **越界时保存设置不再说「全部楼层已总结」。** 保存后那句 toast 原本只看「算不算得出下一批」，越界和装载中都没有区间，就顺手说成「规则已保存 · 全部楼层已总结」。现在只有真到 `complete` 才这么说，越界/装载中只报「规则已保存」。

- **换聊天先清总计和进度条，别显示上一份存档的数。** 装载期保持上一帧有个副作用：换成另一份存档时，右上角「总计 X/Y 楼」和进度条会短暂沿用旧聊天的结果。现在识别到换存档（`ownerChatKey` 变了）就先清空，等新结果出来再写。

- **半自动那枚胶囊不再抄自动模式的参数。** 半自动是手填区间，实际跑的是「设置 · 手动操作 · 默认一次几层」，跟 `batchSize`/`keepRecent` 不是一回事；旧胶囊一律拼「每批 X 楼 · 保留 Y」，在半自动下这两个数一个来源不对、一个根本不读。现在半自动只写「半自动 · 每次 N 楼」，N 直接取那个设置值，不写「约」。

- **5 秒静默由一个定时器收尾，不再干等下一个事件。** 「静默 5 秒再提示」原来只在下一次重绘时判定，页面安静下来就再也没有重绘，提示永远不出现。现在越界一旦进入静默期就自己排一个定时器，到点补一次重绘，把「已记录至第 N 楼」画出来；状态一变（正常/等待/完成）立刻清掉这个定时器。

- **切换聊天时「下一批」这一行会先擦干净。** 加载中保持上一帧有个副作用：从 240 楼的存档切到 231 楼的副本，最初 5 秒会显示上一份存档的楼层号。现在这一行记住上次画的是哪份存档，只有同一份存档才允许沿用上一帧，换了存档就先清空，等判定出来再写字。

- **半自动切存档后不再一直挂着「总计 0/0 楼」。** 25MB 级存档在 `CHAT_CHANGED` 触发时消息还没到齐，首帧读到 0 楼；半自动不走 `forceCheck` 的跑批，也就再没人重绘，面板会停在 0/0 直到用户手动点一下。现在切聊天后补两次（2.5s / 6s）晚到的重绘，读到消息才画，仍为 0 就留给下一次。

- **锁冲突与存档不同步不再甩锅给「另一页面」。** `another-tab` 的真实含义是「这把聊天的排他锁还被上一项操作占着」，单标签页、单设备同样会发生（同一页上一个动作没退出）。文案改为「上一项操作尚未结束，本轮未执行；楼层再次变化时会重试」；`stale-tab` 改为「存档与本页记录不一致……」，两者不再共用一句假设「两个页面」的话。

### Notes

- 越界计时按「这份存档 + 当前楼层数」计，楼层数一变就重新计时：装载中的越界天然不算数，切聊天也会清零。
- `loading` 只影响展示层，`selectAutomaticRange` 与自动跑批逻辑一个字没动。
## [2.15.17] - 2026-12-16

### Fixed

- **超时不再自己补跑，单批从 4 分钟压回 2 分钟。** 2.15.15 的「20 秒后自己再试一次」对超时也生效，而超时的来历是「跑满 120 秒一个字都没吐」——补跑等于再等 120 秒，一批要耗 260 秒才肯停。现在超时只留痕、回等待，下一条消息或点《恢复》都照常继续；连续第二次超时才暂停。**手动入口一个没少。**
- **面板不再对着越界区间说「全部楼层已总结」。** 往回划、删楼或重载只装了一半时，已确认区间会比聊天还长：预测函数把区间钳到末尾算成已覆盖（显示「全部已完成」），执行函数则判越界、5 秒后报「源消息发生变化」并暂停。现在预测如实返回 `stale`，面板显示「已总结范围比当前聊天还长，可能在等页面装完或需要复核」，进度条也不再画满。
- **不是失败的状态不再叫「失败」。** `lastError` 增加 `level`：另一个标签页持锁、存档不同步、保存未确认、请求被中断、读盘失败、本地兜底这六种都记 `skip`，面板改橙色 + 「上次自动总结没跑成」；只有接口/写盘真出事才用红字「自动总结失败」。一次页面重载不会再给面板挂上一条「总结失败」。
- **手动操作结束后的临时暂停改由 `manual()` 收尾撤掉。** 以前是渲染函数每帧顺手把 `paused` 抹成 false，和 `manual()` 写进盘的状态互相覆盖；现在只有一个权威位置，成功和抛错两条路径都撤，一次失败的撤销不会再让自动化永久按停。
- **用户点暂停后，迟到的取消结算不再把它改写成「任务已取消」。** 暂停必然让在跑的请求以取消形式回来，以前会覆盖 `user-paused`。
- 读取存档失败的提示改用 `read-failed` 自己的文案（原来借用「本轮先跳过，下次再试」，和实际行为不符）；诊断浮层反复打开不再往 `<dialog>` 上累积 `cancel` 监听。

### Changed

- 新增 i18n 键 `automation.lastSkip`、`automation.nextStale`（中英齐）。

## [2.15.16] - 2026-12-16

### Fixed

- **报错不再一律说「读不到存档」。** 换聊天、被别的标签页锁住、存档没确认写下去，这三种本机状态以前都显示「读不到存档」，把人往错的方向带；现在各说各的（`automation.reason.*` 的中英键早就有，只是没用）。
- **提示条真的跟着面板主题换了。** 2.15.14 只在打开面板时取了一次颜色，之后切换酒馆主题提示条不会变；现在 `auto` 时每次出条都现算，并且把主题色解析成实色垫在渐变下面——主题色若带透明度（酒馆默认变量是 `rgba(23,23,23,1)`，自定义主题常带 alpha），提示条不会再整条半透明、把正文透出来。
- **失败红字交给样式表。** 写死的 `#c0392b` 在深色主题里发闷，改成 `.cc-reason-error` 类，带 `color-mix` 兜底；手动暂停依然不上红字。
- **复制按钮连点两次不再互相抹字。** 第一次「已复制」的复位定时器会把第二次的反馈中途改回原文案；现在记在按钮上，下次点击先清旧的。
- **Esc 只关诊断浮层，不再顺手把整个面板关掉。** 浮层挂的是面板的 `cancel` 事件，之前一并 `preventDefault` 不了；现在拦 `cancel` + 浮层内 `keydown`，两层都只关浮层。

### Changed

- 深浅底判定的两个阈值（`0.6` / `0.55`）合并为 `LIGHT_BG_LUMINANCE = 0.6` 常量，注释说明它与正文色亮度判定是两回事、刻意分开。
- `transport-retry.js` 注释里的「240 秒总预算 / 238 秒余量」更正为 2.15.11 之后的 150 秒口径。

## [2.15.15] - 2026-12-16

### Fixed

- **一次抽风之后，自动化会自己再敲一次门。** 2.15.10 把「一次失败就暂停」改成「连续两次才暂停」，但第一次失败之后谁都不再触发：界面停在「等待中 / 下一批可以开始」，按钮也可点，就是不动，要等你发一句话、切聊天或刷新才会继续。存量档案没人说话的时候，这等于永久等待。现在第一次瞬时失败会排一次 **20 秒后**的补跑，到点自己去跑；跑第二下还失败，才算「接口真的不行」，按原样暂停并显示「连续 2 次」。
- **忙超过 10 秒不再把续跑信号丢掉。** `schedule()` 原来快速等 20×500ms，到点直接 `return`，而 `lastTrigger` 已被占用，同一个信号不会再来，整条自动续杯就断在这里。25.8MB 档案在手机上写盘 + 注入同步有可能超过 10 秒。现在快速窗口用尽后再等 **2 次 30 秒**，仍忙才放弃。

### Note

- 补跑只给 **一次**配额，且和读盘重试的 `retryCount` / `retryTimer` 完全分开：两套计数语义不同，共用会互相 `clearTimeout`。
- 配额在任何一次成功、点「恢复」、换聊天、取消、进入暂停时归还或作废，不会跨聊天漏到下一份档案上。
- 代价是每次真实抽风多花一次 API 调用；换来的是没人说话时也不会停摆。

## [2.15.14] - 2026-12-16

### Changed

- **提示条底色跟着面板主题走。** 2.15.13 里两档底色是写死的，浅色那支是冷蓝白 `rgba(226,235,246)`，压在苹果糖的暖粉底上会发灰，像蒙了一层脏。现在 `applyTheme()` 把当前配色的实色交给 `setToastTheme()`，提示条改用同一套 `surface → bg` 竖向渐变 + 主题描边，切焦糖就跟着转暖，切深海就跟着转深。
- **不再从 DOM 读主题变量。** 面板的 `--cc-*` 只写在 dialog 元素上，而提示条平时挂在 `body`；`auto` 那套还带着 `var(--SmartTheme*)`，自定义属性不解析 `var()`。所以改为在 `applyTheme()` 里用探针元素解析成实色再传过去，`auto` 与自定义主题走同一条路。
- **语义色按实际底色亮度挑选。** 原来用「酒馆是深色还是浅色」决定用亮红还是深红，面板选浅色主题而酒馆仍是深色时就会挑错一档。现在先算底色亮度，算不出来才退回酒馆判断（`toastAccentFor()`）。
- **固定档的浅色也换成暖白。** 面板还没挂载（首屏就失败）时用的是回退色，一并从冷蓝白改成 `rgba(253,249,248,.98)` + 暖灰描边，和主题档同一个方向。

### Note

- 主题档多一条描边是必需的：糖果主题的底色本身就是奶白，没有边界会与聊天背景糊成一片。

## [2.15.13] - 2026-12-16

### Changed

- **提示条统一成「语义色圆底 + 爪」。** 原来 `notify()` 和 `notifyDetail()` 各自硬编码一条 4.5px 左侧竖条，和 2.15.11 修超时数字时同款问题：改一处忘一处。现在抽出一个 `toastShell()`（导出，带单测），按语义色算 17% 透明圆底 + 语义色爪印，深色档 error 用 `#f08a84` 与面板 `--sev` 对齐；常驻提醒条也不再是唯一「没爪」的例外。
- **两端尺寸分级。** 单行手机圆 22 / 爪 13 / 高 40，桌面 24 / 14 / 43；双行手机 26 / 15、桌面 28 / 16。顶部统一 `safe-area + 56px`（原手机 10 / 桌面 18），让提示条不再压住聊天首行。
- **长文案不再被挤成窄条。** 外壳只写 `left:50%` 时，shrink-to-fit 的可用宽度只有半个屏，一次失败的长原因会被折成四五行的细柱。现在显式 `width: max-content` + `max-width: calc(100vw - 28px)`，短提示仍贴着文字，长提示撑到上限再折两行。
- **复制诊断改成浮层。** 原来点「复制诊断」是把 textarea 塞进 `#cc-console-log`，而那个容器在「请求」tab 下是 `hidden`——屏幕上什么都没有，只有一条 toast 说「已在下面选中」，还顺手把整份列表 `textContent=""` 清掉了。现在挂在 `#cc-overlay` 里做浮层：标题 + 关闭 + 可选文本域，点遮罩关闭，列表一根不动。复制按钮也有了「已复制 / 复制失败」两态（1.6 秒回落，带防连点），和旁边「保存」按钮的反馈对齐。
- **诊断首行带上聊天名。** `memoir 2.15.13 · 聘江山·前传`，多档并存时一眼能认出是哪份。没有聊天名时不留孤立的 `·`。

### Note

- 提醒条按钮改用 `currentColor`，`.cc-reminder-view` 的边框底色从写死的白 18% 改 `color-mix`，浅色主题下不再隐形。
- 复制出去的内容**不折叠**：界面为读，文本为证。

## [2.15.12] - 2026-12-16

### Changed

- **暂停文案说清「第几次」。** 2.15.10 是「连续两次才暂停」，文案却一直写「上次自动总结失败」，读起来像偶发。现在 `lastError` 多带一个 `count`，连续那档显示「连续 2 次自动总结失败：<接口原话>」，单次和确定性失败仍是「上次」。弹窗同步写成「总结 X 楼 ~ Y 楼 失败（连续 2 次，已暂停）：…」。
- **暂停原因不再被接口原话吞掉。** 原来 `lastError` 和 `config.reason` 是 `if/else`，生成类失败一定有 `lastError`，于是 `timeout` / `source-changed` 这些中文译名永远显示不出来。现在原话留主行，原因译名作为第二行小字：「停下来的原因：总结接口长时间没有响应……」。手动暂停单独一档，不挂红字。
- **点恢复时摘掉次数。** 恢复后红字还挂着「连续 2 次」看着像刚点完就又失败了；原话保留，它仍是「上次为什么失败」的唯一线索。
- **控制台把连续重复收成一行。** 默认档「仅插件与错误」里几乎全是 `judge` / `收到执行指令` / `check start` 这类同文打点，一次故障能刷几十行。现在相邻且 `level + text` 完全相同的合成一行，显示 `05:01:52 → 05:04:23` 与 `×N` 徽标；中间插了别的行就断开的，不跨行合并。统计行随之变成「显示 20 条（折叠后 3 行）/ 共 200 条」。

### Note

- 折叠**只在渲染层**。缓冲那 200 条一条不改，`formatConsoleLog()` / `formatDiagnostics()` 输出仍是逐条原文——复制出去的是证据，不是摘要。

## [2.15.11] - 2026-12-16

### Changed

- **读盘超时 45 秒 → 15 秒，且只有一处定义。** 之前在 `automation-host-adapter.js` 和 `branch-memory-service.js` 各写一遍（一处常量、一处裸字面量），改一处忘一处。现在收进 `src/constants.js` 的 `READ_TIMEOUT_MS`，两边都引用它。45 秒改 15 秒的依据是实测：25.8 MB / 241 楼的真档，服务端读盘 82 ms + 解析 49 ms + 序列化 37 ms，客户端 13.5 MB 传输 216 ms + 解析 42 ms，一整轮读盘 426 ms——45 秒是一百倍余量，本来就不是「文件大算不完」，而是请求压根没被处理（主线程被 26 MB 渲染占住、后台节流、同源排队）。既然等不到，就不该等 45 秒。
- **生成总预算 240 秒 → 150 秒。** 2.15.10 已经让超时不再重试，240 秒里原本留给「首试 + 2 秒 + 重试」的余量失去意义。现在首试 120 秒封顶，总预算 150 秒，留 30 秒给收尾落盘，界面也不会在两个 120 秒之间干等四分钟。
- **请求日志 8 条 → 20 条。** 一次真实故障常常横跨五六次请求（首试超时 → 重试 → 换批再试 → 空响应），8 条会把故障起点挤掉，只剩尾巴。`MAX_ENTRIES` 改为 `export`，测试断言跟着用常量，不再写死数字。
- **诊断里的「最近 N 次」跟着日志容量走。** `formatDiagnostics()` 新增 `requestLimit` 参数，`panel.js` 传 `MAX_ENTRIES`。以前硬编码「最近 8 次」，一改容量就撒谎。

### Fixed

- 修的是一致性问题而不是行为：同一个超时值散在两处、诊断标题写死容量，都是「改一处漏一处」的隐患。

## [2.15.10] - 2026-12-16

### Fixed

- **一次上游抽风不再停掉整条自动化。** 之前任何生成类失败都立刻 `paused = true`，接口抖一下就要手动点恢复。现在按「连续」计：第一次只写 `lastError`、回等待，下一次楼层变化自然再试；连续第二次才认定接口真的不行，暂停并弹窗。任何一批生成成功、或者换聊天、或者用户点恢复，计数立刻清零。
- **超时不再触发传输层重试。** 这个码的含义是「跑满 120 秒一个字没吐」，不是「几秒内被拒」。原来的重试注定白跑——首试吃光 120 秒，生成层总预算 240 秒只剩一半，重试永远在 118 秒处被 `onTimeout` 掐断，还可能换来一次暂停。真实案例：05:20:15 开始，05:22:15 首试超时，05:22:17 重试，05:24:15 总预算到点、请求被 abort，界面变成「已暂停」。现在超时直接报错，120 秒封顶。
- 429 / 5xx / 网络瞬断仍然重试一次——它们通常几秒内就失败，240 秒预算里的余量够用。

### Changed

- 新增 `isTransientGenerationFailure()`：只有 `timeout`、`generation-failed`、`empty-response`、`relay-empty`、`relay-http` 的 429/5xx 才走「连续两次」；原文被改（`source-changed`）、设置被改（`settings-changed`）、注入不可用（`injection-disabled`）这类确定性失败仍然立刻停下并说清原因——它们重试一百次结果一样，糊成「等下次再试」反而藏住问题。
- `resetGenerationFailures()` 公开给 UI，「恢复」按钮点击时一并清零。不归零的话，恢复之后第一下失败就立刻又停，等于恢复没起作用。

### Tests

- `transport-retry.test.mjs`：`超时算可重试` 改为 `超时不重试`；三条依赖超时可重试的用例改用 `relay-empty` / `relay-http 503`。
- `automation-integration.test.mjs` 新增 2 例：一次失败不暂停 / 连续第二次才停；点恢复后计数清零。
- `automation-lock-recovery.test.mjs` 改为断言「第一次不停、第二次停」，保留「失败必须留痕」的原意。
- 全量 37 文件 279 例。

## [2.15.9] - 2026-12-16

### Fixed

- **楼层够了却不开始总结。** 打开聊天时插件自己排了两次检查：初始化后 1 秒的 `init-force`，和酒馆必然触发的 `CHAT_CHANGED`。后者会 `cancel()` 并把 `epoch` 加一，先到的那次就因为「排程代号过期」被丢弃。聊天小的时候两次都在几百毫秒内跑完，撞不上；26MB、241 楼的存档光重载就要几秒，必撞。
- **换聊天后没人再问一次。** `chatChanged()` 只做了取消，没有重新排程。重载之后除非用户发一句话触发 `MESSAGE_SENT`，否则自动化就此停在这一轮，界面上「可以开始 / 237-238」摆着不动。现在换聊天的处理器末尾补一次 `forceCheck()`（延迟 1.2 秒，等存档和界面都就位）。
- **页面重载被当成接口故障。** 重载会 `controller.abort()`，抛出的 `AbortError`（数字码 20）落进 `generation-failed`，按 2.15.8 的处理就是弹窗 + 暂停。一次正常刷新在插件眼里成了一次 API 故障。现在 `AbortError` 单独归为 `request-aborted`，和本机状态类失败同档：回等待、不暂停、留一条 `lastError`。
- **忙的时候排程信号被直接丢弃。** `schedule()` 看到 `active` 非空就 `return`，那一轮永远丢失。现在被 `active` / `manualBusy` / `host.busy()` 挡住时会每 500 毫秒重试一次，最多 20 次（约 10 秒），跑完自然接上。

### Changed

- `i18n/zh-cn.json`、`en-us.json` 各新增一条 `automation.reason.request-aborted`（中英对齐，582 key）。
- 三档失败分类补入第四类：读盘类（重试一次）、本机状态类 + `request-aborted`（不重试不暂停）、生成类（弹窗 + 暂停）。

### Tests

- `tests/automation-integration.test.mjs` 新增 3 例：`AbortError` 回等待不暂停、`schedule()` 忙时重试不丢信号、暂停时不重试。全量 277 例。

## [2.15.8] - 2026-12-16

### Fixed

- **读盘失败、对账对不上，不再把自动化永久停住。** 之前任何失败都会 `paused = true`，而解除暂停的代码在 `execute()` 开头，进 `execute()` 又要先过暂停检查——自己把自己锁死，只能手点「恢复」。现在这类失败只回「等待中」。
- **迟到的失败不再覆盖新状态。** 生成和读盘都不响应取消（前者等四分钟兜底，后者用 `AbortSignal.timeout` 跑满 45 秒），迟到结算时会把「你主动点的暂停 / 切了后台」改写成「上次自动总结失败：读取超时」。现在只拦 `timeout` / `read-timeout` 这两个迟到码，并且顺手把卡在「生成中」的界面改回等待。
- 普通取消（`cancelled`）仍走原路径，可恢复事务不受影响。

### Changed

- 读盘失败（`read-failed` / `read-timeout`）改为静默重试**一次**、5 秒后。还失败就放弃本轮、回等待，不暂停、不弹窗。最坏耗时从六分钟压到 95 秒。
- 放弃时写一条 `lastError`（「读取存档失败，本轮先跳过。自动化没有暂停，下一次楼层变化会再试」）。手机上看不到控制台，一句提示都不留就成了静默失效。
- 本机状态类失败（`another-tab` / `stale-tab` / `save-unconfirmed`）不重试、不暂停，回等待等下次触发。这两类数据在内存里是好的，下一次保存自然带上。
- 生成类失败（接口报错、断流、生成超时）**行为完全不变**：仍然弹窗 + 暂停。那条路径不重试，重试只会烧请求。
- 重试计数改在「对账通过」时清零。放在 `execute()` 开头会让每次失败前先归零，变成无限重试。
- 删掉收尾核对里那张排除名单（`another-tab` / `stale-tab` / `read-failed` / `read-timeout` / `save-unconfirmed`）——这五个码都在上游 `return` 了，条件恒真，是死代码。
- `status` 统一用 `pending` 三元判断，并显式 `paused = false`。
- `createAutomationService` 新增 `retryDelays` 参数，默认 `[5000]`；测试传极短值，免得全量回归被真实等待拖住。
- 修正 `schedule()` 里“100 毫秒”的注释，实际是 500 毫秒。

### Tests

- `tests/automation-integration.test.mjs` 新增 2 例：读盘失败一次静默重试且不暂停、重试一次后放弃且写 `lastError`。改写 3 例旧断言（读超时、`another-tab`/`stale-tab`），从“暂停”改为“回等待”。
- i18n 新增 `automation.reason.read-unavailable`（中英各一条），433 key 对齐。
- 全量 37 个文件 **274 例**全绿（2.15.7 为 272 例）。

## [2.15.7] - 2026-12-16

### Changed

- **动手前不再每次都读整份存档。** 新增 `readFresh()`：上一次读盘之后页面没离开过、聊天也没换，就直接用 `chatMetadata` 里的对象，不再搬一次 26MB。原来的 `read()` 保留，用在真正必须看盘的地方。
- 只有三种情况会读盘：页面从后台回到前台、换了聊天/分支（`confirmedKey` 不匹配）、同源其它页面写过 `localStorage`。其余全部走内存，返回 `fromMemory: true`。
- 换成 `readFresh` 的位置：自动对账（`run`）、采纳前核对（`commit`）、每次点按钮的前置核对（`manual`）、草稿提醒校验、融合提醒校验。
- **仍然读盘的四处不动**：盘上落后时的重读、崩溃恢复（`recover`）、撤销（`undo`）、失败后的收尾核对。这些要么是低频高风险，要么本来就在罕见路径上。

### Not done

- 没有加时间兜底（“超过 N 分钟补读一次”）。状态真要漂移，`confirm` 在写的时候就会报出来，拖不到几分钟后；加了只会让人莫名卡顿。
- 没有做开关。判定全自动，用户不用考虑什么时候开什么时候关。

### Tests

- `tests/automation-host-adapter.test.mjs` 新增 4 例：首次读盘后信任内存、页面离开后重新读盘、换聊天重新读盘、内存 store 缺失时退回读盘。
- 其余测试里手写的 host 桩补上 `readFresh`（`fixture`、`automation-service`、`automation-lock-recovery`、`batch10-lock`、`reminder-ui`），并把六处“模拟盘上内容”的桩从 `read` 挪到 `readFresh`。
- 全量 37 个文件 272 例全绿（2.15.6 为 267 例）。

## [2.15.6] - 2026-12-16

### Fixed

- **隐藏楼层后不再把整份存档重写一遍。** `hideChatMessageRange` 末尾自己会 `saveChatConditional()`，盘上已经有结果了；memoir 紧接着又调 `saveChat()` + 回读，等于同一份 26MB 写两遍。现在抽出只读的 `confirm(target, verify)`，隐藏/还原之后先读盘取证据，确认不出来才补写一次。正常路径少一整份写入。
- 四处都改了：自动采纳后隐藏（`finish`）、隐藏失败回滚（`finish` 的 catch）、恢复时还原（`recover`）、撤销时还原（`undo`）。
- **撤销不再连写三次。** `undo()` 原来在「还原原状」后单独写一次 `originals-restored`，紧接着又写 `undone`。删掉中间那次：`recover()` 的还原分支本来就把 `undoing` 算作可恢复的中间态，崩溃窗口照样兜得住。
- `syncDiskThenRead` 先落盘再读盘，落盘那次不再附带回读（`{ confirmWrite: false }`），省一次 26MB 读。

### Changed

- `host.save()` 多一个可选参数 `{ confirmWrite }`，默认 `true`，旧调用点行为不变。
- `host` 新增 `confirm()`，语义是「只读确认，不写盘」。

### Not done

- 原计划的「元数据不全量写」取消。`saveMetadata()` 在 ST 里就是 `saveChatConditional()`，没有增量接口；21 处调用里 15 处已走 `saveMetadataDebounced`（ST 自己的防抖会合并），1 处楼层基准迁移必须立即写，剩下的都在低频操作上。没有可改的空间。

### Tests

- `tests/automation-host-adapter.test.mjs` 新增 3 例：`confirm` 不写盘且读一次即通过、确认不出来时抛 `save-unconfirmed`、`save({confirmWrite:false})` 写一次且不读。
- `tests/automation-integration.test.mjs` 新增 1 例：隐藏后紧跟 `confirm`，整条 finish 链只剩两次写。
- `tests/automation-fixture.mjs` 补齐 `confirm`。
- 全量 37 个文件 267 例全绿（2.15.5 为 263 例）。

## [2.15.5] - 2026-12-16

### Fixed

- **读整份聊天文件不再 15 秒就放弃。** 上限提到 45 秒。实测一份 25.8MB / 242 楼的存档，读盘加逐行解析在 PC 上只要 160 毫秒，手机端一趟 3-8 秒——慢的不是算，是传 26MB 和等后端。撞上流式生成还要排队，15 秒经常不够。
- **超时不再被当成「生成失败」。** 以前 `AbortSignal.timeout` 抛的是浏览器异常，`code` 是数字 23，上层只认字符串码，于是 reason 掉成 `generation-failed`，弹窗显示 `[错误代码: 23]`。现在在 `read()` 里把 `TimeoutError` / `AbortError` 包成 `read-timeout`，原始异常挂在 `cause` 上。
- **超时后不再二次读同一份大文件。** 收尾核对的跳过名单补上 `read-timeout`。不加这一条，超时后会再读一次整份存档、再超时一次，并把真正的原因覆盖掉。
- 分支存档的读盘上限同步改到 45 秒（读的同样是整份聊天）。

### Changed

- 工作台状态行改显示中文「读取聊天文件超时。长聊天的存档很大，读盘会慢一些，进度没有丢，请稍后重试。」新增 `automation.reason.read-timeout`，中英各一条。
- 失败弹窗仍显示原始码 `read-timeout`，文案统一留到后续版本处理。

### Tests

- `tests/automation-host-adapter.test.mjs` 新增 3 例：超时（`TimeoutError` / `AbortError`）转成 `read-timeout` 且保留 `cause`；普通网络错误不被重新贴标签；自家字符串码原样透传（防止把 `DOMException` 的数字码 23 误当自家码）。
- `tests/automation-integration.test.mjs` 新增 1 例：读超时后 `reason = read-timeout`、保持暂停、且只读一次。
- 全量 37 个文件 263 例全绿（HEAD 原版实测 259 例，本次 +4）。i18n 静态扫描 432 key 无缺失，另新增 1 条按错误码拼接的动态 key。

## [2.15.4] - 2026-12-16

### Added

- **请求日志带上聊天名。** 8 条记录是全酒馆共享的，在 A 聊天连着试几次再切到 B，剩下的条目里混着别人的。更麻烦的是把诊断贴出来时，看到「22:09 自动总结 ok」会当成当前聊天的成功。现在每条记录多存一个 `chat`（`chatId` 取「 - 」前半段，超 12 字截断）。
- 显示只在**混了不同聊天**时才出现，落在每行状态行尾部（`成功 · 聘江山·前传`），淡灰、小一号。全是同一个聊天时不标——和「日期只在跨天时加」是同一个判断。拿不到聊天名就存空串，行为和以前完全一致。
- 聊天名在**请求发起那一刻**取，不是等请求结束。自动总结要跑几十秒到一分多钟，用户在等待时切到别的聊天，结束时再取就会把标签记到别人头上。

### Changed

- 请求日志的限额没动：仍是 8 条、单条 12 字标签、`localStorage` 只多 0.2KB 左右。控制台仍是内存 200 条 / 落盘 20 条，都在原有上限内滚动丢弃。

### Tests

- `tests/request-log.test.mjs` 新增 3 例：`chatId` 解析与无上下文返回空串、单聊天不标 / 混聊天才标且落在行尾、`chat` 字段按实落库且超长截断。
- 全量 37 个文件 265 例全绿；i18n 432 key 无缺失（本次不新增文案键）。

## [2.15.3] - 2026-12-16

### Fixed

- **进度条满格看不出变化。** 一直以为是光晕画得不够亮，实际是 `.cc-dash-bar` 的 `overflow:hidden` 把子元素 `i` 的 `box-shadow` 整个裁掉了，光晕从来没显示过。现在父容器不再裁剪，条高从 4px 提到 6px，满格时挂一次 `.42s` 的 `cc-ready-flash`：起手近白加 22px 光晕，落到实色加 10px 光晕。只在 `data-state` 变成 `ready` 的那一下闪一次，不循环、不位移，重绘不会反复闪。
- **「可以开始」比「还差几楼」还不显眼。** 满格态用的是 `cc-dash-note` 的暗灰，比等待态的橙色 `is-warn` 还弱，状态层级整反了。现在满格改走新的 `.cc-dash-ready` 轻胶囊：`accent` 文字加深 16%、10% 底色、4px 内距、`500` 字重，字号仍是 `0.88em`（和旁边两行完全同号，视觉上显大是胶囊本身撑出来的）。拦截原因另起一行跟在后面，不再挤进胶囊。
- **持久化配额被别的扩展占掉。** `persistErrors()` 原来按 `isImportant` 过滤，任何扩展吐的 `Error: {}` 都能落盘，刷新后还回来。现在只留自家条目：`source` 是 `error` / `rejection` 的全局崩溃，或正文以 `【Memoir】` 开头的行。外部的空壳错误不再落盘。

### Changed

- **主题表精简到 7 项。** 删掉 `slate` / `mocha` / `rose` / `snow` 四个接近的灰调主题，新增三款苹果：`candyPink`（粉苹果 `#b85a72`）、`candyCaramel`（焦糖苹果 `#b4633a`）、`candyGreen`（青苹果 `#6e9e5c`）。配色逻辑是**果肉铺面积、果皮只点重点**：`bg` / `surface` / `field` 三层用同色系奶白，`accent` 只出现在标签、按钮边、进度条、胶囊这些关键处，不做整屏染色。
- 三款苹果的 `accent` 取的是「既能做填充也能当文字」的中深档，不做「填充色 + 文字色」两个变量。原因是 `var(--cc-accent)` 在 `panel.js` 里有 52 处引用，逐个判断填充还是文字漏一个就花，调一个色值达到同样效果。
- 主题小样从二段渐变改成三段色带（`surface` / `bg` / `accent` 各三分之一），因为三款苹果的底都是奶白，旧小样在设置页里分辨不出来。
- `applyTheme` 加了回落：设置里存着已删除的主题 id 时静默切到 `auto` 并写回，不会白屏也不会留空。

### Tests

- `tests/theme-set.test.mjs` 新增 4 例：四个旧主题确实不在册、三款苹果在册且中英标签齐全、小样是三段色带、已删主题回落到 `auto`。
- `tests/console-log.test.mjs` 新增 1 例：外部空壳错误不落盘，自家 `【Memoir】` 行和全局崩溃要留。
- `tests/console-prefix.test.mjs` 的扫描起点从 `src/` 提到仓库根，`index.js` 也在守卫范围内（`node_modules` / `backups` / `.git` / `tests` / `docs` / `.github` 跳过）。
- 全量 37 个文件 262 例全绿；i18n 432 key 无缺失。

## [2.15.2] - 2026-12-15

### Changed

- **自家日志前缀统一成 `【Memoir】`。** 诊断里出现 `Error: {}` 这种空壳行时，没法判断是不是插件打的。默认档的筛选本来就是 `startsWith("【Memoir】")`，但写入端有三处没守规矩：`automation-ui.js` 和 `automation-service.js` 各一处写成小写 `[memoir]`，`segments-panel.js` 的 catch 块里是裸的 `console.error(e)`，连文案都没有。
- 现在规则是确定的：**带 `【Memoir】` 的是插件自己，不带的都是酒馆或其他扩展**。`Error: {}` 这类不带前缀的行可以直接跳过。
- 行为变化一处：`消息指纹与存档不一致，但总结内容一致，继续提交` 这条 warn 以前因为前缀不匹配进不了默认档，现在会显示。它本来就是排查需要的信号。

### Tests

- 新增 `tests/console-prefix.test.mjs` 2 例，直接扫源码：所有 `console.error` / `console.warn` 的首参数必须是 `【Memoir】` 开头的字面量，且源码里不得残留 `[memoir]`。以后再写偏会直接红。
- 全量 35 个文件 251 例全绿；i18n 432 key 无缺失。

## [2.15.1] - 2026-12-15

### Fixed

- **错误行只剩 `Error: {}`。** `message` / `stack` / `name` 都是不可枚举属性，走 `JSON.stringify` 只能得到空对象，等于在最需要信息的时候什么都没记。现在错误对象单独摊开：`Name: message` 加栈的前两帧，每帧截 120 字，整行控制在缓冲上限内。`DOMException` 一并处理，没栈的错误只给类型和消息，自引用的错误对象不会打转。
- **判定日志写着 `range=undefined-undefined`。** 没进聊天时判定是 `empty`，`startFloor` / `endFloor` 根本不存在，模板字符串把它们转成了字面量 `undefined`。现在统一成 `-`，并且判定日志抽成 `formatJudgeLine()`，纯函数可测，`renderNextLine` 顺带短了一点。
- **请求行没有日期，跨天排不出先后。** 请求日志是全局持久化的，天然会跨天混排。现在先看这 8 条是不是同一天：跨了就每条带 `MM-DD HH:MM:SS`，同一天保持 `HH:MM:SS`。面板里的请求行不动，那里看的是「刚才那次」，日期是冗余。
- 统计行补一句「其余是其他扩展的普通日志」，避免「共 21 条怎么只显示 3 条」的误会。

### Tests

- 新增 `tests/diagnostics-format.test.mjs` 12 例：错误对象展开、无栈、自定义名字、栈只取两帧、自引用不抛错、`DOMException`、判定空状态写 `-`、0 楼不被当成缺失、请求时间带不带日期、跨天与同日、空列表。
- 全量 34 个文件 249 例全绿；i18n 引用 key 432 条，中英缺失 0、多余 0。

## [2.15.0] - 2026-12-15

### Added

- 「最近请求」改成两段：**请求**（原来的 8 条，字段和样式都没动）和**控制台**（新）。打开时停在请求，控制台那一格带条数，位置固定不会跑。
- 控制台留最近 200 条，环形覆盖，单条截到 300 字符。**不逐条写盘**：一次总结能刷两百行，逐条 `localStorage.setItem` 才是会卡的环节。只有 error 级和两个全局异常另外存 20 条，500 毫秒合并写一次，刷新后还能看到上次崩在哪。
- 控制台分两档看：默认「仅插件与错误」，保留 `【Memoir】` 打点、所有 error、`window.onerror`、`unhandledrejection`；另一档「全部原文」不过滤，并在下方提示会带上酒馆和其他插件打印的聊天内容。
- 「复制诊断」一次给全三段：版本、时间、请求（最近 8 次）、控制台。控制台行带毫秒，方便对时序。复制失败会自动降级成内嵌文本框并全选，手机上长按即可复制——局域网 http 页面下 `navigator.clipboard` 根本不存在，只靠它等于没有。
- 补了关键打点，每行带字段而不是干巴巴一句话：`judge total=315 next=waiting range=300-314 missing=1 batch=15 keep=1 mode=automatic`、`exec skip=<原因>`、`check start/end result=...`。判定那行按结果去重，不会每次重绘都刷。

### Fixed

- 钩子重复安装：酒馆热重载会重新执行入口文件，缓冲改挂在 `globalThis` 上，`console` 上也打标记，重复安装只包一层，旧缓冲照样读得到，不会一条日志记三遍。
- `console` 包装保留原函数，先调原生再入库，酒馆自己的控制台输出不受影响；记录本身全程 `try/catch`，日志绝不会反过来把插件搞崩。

### Tests

- 新增 `tests/console-log.test.mjs` 10 例：参数描述（含循环引用）、环形覆盖与顺序、默认档过滤规则、统计与清空、重复装钩子只包一层且原函数照常执行、诊断三段格式与毫秒、空请求占位、`localStorage` 抛错时静默降级。
- 全量 33 个文件 237 例全绿；i18n 引用 key 432 条，中英缺失 0、多余 0。

## [2.14.0] - 2026-12-15

### Fixed

- **该总结却不触发、通知来得晚一层。** 触发以前靠单个事件回调，酒馆存盘、正在生成回复、手动操作这类「暂时不能动」的时机一过就没人再问一遍，只能等下一个事件。现在改成状态驱动：`forceCheck` 起一个最长 20 秒、每 500 毫秒退避的窗口，只要判定被 `host-busy`、`running` 这类暂时原因挡住就继续等，等到窗口结束才放弃；只有删楼、swipe、改楼这三种真正改动了楼层的结构事件才会取消正在跑的一批。参数 15/1、起始 300 时第 315 楼仍是 user 层，`limitMes = 300+15+1-1 = 315`，缺 1 楼属正常等待，第 316 楼（AI 回复完）就绪即触发。
- **「可以开始」和「等待新增楼层」自相矛盾。** 判定说可以开始，实际执行却卡在门上，而门上原因只写进日志，手机上（看不到控制台）就表现为徽章一直说等待。现在执行被拦时记下 `lastSkip`（原因码 + 时间），工作台下一批那行在「可以开始」后面追加真实原因（正在等酒馆存盘 / 上一批还在跑 / 正在执行手动操作 / 总结区还有未保存的编辑 / 有草稿 / 上一批收尾未确认先点恢复）。超过一分钟的旧原因不再显示，免得挂着误导。
- **徽章、提示条、按钮、日志四个地方说的原因不一样。** 拦截原因统一由 `execute()` 出口给出，标识为 `no-chat` / `running` / `manual-busy` / `host-busy` / `editing` / `manual-mode` / `paused` / `pending` / `draft` / `journal-<阶段>` / `capability-unavailable` / `legacy-floors` / `waiting`，各处共用同一份。
- **「恢复并检查一批」会把正在跑的一批掐掉。** 以前无条件 `cancel()`，收尾阶段（`committing`、`hiding`）被掐会留下半截交易。现在只在这两个阶段之外解锁。
- **强行解锁会把收尾中的交易扔掉。** 清 journal、清 pending、清暂停的「强行」路径收窄，`committing` / `hiding` 期间不再动这些字段。
- **一次落盘失败让撤销永久失效。** 收尾落盘没确认成功时阶段降为 `saved` / `originals-restored`，而撤销按钮只认 `completed`，于是灰到下一批覆盖 journal 为止，点「恢复」才能救回来。现在撤销接受这两种「做完了但没写进盘」的阶段，动手前先补写一次；补写仍失败就交给盘上一致性校验给出明确原因。**降级本身保留**——那条降级路径是「恢复」能补写的唯一依据，砍掉就没机会把数据补回盘上。
- **撤销/重做灰着时看不出是哪种情况。** 以前「本来就只有一个总结」和「历史被作废丢了」长得一模一样。`historyState()` 现在带 `undoReason`（`empty` / `floor` / `none`）和 `redoReason`（`end`），光标悬停即可分辨。
- **融合后又自动采纳，融合链被整条清掉。** `pruneFusionSnapshot()` 原来按「当前文档不在链上」判定作废；采纳之后当前文档当然不在链上，于是融合前后的来回（第二次撤销）就断了。现在只要历史栈里还留着链上任一端就不清。顺带核对过：融合后第一次撤销不是空转，`syncWithStore` 对相同内容不压步、`pushDoc(truncate)` 保证栈顶等于融合后。
- **同一毫秒内的两次重绘共用节流键，第二次被吞掉。** 恢复自动采用后刷新片段面板用的 `schedule("undo-resume")` 改成带时间戳的唯一键，避免固定 key 去重。

### Added

- 新增 10 条文案（中英各 10）：`automation.block.*` 7 条拦截原因、`automation.history.*` 3 条撤销/重做原因。

### Tests

- `automation-integration` 新增「收尾落盘没确认时撤销仍可用，且不需要先点恢复」：落盘失败 → 阶段 `saved` 且带 `saveUnconfirmed` → 恢复落盘能力后直接撤销成功、标记清除。22 → 23 例。
- `history-restore` 新增「按钮灰着时要能说出原因」：单格栈报 `empty` 而不是 `floor`、`redoReason` 为 `end`、推两步后可撤且原因为空。4 → 5 例。
- 全量 32 文件 227 例全绿；i18n 引用 key 422 条，中英缺失 0、多余 0。

## [2.13.7] - 2026-12-15

### Changed

- 「从酒馆反向代理导入」现在同时列出 API 钥匙库（st-api-vault）里的连接。以前只读酒馆的 `proxies`，而钥匙库的完整库存放在 `extensionSettings.apiVault.profiles`，只有挂了 `proxyRef` 的那几条才会被它写进 `proxies`，所以会出现钥匙库里 18 条、这里只看到 9 条。现在两个来源并成一个平铺列表：酒馆的排前面，钥匙库补后面。
- 去重按「地址 + 密钥」同时相同，只留先出现的那条。同一个站点配两把不同的 key 是两条，不会被合并；钥匙库已经写进 `proxies` 的那几条会被读到两次，合并后只剩一条。地址比较会忽略大小写和尾部斜杠。
- 只有真撞名时才给钥匙库那条加「（钥匙库）」后缀，连续撞名再补序号；不撞名就保持原名，列表不加多余标记。
- 钥匙库里没有地址的条目不能用于 memoir（拼不出请求地址），不列出，只在下拉下面的提示里报数：「另有 N 条只有密钥、没有地址，未列出」。
- 选项值从纯下标改成 `p:<下标>` / `v:<id>`，两个来源的下标可能撞车，必须带前缀才能正确回填。
- 钥匙库条目带 `model`，选中时若模型框为空就一并填入；酒馆的 `proxies` 没有这个字段，保持原样不覆盖。

### Tests

- 新增 `tests/proxy-preset-merge.test.mjs` 8 例：顺序与 None 过滤、地址密钥双重去重、同站点两把 key 保留、斜杠与大小写归一、无地址跳过计数、重名后缀与序号、选项值前缀、model 带出与空来源兜底。用例数 217 → 225。

## [2.13.6] - 2026-12-15

### Fixed

- 自动总结采纳之后，快照栈的「撤销」和「重做」会一起变灰，一个都点不了；工作台的「撤销最近自动采用」却是好的。原因是恢复历史的判据太死：只认「持久化栈顶与当前内容一字不差」，对不上就把整段历史删掉。刷新页面后内存里的栈是空的，自动总结常常在你打开总结区之前就跑完并写入，于是第一次恢复历史时读到的已经是「采纳后」的内容，与刷新前的栈顶不同 —— 整段作废，只剩当前状态一格。一格栈的指针和地板都是 0，`stackUndo`、`stackRedo`、`drifted` 全为假，两个按钮同时失效。这也是它「时好时坏」的原因：先点开总结区、让历史在采纳之前恢复，就能撤。
- 恢复判据改成三档，不再一律清空：当前内容正好等于历史里某一格 → 指针挪过去（撤回后刷新）；栈顶是当前内容的「前身」 → 保留旧格子、把当前压成新的一格（刷新期间自动采纳又推进了一步）；两者都不是 → 照旧清空。判定「前身」只比楼层的起止和正文前缀，不比标题序号，因为采纳会重排序号，那只是显示层的事。
- 清空这一档保留着不是偷懒：聊天键是「角色/群 + 聊天文件名」，不含 swipe 分支，一律保留会在切分支之后串线。切分支、融合压段、别的标签页整段改写仍然落在清空档。手动删一段再自动采纳这种同一时间线上的两次推进不会被误杀，两步都能撤。

### Tests

- 新增 `tests/history-restore.test.mjs` 4 例：刷新期间采纳跑完仍能撤销、撤回后刷新指针回到那一格且重做可用、换分支照旧清空、融合压段照旧清空。用例数 213 → 217。

## [2.13.5] - 2026-12-15

### Fixed

- 进度条显示「可以开始」时，最右边总留一小节没填满。那是 `[data-state="ready"]` 上画的一条 2px 白色高光（`::after`），在 4px 高的条上占了近一半宽度，看起来像还差一截。删掉这条高光，满格就是满格，亮色本身已经能表达可开始。
- 聊天已经换到新楼层、自动总结本该安静等下一批，面板却突然弹出「上次自动总结失败」。`execute()` 的 catch 只校验了聊天键，没校验 `epoch`：被取消的那次执行（切聊天、手动操作、释放内存锁）如果底层请求晚到 4 分钟才超时，仍然会写 `paused = true`、`reason = "timeout"`、`lastError`，还会弹提示。于是在 304 楼这种「还差 11 楼」的位置也会看到失败。现在 catch 在「`localEpoch !== epoch` 且错误是超时」时直接返回：这次执行早就被放弃，迟到的结算不该再写任何状态。普通取消仍走原来的「回到等待 / 标记取消」路径，状态不会卡在生成中，正常失败也照常报出。

### Tests

- 新增 3 例：取消后迟到的失败不写面板、未取消的失败照常报出、ready 态右侧白线已删除。用例数 210 → 213。

## [2.13.4] - 2026-12-15

### Fixed

- 在设置里保存一次自动化参数后，整块自动总结会彻底停住：徽章一直显示「等待新增楼层」、下一批明明写着「可以开始」、进度条卡在半截，而「恢复并检查一批」按钮出现却点不动，只能刷新页面才能恢复。原因是保存设置走的是手动操作通道，它会先 `manualBusy = true`，然后 `if (active) await active` 等上一批任务退出，这一步没有任何超时。上一批的长请求在手机上常常不响应 `abort`，`active` 永远不结算，`manualBusy` 就再也回不来。`runtime.busy` 于是一直为真，恢复按钮被禁用，每次自动检查在第一行就被拦下并静默返回，状态冻结在 `waiting`。现在等待上限改成 3 秒（`MANUAL_ACTIVE_WAIT_MS`），超时后继续执行，冲突仍然由 Web Locks 与磁盘一致性校验拦住。
- `stuck()` 判手动锁卡死时要求 `!active`，而 `active` 挂住恰恰是这次的病因，于是它永远返回 `null`，「释放」入口也不会出现。现在只看手动锁自己的时长，分三档不变（普通 45 秒 / 融合 5 分钟 / 收尾 20 秒）。
- 恢复按钮的 `disabled` 直接绑定 `runtime.busy`，等于把解锁入口锁死在自己的锁里。现在改为：不忙时可点；忙但锁未超阈值时先压住，并按秒复查，到点自动变亮；点下去时如果判定确实卡死，会直接摘掉内存锁，不再去等那个不会结算的旧任务。

### Changed

- `manual()` 里「把别人设成暂停」的写入挪到 journal 校验之后。原来是先写 `paused = true; reason = "manual-operation"`，再检查有没有待对账记录并可能抛 `recovery-required`，抛错时暂停态已经写进去了，一次失败的保存会给后续留下一个假暂停。

### Tests

- 新增 `tests/automation-lock-recovery.test.mjs` 5 例：上一批永不结算时手动操作到 3 秒上限继续、`manualBusy` 卡住且 `active` 存在时能判定卡死、`recovery-required` 在暂停态写入之前、恢复按钮不再硬绑 `busy`、等待上限是具名常量。用例数 205 → 210。

## [2.13.3] - 2026-12-15

### Changed

- 预览弹窗里「已删除」的片段改成整段展开，不再截到 240 字加省略号。清单的用途是核对「这段该不该删」，只给开头 240 字，长块后半段写了什么完全看不到，等于没给。现在点「看片段」就是全文，超长时在清单内滚动。
- 总结区的「聊天概况」「楼层统计」两个折叠组，组头到内容之间补 8px。内容块自带底色和描边，原来紧贴着组头那行底边，看起来像被压在上面。只作用于总结区，设置页的折叠组不动。

### Tests

- 用例数维持 205，无新增断言（两处都是纯样式与展示阈值调整，已有用例覆盖结构）。

## [2.13.2] - 2026-12-15

### Fixed

- 预览弹窗底部的「已删除 N 处 · X 字」从来不显示，无论过滤规则命中多少。`buildPreviewData()` 里算好了 `bodyRaw`（只拼正文的原始文本），但 `return` 的对象里漏了这个字段；下游 `buildRemovedBox()` 读的是 `collectRemovedSegments(data.bodyRaw, …)`，拿到 `undefined` 后被 `String(undefined || "")` 变成空串，函数第一层判断直接 `return []`，整块 `return null`。补上字段即可，过滤判定一个字没动。
- `collectRemovedSegments()` 加了入参类型守卫：非字符串直接返回空数组，不再隐式转换。以后再有人漏传字段，至少不会把「undefined」这种值当正文去扫。

### Changed

- 折叠条统一。原来 18 根标题混着四套样式：三档字号（14/700、13.5/600、13/550）、一个 `.82em` 的 details、三档左缩进（25px、21px、14px），而且竖条是两段代码画的——组头靠 `.cc-group-name::before`（`inline-flex` 居中），顶级卡靠 `strong::before`（`inline-block` + `vertical-align:-1px` 跟基线），字号一变高低就对不上。现在：
  - 竖条只有一种画法，`inline-flex` + `gap:8px`，竖条作为 flex item 天然垂直居中，不再碰基线。
  - 竖条只给标题：顶级折叠卡（自动总结、注入策略、内容过滤、请求日志）和折叠组头。展开后的子级卡片一律不画条。
  - 字号两档：带条的 13.5/600，子级 13/550。`<details>` 的「规则手写说明」从 `.82em` 提到 13px。
  - 左缩进统一：所有标题文字落在同一列，桌面 25px、手机 23px（相对面板内容区）。子级没有条，靠 `padding-left` 补出竖条 + `gap` 的 11px，文字和组头标题仍然一条竖线。
- 块与块之间的间距统一成 12px。原来基础卡片 10px、设置页组合 12px、手机端工作台还有一条 10px 的例外，同一个面板里三种间隔。

### Tests

- `tests/batch8-ui.test.mjs` 新增 2 例：`buildPreviewData` 必须返回 `bodyRaw` 且与读取字段一致；竖条只出现在顶级卡与分组头、子级标题左内边距与竖条列对齐。手机端「10px 例外间距」的旧断言改成「不该再有」。
- `tests/batch6-ui.test.mjs` 新增 1 例：`collectRemovedSegments` 收到 undefined / null / 数字时返回空数组。
- 用例数 202 → 205。

## [2.13.1] - 2026-12-15

### Changed

- 提示条换成实色底：深色 `rgba(39,50,64,.97)`、浅色 `rgba(226,235,246,.98)`。毛玻璃在任何背景上都会被拉成同一个灰调，深色主题里跟正文分不开；实色的任务只是把卡片从背景里抬起来，两个主题都朝同一个方向走——深色底上比背景亮，浅色底上比背景暗。边框和阴影跟着换了一套（深色 `0 12px 30px rgba(0,0,0,.46)`，浅色 `0 10px 22px rgba(30,45,70,.16)`）。
- 左侧语义条 3px → 4.5px。3px 在手机屏上只有 1 个物理像素级宽，周边视觉接不住。
- 右侧加一枚 42px 爪印：实色、心形肉垫、四个脚趾，颜色和左侧条同源（同一个 accent 变量，不会出现「绿条配蓝爪」）。它单独占一格，不压在文字上——试过让文字盖在爪印上层，短句右端正好顶到图案，「已总结完成」最后两个字会被色块糊住；宁可卡片宽一点，也不让字和图案打架。
- 深色主题的爪印和条都亮一档，浅色主题压深一档，沿用原来的语义色表。
- 错误提示（红色）的爪印不透明度降到 0.8：纯饱和红 + 实心肉垫压在小卡片上像血手印。
- 常驻提醒条（草稿待确认、融合提醒，点一下才关）不加爪印。它长期挂在屏幕上，图案会一直占着一块，比不加更吵。
- 进场脉冲整套删除：`mountToastWash()`、`.memoir-toast-wash`、两套 keyframes、`prefers-reduced-motion` 兜底全部移除。提示条现在没有任何动画，只靠底色和爪印静态抓眼。

### Fixed

- 刷新页面后稳定误报「源消息或已有总结范围发生变化」，自动总结卡死不再继续。真正的原因不是内容变了，而是**聊天还没装载完**：酒馆重载聊天时 `context.chat` 可能只有几层，已确认区间暂时落在长度之外，而 `selectAutomaticRange` 把「越界」和「源内容真变了」混成了同一个 `source-changed`。现在越界先返回 `waiting`，给 5 秒装载窗口（刷新、切主题、改一条正则都会触发重载）；超窗还越界才判真的对不上，比如手动改 jsonl 删了楼层。区间字段本身坏了（起点为负、起止颠倒）仍然立刻拦。等待计时绑定在聊天上，切聊天清零。
- 同一条误报的第二个来源：`syncSegmentStaleState` 在消息还没装载回来时拿到不完整的区间，直接 `markApprovedRangeChanged`，把一个「暂时读不到」写成永久的「有变动」——这个标记会存盘，自动总结被自己的标记卡住，用户还得手动点「批量重新校验」才能解开。现在区间还在装载范围之外时跳过这一轮，不写任何标记。
- 指纹校验的版本号读法统一成 `resolveHashVersion()`：只有明确标 `hashVersion: 2` 才算 v2，其余按 v1。字段缺失说明数据来自没有 v2 算法的年代（v2 和 `hashVersion` 字段是同一次提交加的），按 v1 读回去才对得上。
- `automation-service.js` 里「批准后自动隐藏」的收尾校验（`finish`）重算指纹时没传版本号，一律按默认 v2 算；如果这条记录是 v1 数据，会稳定判成内容已变。现在按记录自己的版本算。
- 认不出来的 `hashVersion`（手改过 json、或来自更新的版本）不再被判成「内容已变化」，校验时跳过这一条——算不出可信指纹就报错，只会变成纯噪音。融合是破坏性操作，那里仍然拦（`!isKnownHashVersion` 直接拒绝），宁可不动。

### Tests

- `tests/automation-policy.test.mjs` 新增 2 例：越界在窗口内等待、超窗才报错、装载回来立刻恢复；区间字段坏掉不等、直接拦。
- `tests/segment-hash-service.test.mjs` 新增 1 例：缺失 / 1 / 2 / 未知版本的读法。
- 用例数 199 → 202。

## [2.13.0] - 2026-12-14

### Changed

- 提示条出现的那一刻，整条染上语义色，然后在 0.8 秒里自己淡回原来的毛玻璃。以前只有左侧那根 3px 细条在表达"成功还是失败"，看正文时余光根本接不住——细线在周边视觉里几乎是隐形的，能被看见的是面积和变化。现在先整条着色把注意力抓过来，再自己退场，不长期干扰阅读。左侧彩条、文字、边框全程一动不动，动的只有一个纯色层的透明度：它走合成器，不触发父级的 `backdrop-filter` 重新模糊；动画一结束节点就移除，合成层不留在页面上。系统开了「减少动态效果」的用户直接看到静态版。
- 深浅两套起始浓度（深色 28%、浅色 22%）。同一个数值压在亮底和暗底上的观感差很多，用一套必然有一边不对。
- 常驻提醒条（草稿待确认、融合提醒）不做脉冲。它一直挂在屏幕上，没有"刚出现"这回事，多发一层只是白费电。

### Fixed

- 融合之后撤销，会撤出好几条内容完全相同的记录，还能在它们之间来回走。根因是一步普通写入的规则被套用到了融合上：`pushDoc` 的约定是"指针在中间时把新的一步插进去，绝不截断未来"，这条规则对"撤回一步改个错字、不想丢掉后面步骤"是对的，但融合不是编辑——它是在当前这一步上另开一条时间线。插进去等于把旧线和这条新线接成了"之"字，于是你能重做到旧的 0-5，再往前又能走到另一条。
- 现在只有融合传 `truncate`：指针停在中间时先砍掉原来的未来，再把这一步写上去。指向旧分支的融合快照一并清掉，否则撤销到底时 `findFusionEntry` 会从旧线把内容捞回来，等于绕过分叉。融合失败、取消、中途报错一律不截断——那时候没有产生新时间线，路径必须原样。

### Tests

- 新增 `tests/fusion-branch.test.mjs`：在同一步上重新融合不会叠出重复记录、被放弃的分支不可达、融合失败不动历史。用例数 196 → 199。

## [2.12.9] - 2026-12-14

### Fixed

- 融合之后「恢复」偶发变灰。融合有自己的一条快照链（最多 3 步），和普通的撤销栈是两套东西；以前只在撤销栈正好走到头时才去查这条链，一旦中间夹了别的写入（保存、删段、外改），栈指针不贴边，「恢复」就不去问融合链，按钮直接灰掉。现在每次都查，`canUndo` / `canRedo` 把栈和融合链合起来算，按钮旁的标签也会显示是「融合」还是普通编辑。

### Tests

- 新增 `tests/fusion-history.test.mjs`：融合单次往返、融合后再写一笔仍可一路撤到底再恢到底、连续三次融合逐层可逆。用例数 193 → 196。

## [2.12.8] - 2026-12-14

### Changed

- 「处理重叠区间」的两侧各自标出自己的楼层。组头仍是合并范围（`(楼 0-17)`），但 A / B 两栏分别是 `A · 楼 0-11 · 当前保留`、`B · 楼 0-17`——重叠组两段区间本来就不一样，不标出来根本分不清「保留这段」留的是哪几楼。窄屏上下堆叠时列头不换行，超长省略。

### Fixed

- 撤销 / 重做成功后，用最新 DOM 节点重算一次按钮可用性。这两步会整块重绘总结区，重绘后闭包里的 `root` 已经脱链，之前完全依赖重绘间接触发，一旦重绘被守卫跳过，「恢复」就会停在灰的状态。

## [2.12.7] - 2026-12-14

### Fixed

- 改了已总结楼层的正文后，「有变动」亮了、体检却还写着"通过"。体检本身算得没错（`changed` 会正常报成 warning），是它没被重绘：状态区随时重画，体检却要等总结区整体重绘，而整体重绘在"总结框有焦点 / 有未保存改动 / 开着全屏编辑"时会主动跳过。现在加了条只针对体检的刷新通道——状态区每次重绘都顺手换一次 `.cc-health` 那一段，不碰正文框，所以哪怕正在编辑总结，胶囊和体检也不会再各说各的。
- 同一个根因下还修好了「批量重新校验」：校验完只刷了状态区，若仍有区间不匹配，体检不会提示。

## [2.12.6] - 2026-12-14

### Changed

- 总结流程的提示条统一成毛玻璃外观。「正在总结 / 总结成功 / 总结失败」原先是一块手搓的实心蓝绿红条（`font-family:sans-serif`、圆角 8），和设置、体检里的提示完全是两套；现在复用同一套组件（`notifyDetail()`：左侧 3px 色条 + 毛玻璃 + 深浅自适应 + 悬停暂停），点一下仍然复制全文。
- 「草稿待确认 / 融合提醒」从酒馆原生 toastr 换成同款提示条，改成常驻不消失：正文下面是「查看」，右上角是「×」。原来靠 toastr 的标题栏和关闭按钮，样式跟插件其它提示对不上。
- 7 处系统原生 `confirm()` 灰框换成插件自己的确认框（`confirmAction()`）：沿用面板的配色与圆角，深色底 + 遮罩模糊，Esc / 点遮罩取消，Enter 确认，删除类操作的主按钮是红色。按钮文案保持「确定 / 取消」。涉及：体检顺序软锁、分支继承、修复记录、撤销未保存、删除单段、清空全部、设置页丢弃未保存。

### Added

- 体检新增「分区顺序错乱」检查。补更早的楼层时，新段总是被追加到末尾，标题序号按位置重编，于是出现「第1次(12-13) / 第2次(14-15) / 第3次(0-11)」这种顺序；原有的对齐、序号、空洞三项都查不出来（两边"一致地乱"）。现在会比对区间起点是否非降序，并提供「重排顺序」修复：标题和正文一起搬，序号重编为 1..n，走一次结构事务，可以撤回。
- 体检新增「区间部分重叠」检查。两条区间互相咬住一部分（比如 12-13 与 13-14）时列出分组，「处理重叠」复用对比面板选保留哪一条；删掉的那条不解除楼层隐藏，空出来的楼层直接回「待总结」，手动补一段即可。
- 采纳新总结时顺手按楼层升序整理。`appendSummaryToStore()` 加了自动重排：先在内存里比对旧文本与旧区间、按楼层排序、重新配对段落、再复核对齐，四道校验全过才写回，任何一步不过就退回原来的追加行为。总结区有未保存编辑时不自愈，只提示一次「现在有乱序区间」，交给体检手动处理——保存动作本身永远不触发重排。

### Fixed

- `notifyDetail()` 在拿不到可用 DOM 时静默返回空实现。自动总结在后台跑，提示条渲染失败不该让主流程抛异常中断。

## [2.12.5] - 2026-12-14

### Fixed

- 楼层统计的胶囊一律按楼层号升序显示。手动补总结、重复区间被采纳后，`approvedRanges` 数组会是「12-13 / 14-15 / 0-11」这种发明顺序，之前原样渲染；现在只在渲染时对副本排序（`start` 升序，同 `start` 再比 `end`），存储里的数组顺序保持不动，`summarySnapshot` 与内容指纹不受影响。
- 「已归档楼层被改」不再只弹一句提示。`verifyApprovedSources` 现在会在抛 `source-changed` 之前，把每个不匹配的区间标成 `changed` 并落盘；总结区的「有变动」格、体检里那条提示、以及「重新校验」按钮都读这个标记，所以现在能直接看到是哪几层出的问题。
- 设置页「最近请求」卡与同页其他卡高度对齐。它挂在与「基本设置」等分组平级的层级上，用的是基础 `.cc-card` 的 14px 内边距加头部 10px 下边距，收起时比同页的组内卡厚一圈；改为沿用组内卡的间距体系（4/6 内边距、10/8 头部内边距、13px 标题）。

## [2.12.4] - 2026-12-14

### Fixed

- 恢复「已归档楼层被改动」的校验。`verifyApprovedSources` 原先守着 `memoirDataVersion === 2`，而保存流程每次都把该字段写成 3（迁移补丁曾写 4），版本号再回不到 2，这道闸门从上线起就没打开过——改了已总结楼层的正文后，自动总结仍会照常往下跑。现在移除守卫，生成前与采纳前都按当前真实消息重算指纹，源变了明确抛 `source-changed`，不再静默继续。
  受影响时有两条现成的修复路径：体检里那条「有变动」的提示，或总结区的「重新校验」按钮。
- 补齐测试基线：8 个长期失败的文件全部修好（CRLF 下 import 剥离正则失效、DOM 桩缺失、楼层编号 0 起、隐藏楼层拦截移除、`assertCurrent` 改为强行覆盖等），产品代码除上面这一处外零改动。全量 28 个文件 193 个用例全通过。

## [1.4.1] - 2026-11-30

### Added

- In-app reminders for summaries awaiting review, enabled by default, with a shortcut to the workspace.
- A configurable cumulative-summary token threshold for fusion reminders. `0` disables them; View opens Summaries without running fusion.
- Bounded account/chat reminder deduplication in browser-local storage, with same-origin tab coordination and session fallback.

### Fixed

- Automatic checks wait for observed native saving and perform bounded read-only verification, avoiding false stale-page pauses after streamed replies. Incomplete batches wait without comparing an unsaved reply to disk; genuine conflicts still block writes.
- Normal chat activity can cancel a background request without permanently pausing future checks. Explicit pauses and interrupted adoption journals retain their protection.
- Native abort errors are classified before numeric error codes. Changing reminder preferences does not invalidate a running summary request.
- Summary token counts share cached work across UI refreshes and invalidate on text/tokenizer changes. Unavailable counts do not trigger fusion reminders.

## [1.4.0] - 2026-11-26

### Added

- Optional per-chat automation with draft review or automatic adoption, configurable batch size and a recent-message reserve. New chats remain semi-automatic; automatic generation currently requires an independent API and browser Web Locks.
- Separate opt-in source hiding after verified summary persistence, interrupted-operation reconciliation, and conditional undo of the latest automatic adoption.
- Same-origin tab coordination, chat-scoped pending drafts, and localized task status and pause controls.
- A bilingual, read-only usage guide beside the Automation heading, covering trigger timing, the 65-message example, editing/fusion recovery, hiding, undo and pause reasons. It supports keyboard navigation and narrow viewports while preserving unsaved form values.

### Changed

- Documented one-batch-per-trigger scheduling: “Completed” refers to the last batch, and a later complete character reply checks the next eligible range. Enabling automation does not continuously drain existing history.
- Manual editing and summary fusion pause automation. Resuming appends to the edited cumulative summary while preserving covered history; later changes invalidate older undo snapshots.
- Documentation now distinguishes the Memoir panel from the SillyTavern browser tab: closing the panel does not stop automation, while closing the tab does not leave a server background job running.
- Existing installations can be upgraded in place without clearing settings or chat data. New chats remain semi-automatic, while existing per-chat automation rules are retained.

### Fixed

- Fusion now rejects gaps, invalid floor headings and stale source content, preserves automatic task provenance through repeated merges, and retains protection against clearing summaries of still-hidden history.
- Fullscreen summary edits cannot cross chat boundaries; a rejected application keeps the text available for copying.
- Draft validation detects source or visibility edits made while asynchronous hashing is pending.
- Source fingerprints now distinguish text/swipe changes from visibility changes and normalize the host's implicit original swipe. Legacy fingerprints are migrated only after verification.
- Manual summary operations coordinate with automatic tasks, preserve unsaved editor text during refreshes, and reject results belonging to another chat.

## [1.3.0] - 2026-09-04

### Added

- **Automatic chat-layer placement** - Chat-layer injection can now automatically place approved summaries immediately before the first visible message after a continuously hidden, summarized prefix. The position updates as messages are added or hidden.
- **Chat floor numbering guidance** - Automatic placement now explains the difference between SillyTavern's zero-based `/hide` floors and Memoir's one-based floor display.

### Fixed

- **Preset-aware character-layer injection** - Memoir now disables the character-layer option when the active Chat Completion preset cannot support it, preventing summaries from silently failing to inject.
- **Live hidden-state updates** - The status panel and automatic chat-layer position now refresh immediately after `/hide` or `/unhide`, without reopening the chat or refreshing SillyTavern.

## [1.2.0] - 2026-07-04

### Added

- **Fusion prompt save/reset** - The Fusion Prompt settings card now has its own `Save Edits` and `Restore Default` buttons, matching the mature-content and fanfic patch cards. Editing the fusion system prompt or user template can be saved directly from the card, and the built-in defaults can be restored in one click without touching the global save button.

## [1.1.1] - 2026-06-20

### Fixed

- **Mobile panel layering** - The floating panel now opens through the browser's native `dialog.showModal()` top layer instead of relying on a fixed-position overlay and z-index. This prevents SillyTavern mobile UI or third-party stacking contexts from covering the Memoir panel.
- **Tablet viewport fit** - The panel now uses dynamic viewport height (`dvh`), safe-area-aware padding, and constrained-height layout rules so tablet browsers with visible address bars do not cut off the panel header or controls.

## [1.1.0] - 2026-06-04

### Added

- **Mature content archive compatibility** - Added an editable mature-content archive compatibility patch, enabled by default, to keep fictional narrative summaries stable when source text contains high-intensity violence, intimate/reproductive actions, or physiological descriptions. Users can edit, reset, or disable this patch from Settings.
- **Empty-response recovery** - Added automatic retry handling for summary generation and Merge & Compress when the provider returns empty content or a filter-like empty result.
- **Manual preservation fallback** - Added a final Merge & Compress fallback that preserves the selected original summaries as manual-revision text if the provider still returns no usable merged output.
- **Visible recovery status** - Added summary and fusion status messages so users can see when Memoir retried a request or preserved content through a fallback path.

### Changed

- **Panel close behavior** - The floating panel no longer closes from a backdrop click or a second launcher click. Use the close button when you intentionally want to close the panel.
- **Panel theme isolation** - Memoir's floating panel now uses plugin-owned theme variables instead of SillyTavern native theme variables, improving readability across both light and dark Memoir panel themes.
- **Summary status display** - The Summary tab status range display now uses quieter text and badges, with changed ranges highlighted more clearly.

## [1.0.2] - 2026-04-05

### Changed

- **Workspace copy clarified** - The floor-range fields in the Workspace tab now use more natural wording and include a short explanation that "floor" means chat message order, reducing confusion for first-time users.
- **Mobile launcher default placement** - The floating trigger now uses a mobile-specific initial position strategy based on the top bar and safe-area inset instead of relying only on a fixed bottom offset, reducing first-load drift on narrow screens.

## [1.0.1] - 2026-04-04

### Fixed

- **Summary generation in non-secure browser contexts** - Memoir no longer hard-fails on `Cannot read properties of undefined (reading 'digest')` when `crypto.subtle` is unavailable under some HTTP / non-secure SillyTavern deployments. Message range hashing now falls back to a pure JavaScript SHA-256 implementation so summary generation and changed-range tracking still work.

## [1.0.0] - 2026-04-04

First public release.

### Added

- Manual segment summarization workflow with floor range selection, draft preview, human review, confirm/discard, and approved-range tracking.
- Relative injection strategy controls for prompt layer, layer depth, message role, and optional wrapper tags.
- Merge & Compress flow for consolidating approved summaries without deleting source chat messages.
- Shared API and independent OpenAI-compatible API modes, including model list fetching from `/v1/models`.
- Built-in original story archive prompt assets with editable presets, style patches, fanfic patching, and custom prompt profiles.
- Floating panel UI with fullscreen text editing, summary search, theme switching, mobile-friendly layout, and bilingual i18n.

### Changed

- Simplified the summary token UI for the 1.0.0 release so the Summary tab focuses on current summary length instead of budget-style warning concepts.
- Reframed injection controls as a relative strategy rather than an absolute insertion point, clarifying same-depth ordering behavior inside SillyTavern.
