# memoir 2.13.3 改动记录

日期：2026-12-15
分支：`feat/memoir-fix-and-enhancements`（HEAD 起点 `41539f4`，2.13.2）

## 一、已删除清单的片段不再截断

### 反馈

实机截图：`<shan_statusbar>` 1,796 字，点「看片段」只显示开头一段，结尾是「…」。

### 原因

`src/ui/filter-rules-ui.js` 的 `buildRemovedBox()` 里写死了 240 字：

```js
snippet.textContent =
    item.content.length > 240
        ? `${item.content.slice(0, 240)}…`
        : item.content;
```

### 改法

直接 `snippet.textContent = item.content`。

清单的用途是核对「这段该不该删」。只给开头，长块后半段写了什么完全看不到，等于没给。超长时靠 `.cc-preview-removed-list` 的 `overflow-y:auto` 在清单内滚动，不撑破弹窗。

## 二、总结区组头到内容补 8px

### 反馈

实机截图：红框圈住的「聊天概况」三栏块、「楼层统计」两行格子，顶部贴着组头那行底边。

### 原因

`.cc-group-body` 的 `padding` 是 `0 8px 8px`，上边距为 0。设置页里组内是透明卡片，贴着看不到；总结区这两块内容自带底色（`.cc-status-grid` 里的 `.cc-status-section` 有背景和描边）+ `.cc-status-floors` 的格子，紧贴组头就显得被压住。

### 改法

```css
.cc-page[data-cc-page="summary"] .cc-group-body{padding-top:8px}
```

只作用于总结区，设置页的折叠组不受影响。

## 三、验收

- 全量测试：30 文件 205 用例全绿（与 2.13.2 相同，无新增断言）。
- i18n：416 key，zh/en 缺失 0。
- 预览图：`C:\Users\Admin\AppData\Local\Temp\memoir-verify\fix2.png`（左：片段整段；中：组头留白；右：改前对照）。