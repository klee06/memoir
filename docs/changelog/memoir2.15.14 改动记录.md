# memoir 2.15.14 改动记录

> 主题：提示条底色跟随面板主题。
> 基线：2.15.13（`c075574`）。本轮 39 文件 295 例全绿。

## 一、目的

2.15.13 把提示条统成「语义色圆底 + 爪」之后，底色还是写死的两档。浅色那支是冷蓝白 `rgba(226,235,246,.98)`，在苹果糖（暖粉 `#fbf0ef`）背景下色温打架，看起来发灰、发脏。这一版让提示条直接沿用面板当前主题的配色。

## 二、现象

- 粉苹果主题下，浅色提示条偏蓝灰，与面板卡片的奶白不是同一个白。
- 切到焦糖主题后提示条不变色，仍是一块冷白。
- 酒馆深色 + 面板浅色时，失败提示的红用了深色档 `#f08a84`，压在奶白底上发灰。

## 三、根因

1. 底色与字色写死在 `toastShell()` 里（`dark ? rgba(39,50,64) : rgba(226,235,246)`）。
2. 想跟随也读不到：面板的 `--cc-*` 由 `applyTheme()` 写在 dialog 元素上，toast 平时挂在 `body`；`auto` 这套的值本身是 `var(--SmartThemeBlurTintColor, …)`，而自定义属性不做 `var()` 替换，`getComputedStyle` 拿回来还是原样字符串。
3. 语义色只按 `isTavernDarkTheme()` 挑，与面板主题无关。

## 四、改法

- `src/utils.js`
  - 新增模块态 `toastTheme` 与 `export function setToastTheme(palette)`（只认 `bg`，缺的字段内部补）。
  - 新增 `toastLightBackground(dark)`：有主题按 `colorLuminance(bg) > 0.6` 判，没有才退回酒馆判断。
  - 新增 `export function toastAccentFor(type)`：按上面那条判据挑 `TOAST_ACCENT` 的深/浅档，`notify()` / `notifyDetail()` 都改用它。
  - `toastShell()` 有主题时输出 `linear-gradient(180deg, surface 0%, bg 100%)` + `1px solid <主题 border>` + `<主题 text>`；无主题时回退暖白 `rgba(253,249,248,.98)` / 深蓝 `rgba(39,50,64,.97)`，描边与阴影同向调整。
- `src/ui/panel.js`
  - 新增 `resolveCssColor(host, value)`：值里含 `var(` 时拉一个离屏探针元素让浏览器算一次 `color`，取回 rgb；字面量原样返回。
  - `applyTheme()` 在写 `--cc-*` 之后调用 `setToastTheme({bg, surface, border, text})`（四个值都过 `resolveCssColor`）；无对应主题时 `setToastTheme(null)`。

## 五、坑点预测（与实测对照）

| 预测 | 结果 |
| --- | --- |
| toast 在 body 上读不到 `--cc-*` | 已避开，改为 panel 主动 push |
| `auto` 主题的值是 `var()`，直接当背景会失效 | 用探针解析成 rgb 后再传；解析失败原样退回，不会整块透明 |
| 探针元素影响布局 | 绝对定位 + 宽高 0 + `left:-9999px`，取完即 remove |
| 浅底没有边界会糊 | 主题档固定带 1px 描边；固定档也给暖灰描边 |
| 语义色挑错档 | 改为按底色亮度挑选，`toast-shell.test.mjs` 补了浅/深两例 |

## 六、会不会影响其他正常功能

- `setToastTheme()` 是纯赋值，未调用时行为与 2.15.13 完全一致（除浅色固定档换成暖白）。
- `applyTheme()` 只多一次 push，主题切换、触发器配色、`--cc-*` 写入顺序都没动。
- `toastAccentFor()` 与 `toastPalette()` 规则一致：未知类型仍归 `info`。
- 面板、总结、暂停、读盘、恢复等逻辑零改动；`notify()` / `notifyDetail()` 的签名与调用点未变。

## 七、验证

- 全量回归：39 文件 295 例全绿（`toast-shell.test.mjs` 5 → 8 例）。
- i18n：441 引用，双向缺失 0；布局仅存量 `settingsPage: div open=99 close=100`。
- `node --check`：`utils.js`、`panel.js` 通过。
- 预览图：三个真实主题（苹果糖粉 / 焦糖 / 深海）× 单行 + 双行，用真实 `toastShell()` 与 `toastAccentFor()` 生成，Edge headless 截图核对；粉与焦糖转暖白并带主题描边，深海保持深蓝 + 蓝描边。