# memoir 2.13.0 改动记录

两件事：提示条进场脉冲、融合撤销按分叉处理。

## 一、提示条的可见性（视觉）

### 问题

提示条原本只有左侧一根 3px 的彩条在传达语义，卡片底色是中性毛玻璃。这套在"看着它"的时候很干净，但用户在读正文，眼睛在屏幕中段，提示条出现在顶部——**周边视觉对细线的分辨率极低**，一根 3px × 22px 的竖线（约 66 平方像素）基本等于不存在。

试过的方向都记录在这里，免得以后重复走：

| 方案 | 结论 |
|---|---|
| 整条实心彩底 | 能看见，但多条同时出现（"已撤销"+"已自动恢复"）像一叠报错横幅，太吵 |
| 左侧 60px 色带 + 右缘渐隐 | 卡片只有 40px 高，塞一根 60px 宽的竖条比例失衡，像贴纸 |
| 整卡淡染 + 圆图标 | 好看，但把整块毛玻璃都染了，玻璃质感消失，反而不如原来的小条高级 |
| 顶边 2px 全宽彩线 | 视觉上成立，用户明确否决 |
| 外圈常亮发光 | 黑底上糊边发脏，浅底上像荧光笔；常亮动画持续耗电 |
| 进场位移 + 变色 | 位移确实最能抓余光，用户不要位移，砍掉 |
| **一次性染色淡出（采用）** | 保留全部现有外观，只在出现后 0.8 秒内让整条从着色褪回透明 |

### 实现

`src/ui/panel.js` 的 CSS 段新增：

```css
@keyframes memoir-toast-wash-strong{0%{opacity:.28}30%{opacity:.11}65%{opacity:.022}100%{opacity:0}}
@keyframes memoir-toast-wash-soft{0%{opacity:.22}30%{opacity:.085}65%{opacity:.016}100%{opacity:0}}
.memoir-toast-wash{position:absolute;inset:0;pointer-events:none;border-radius:inherit;z-index:0;
  animation-duration:.8s;animation-timing-function:cubic-bezier(.16,.84,.3,1);
  animation-iteration-count:1;animation-fill-mode:both}
```

`src/utils.js` 新增 `mountToastWash(toast, accent, dark)`：建一个真实的 `span`（不是伪元素，颜色走内联，避免在 keyframes 里用 CSS 变量），插到卡片最前面，`animationend` 时移除，另有 1.4 秒定时器兜底（开了 reduced-motion 时没有 animationend）。

`notify()` 与 `notifyDetail(timeout>0)` 调用它；`notifyDetail(0)` 是常驻条，不调用。左侧条和正文都加了 `position:relative;z-index:1`，保证内容压在染色层之上。

### 为什么这样不卡

- 动画属性只有 `opacity`，走合成器，主线程不参与。
- 不碰 `background-color`，避免每帧触发父级 `backdrop-filter` 重新模糊。
- 不加 `will-change`，避免长期占合成层。
- 动画结束即移除节点；只给瞬时提示加，常驻条不加。

曲线 `cubic-bezier(.16,.84,.3,1)` 是"先快后慢"：头 240ms 掉掉大半浓度，剩下 560ms 慢慢化干净。不用 `linear`（像进度条）、不用 `ease-in-out`（首尾都犹豫，最像 PPT）、不加回弹。

## 二、融合撤销按分叉处理

### 问题

`pushDoc()` 原本有一条硬规则：指针停在中间时，新的一步**插在当前格之后，绝不截断未来**。这条规则是为普通编辑准备的——你撤回一步改个错字，不希望后面的步骤被清空。

但融合不是编辑。它是在当前这一步上另开一条时间线。同一条规则套上去，就变成：

```
三段 --融合1--> 0-5₁ --(撤销)--> 三段 --融合2--> 0-5₂ --融合1--> 0-5₁
```

也就是把两条线接成了"之"字。表现就是：融合之后撤销能撤出好几条内容相同的记录，还能在它们之间来回走。

### 改法

`pushDoc(stack, doc, label, { truncate })`：

```js
if (truncate && stack.index < stack.entries.length - 1) {
    stack.entries.splice(stack.index + 1);
}
```

只有 `commitStructuralChange(..., { truncate: true })` 会走到这里，目前只有 `segments-panel.js` 的融合调用点传了它。删段、体检修复、分支继承、重叠处理一律维持原行为。

配套新增 `pruneFusionToStack(stack)`：截断后，把 `keyBefore`/`keyAfter` 都不在当前栈里的融合快照条目删掉。不删的话，撤销到底时 `findFusionEntry` 仍会从旧线把内容捞回来，等于绕过分叉。

失败路径不需要特判：`commitStructuralChange` 在异常和对齐校验失败时直接 `applyDoc(before)` 并抛出，根本走不到 `pushDoc`。

### 语义

分叉之后，旧那条线还存在（`fusionSnapshots` 里可能还留着一对），但**当前路径不能经过它**。想回到融合1 的结果，只能重新融合一次。

## 三、测试

- 新增 `tests/fusion-branch.test.mjs`，3 个用例：同一步重新融合不叠重复；被放弃的分支不可达（撤销两次返回 `reason:"start"`）；融合失败不动历史（`canRedo` 仍为真，重做仍可用）。
- 全量 30 文件 199 用例全绿（2.12.9 基线 29 文件 196 用例，新增 1 文件 3 用例）。
- 视觉验证：`C:\Users\Admin\AppData\Local\Temp\memoir-verify\pulse-verify.mjs` 从 `panel.js` 抽出真实 CSS，用 `animation-delay` 负值 + `animation-play-state:paused` 把动画冻结在 0 / 240 / 520 / 800ms 四帧截图确认。

## 四、风险与已知边界

- `backdrop-filter` 元素内部子层的透明度动画，在部分浏览器（iOS Safari 尤甚）可能出现一次闪烁。这是视觉瑕疵不是卡顿。若实机出现，降级方案：动画期间临时去掉 `backdrop-filter`，改用不透明度 0.95 的纯底色，结束再恢复。
- 纯颜色变化比"颜色 + 位移"在余光里弱一档，这是位移被砍掉后的必然代价，接受。