# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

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
