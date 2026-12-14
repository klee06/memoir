# Memoir 2.12.6 改动记录

日期：2026-12-14
分支：`feat/memoir-fix-and-enhancements`
上一版：`1361f63` 2.12.5「楼层统计排序与源改动标记」

## 一、起因

实机截图暴露四件事：

1. 「正在总结 16 楼 ~ 17 楼…」是一块实心蓝，「总结 16 楼 ~ 17 楼 成功！」是一块实心绿，和插件里其它提示（毛玻璃小条）完全是两套观感。
2. 「草稿待确认」这类提醒走的是酒馆原生 toastr，标题栏、按钮、圆角都跟插件不搭。
3. 手动补更早的总结后，大总结变成「第1次(12-13) / 第2次(14-15) / 第3次(0-11) / 第4次(16-17)」，楼层对不上，但体检、序号检测、空洞检测全绿——没有任何一项能发现。
4. 还有 7 处仍在使用系统原生 `confirm()` 灰框。

## 二、改了什么

### 1. 提示条统一（`utils.js` / `reminder-ui.js`）

- 新增 `notifyDetail({type, title, message, timeout})`：与 `notify()` 同一套内联样式（深/浅自适应、左侧 3px 色条、毛玻璃、13/12px、圆角 12/10、顶部 18/10），多一行 12px 小标题；支持 4 秒自动消失与悬停暂停；返回 `{element, close}`，元素上带 `data-toast-title` / `data-toast-body` 便于就地改文案。
- `notifySummaryStatus()` 整段重写，三态（进行中 / 成功 / 失败）改调 `notifyDetail`，保留点击复制全文、1.5 秒后还原。
- 提醒条（`createReminderUI().present()`）不再依赖 `toastr`：用 `notifyDetail` 建常驻条（`timeout: 0`），往正文下面追加「查看」按钮、右上角追加「×」，`dismiss()` 直接 `element.remove()` 并重排下一次检查。
- `notifyDetail()` 开头做能力探测（`document.createElement("div")` 是否有 `style` / `dataset`），拿到不到就返回 `{element: null, close(){}}`，调用方判空后直接跳过——自动总结在无界面环境里不会因为提示条崩掉。

### 2. 自定义确认框（新增 `src/ui/confirm-dialog.js`）

`confirmAction({title, message, okLabel, cancelLabel, danger})` 返回 Promise：

- 挂在 `#cc-modal` 内（继承面板主题变量），没有就挂 body；层上自带一套 `--cc-*` 兜底变量，两个挂载点视觉一致。
- Esc / 点遮罩取消，Enter 确认，默认聚焦「取消」。
- 主按钮：普通操作 `cc-btn-accent`，危险操作 `cc-btn-danger`（红色，22% 底 + 50% 边 + `#ffc0bb` 字）。
- 7 处替换：体检顺序软锁、分支继承、修复记录、撤销未保存、删除单段、清空全部、设置页丢弃未保存编辑。

### 3. 体检新增两项（`health-check-service.js`）

- `isRangeOrdered(ranges)`：只比 `startMes` 是否非降序。
- `collectOverlapGroups(ranges)`：按 start 排序扫描，`items[j].start <= 当前 end` 就归组，成员楼层键去重后 size > 1 才算重叠。
- 新增 issue：`overlap`（warning，fix `overlap`，params `{count, sample}`）、`outOfOrder`（warning，fix `reorder`，params `{index, floor}`，仅当非 v1 遗留且区间数 > 1）。
- `gaps` 提前到 `orphanHidden` 之前计算，完全落在空洞里的孤儿隐藏不再重复提示。

### 4. 顺序修复（`summary-repair-service.js`）

- `planReorder()`：无序才算有变化；`checkAlignment(summary, ranges)` 不过 → `"unaligned"`；`pairBlocksByFloors` 缺块 → `"missing"`；排完复核 `checkAlignment` → `"check"`；全过才返回 `{nextText, nextBlocks, nextRanges}`，标题用 `headerFor(i+1, start, end)` 重写。
- `reorderSummaryBlocks()`：走 `commitStructuralChange(t("health.fixReorder"))`，`saveCumulativeSummary` + `overwriteApprovedRanges`，可撤回。
- 与 `normalize` 职责分离：`normalize` 只修对齐，`reorder` 只修顺序，一个动作一件事。

### 5. 采纳时顺手自愈（`automation-store.js` / `automation-service.js`）

`appendSummaryToStore(store, draft, taskId, {reorder})` 在追加后做四道校验——旧文本与旧区间对齐、按 `startMes`/`endMes` 排序、`pairBlocksByFloors` 无缺块、重建后复核对齐——全过才写回，否则退回原来的末尾追加。

`automation-service.js` 新增 `appendAccepted()`：`reorder: !isEditing()`；有未保存编辑且区间乱序时提示一次 `health.reorderDeferred`，不自愈。**保存动作永远不触发重排**，这是明确取舍。

### 6. 重叠区间对比（`duplicate-panel.js`）

`openDuplicatePanel({mode})` 支持 `mode: "overlap"`：`collectOverlapGroups()` 的结果统一成与重复组相同的形状（`{key, startMes, endMes, ranges}`），复用同一套对比、选保留、`applyAll()` 写入流程（按 `rangeIndex` 删、重建文本、重编号）。删掉的那条不解除楼层隐藏，空出来的楼层回「待总结」。

## 三、文案

新增：`health.overlap`、`health.outOfOrder`、`health.reorderDeferred`、`health.fixReorder`、`health.fixOverlap`、`health.fixReorderConfirm`、`health.fixReorderDone`、`dup.overlapTitle`、`dup.overlapNone`、`segments.saveFirst`、`common.ok`、`common.cancel`。
改写：`health.floorGap` 补一句「它不在末尾那一批里，需要单独补一段总结才能填上」。

## 四、验证

- 语法检查 15 个文件全过。
- i18n：415 个 key，zh / en 均 0 缺失。
- 布局：workspace 30/30、summary 3/3、settings 95/96（96 为脚本把字符串里的 `</div>` 也数了，长期误报）。
- 全量测试 28 文件 193 用例全绿，与 2.12.5 基线逐项一致。
- 视觉：无头 Edge 492px 宽截图确认三样东西——总结状态提示条、常驻提醒条（查看 / ×）、确认框（取消 / 确定红色），间距与色彩与面板一致。

## 五、修的测试

- `reminder-ui.test.mjs`：产品实现从 toastr 换成自定义元素，桩改为提供最小 DOM（`classList` / `style` / `appendChild` / `addEventListener`）与 `notifyDetail` 桩，断言点改为点「查看」按钮。
- `automation-integration.test.mjs`：因为 `notifyDetail()` 加了 DOM 能力探测，无 DOM 环境下静默跳过，22 个用例恢复通过，产品逻辑零改动。

## 六、2.12.7 补丁：体检没跟着更新

实机截图反馈：改完已总结楼层的正文，「有变动 14-15」亮了，体检却还是「体检通过 · 4段/4条记录」。

先排除算法：构造 `ranges = [0-11, 12-13, 14-15, 16-17]` 且 `14-15` 的 `changed = true`，`analyzeSummaryHealth()` 返回 `changed`（warning）和 `emptyHash`（info），`ok = false`。同一次运行还验证了 `outOfOrder`（乱序 12-13/14-15/0-11 报出 index 3、floor 0-11）与 `overlap`（12-13 + 13-14 报出 count 1、sample 12-14）都正常。所以问题不在检测逻辑。

问题在刷新链路：状态区由 `refreshStatusPanel()` 重绘，体检由 `refreshSegmentsPanel()` 重绘，后者有三处主动 return——总结框有未保存改动、总结框或搜索框有焦点、开着全屏编辑。改楼层正文后走 `forceCheck → automation.run → verifyApprovedSources`，标记落盘，`refreshAutomationUi()` 里 `refreshSegmentsPanel()` 被跳过，只剩状态区重画，于是胶囊变了、体检没变。

修法：`refresh-bus.js` 加 `onHealthRefresh` / `requestHealthRefresh` 这条只针对体检的通道；`segments-panel.js` 注册时只调 `refreshHealthSection()`（只替换 `.cc-health`，不 fallback 全量重绘，不碰 textarea）；`status-panel.js` 的 `refreshStatusPanel()` 末尾请求一次。这样任何让胶囊变化的路径都会让体检同步，且绝不会因为刷新把用户正在编辑的正文冲掉。

顺带修好「批量重新校验」：它原先 `finally` 里只调 `refreshStatusPanel()`，若仍有区间校验失败，体检不会提示。

全量 28 文件 193 用例仍全绿。