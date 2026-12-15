# memoir 2.15.3 改动记录

日期：2026-12-16
范围：「准备好了」的状态表达做对，主题表精简并加三款苹果，持久化不再被外部噪音占用
前置版本：2.15.2（`b2800f2`）

---

## 零、七项改动一览

| # | 改动 | 类型 |
| --- | --- | --- |
| P1 | 进度条满格：去掉裁剪、加高、一次性闪光 | 修复 |
| P2 | 「可以开始」从暗灰改轻胶囊，拦截原因另起 | 修复 |
| P3 | 删 `slate` / `mocha` / `rose` / `snow` | 变更 |
| P4 | 加 `candyPink` / `candyCaramel` / `candyGreen` | 新增 |
| P5 | 原计划拆 `--cc-accent-ink`，实现时降级取消 | 取消 |
| P6 | 持久化只留自家条目 | 修复 |
| P7 | 守卫扫描起点提到仓库根 | 修复 |

---

## 一、P1 进度条满格看不出变化

### 现象

其实机截图里，进度条走满和没走满在视觉上没区别，用户原话是「看不到满格」。

### 根因

不是光晕强度不够，是光晕根本没画出来：

```css
.cc-dash-bar { height: 4px; overflow: hidden; }
.cc-dash-bar > i { box-shadow: 0 0 10px …; }
```

`overflow: hidden` 会把子元素的 `box-shadow` 连同圆角一起裁掉，`i` 的发光被父容器裁没了。之前调过几次 shadow 参数都没效果，原因在这里。

### 改法

- `.cc-dash-bar` 去掉 `overflow: hidden`，高度 4px → 6px。
- 满格态 `[data-state="ready"]` 的填充从混合色改成实色 `var(--cc-accent)`，光晕 10px / 52%。
- 新增一次性动画 `cc-ready-flash`：`0%` 填充 56% 混合色 + 22px 光晕，`100%` 实色 + 10px 光晕，`.42s ease-out 1 both`。不循环、不位移。
- 只有当 `data-state` 从别的值变成 `ready` 时浏览器才会重启动画，所以工作台每次重绘不会反复闪。

### 坑点

`overflow: hidden` 是当初为了让进度条两端圆角干净加的。去掉之后圆角靠 `i` 自己的 `border-radius: inherit` 收口，实测在 100% 和中间宽度下都正常。若将来给 `.cc-dash-bar` 加内阴影，需要重新考虑裁剪。

---

## 二、P2 「可以开始」比「还差几楼」还弱

### 现象

满格时副标是暗灰 `cc-dash-note`，等待时是橙色 `cc-dash-note is-warn`。**状态越接近可用，提示越弱**，层级反了。

### 改法

新增 `.cc-dash-ready`：

```css
display: inline-block;
padding: 0 4px;
border-radius: 5px;
background: color-mix(in srgb, var(--cc-accent) 10%, transparent);
color: color-mix(in srgb, var(--cc-accent) 84%, #000);
font-weight: 500;
```

字号沿用 `0.88em`，与同排两行完全一致。用户一度觉得「字有点大」，核实后三行字号从未变过，显大是 700 字重加 6px 内距撑出的体积，降到 500/4px 后视觉体积回正。

`automation-ui.js` 的 `case "ready"` 改为：胶囊只包「可以开始」，拦截原因另起 `cc-dash-note is-warn` 跟在后面，不塞进胶囊。

### 坑点

胶囊文字用 `color-mix(accent 84%, #000)` 而非直接 `accent`。三款苹果的 accent 已经是中深档，但在 10% 淡底上仍偏飘，压 16% 黑之后字重感才成立。

---

## 三、P3 / P4 主题表

### 删除

`slate` / `mocha` / `rose` / `snow` 四个灰调主题与保留的 `chestnut` 差异过小，在设置页小样里几乎分不出。

### 新增

| id | 名称 | accent | 定位 |
| --- | --- | --- | --- |
| `candyPink` | 粉苹果 | `#b85a72` | 果肉奶白，果皮玫红 |
| `candyCaramel` | 焦糖苹果 | `#b4633a` | 果肉米白，果皮焦糖 |
| `candyGreen` | 青苹果 | `#6e9e5c` | 果肉青白，果皮草绿 |

配色原则：**果肉铺面积，果皮只点重点**。`bg` / `surface` / `fieldBg` 三层是同色系奶白，`accent` 只出现在标签、按钮边、进度条、胶囊这些关键点，不做整屏染色。

### 小样

二段渐变（surface → accent）看不出区别，因为三款苹果的底都是奶白。改成三段色带：

```css
linear-gradient(180deg, surface 0 34%, bg 34% 67%, accent 67% 100%)
```

### 回落

设置里存着已删除的主题 id 时：

```js
const wanted = THEMES[id] ? id : "auto";
if (wanted !== id) updateSettings({ themeId: wanted });
```

静默切到 `auto` 并写回，不白屏、不留空 id。

---

## 四、P5 降级取消：为什么不拆 `--cc-accent-ink`

原计划在 `panel.js` 里拆出「填充色」和「文字色」两个变量，解决「血字」问题（同一色值既当底又当字，正红在文字位置上看起来渗人）。

实现时放弃。理由：`var(--cc-accent)` 在 `panel.js` 里有 52 处引用，要逐个判断这一处是填充还是文字，漏一处就会出现半深半浅。改一个 accent 的数值——粉苹果 `#d4748c` → `#b85a72`——同样解决「文字太飘」，且不动其余 51 处。

结论：**用取值解决，不用结构解决。**

---

## 五、P6 持久化只留自家条目

### 现象

诊断里反复出现 `Error: {}`，刷新后还在，占着 localStorage 的 20 条配额。

### 根因

`persistErrors()` 按 `isImportant` 过滤，而 `isImportant` 对 `level === "error"` 一律放行——不管这行是谁打的。外部扩展吐的空壳错误因此也能落盘。

### 改法

```js
const keepMine = (item) =>
    item.source === "error" ||
    item.source === "rejection" ||
    String(item.text || "").startsWith("【Memoir】");
```

三条来源：`window.onerror`（`source: "error"`）、`unhandledrejection`（`source: "rejection"`）、插件自己打的（前缀）。外部 `console.error` 不再落盘。

### 边界

真实内存爆炸类故障如果只走 `console.error` 而不带前缀，现在不会持久化。这是有意的取舍：前缀规则已经是 2.15.2 确立的硬约定，守卫测试会拦住写偏的地方。

---

## 六、P7 守卫扫描起点

`tests/console-prefix.test.mjs` 的 `walk` 起点从 `src/` 提到仓库根：

```js
const SKIP = new Set(["node_modules", "backups", ".git", "tests", "docs", ".github"]);
walk(REPO);
```

根目录当时只有 `index.js`（9 行，无 console 输出），所以这一条属于**零影响的补漏**，不是修 bug。

---

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 262 例全绿（2.15.2 为 35 文件 251 例） |
| 新增用例 | `theme-set` 4 例、`console-log` 1 例 |
| i18n | 432 key，中英缺失 0、多余 0 |
| 布局 | `settingsPage: div open=99 close=100`，存量差值 1，未新增 |
| 语法 | 改动文件全部 `node --check` 通过 |
| 视觉 | 三款苹果 + 深色对照，满格条与胶囊在深浅两套下均可见 |

## 八、影响面

- 进度条与副标的 DOM 结构只改了类名，`data-state` 取值未变，`automation-ui` 之外无引用。
- 主题删除只影响设置页选项与本地存储里的 id，回落逻辑兜住。
- 持久化过滤收窄，可能少记外部噪音，不影响自家诊断。
- 新增 3 个 i18n key，其他主题的 `label` 走原有 key，未动。

## 九、未做

- `origin/main` 仍停在 `43455a6 Initial commit`，未同步（需要 force push，用户未拍板）。
- 请求日志仍是全局 8 条、不按聊天隔离。