# memoir 2.13.1 改动记录

两件事：提示条换成实色底 + 爪印；修掉「刷新页面就报 source changed」。

---

## 一、提示条：从毛玻璃细线改成实色 + 爪印

### 为什么换

2.12.6 的配方是「90% 通透中性毛玻璃 + 左侧 3px 彩条」。看着高级，但用户在读正文，提示条在屏幕顶部——周边视觉接不住。
2.13.0 想用「进场整条染色 0.8 秒」解决，实机反馈是深色主题下不明显，而且手机上多一事不如少一事。

2.13.1 改成静态方案：不靠动画，靠「底色抬升 + 面积」。

### 定稿参数

| 项 | 深色 | 浅色 |
|---|---|---|
| 底色 | `rgba(39,50,64,.97)` | `rgba(226,235,246,.98)` |
| 文字 | `#eef2f7` | `#1f2937` |
| 边框 | `1px rgba(255,255,255,.12)` | `1px rgba(20,40,70,.12)` |
| 阴影 | `0 12px 30px rgba(0,0,0,.46)` | `0 10px 22px rgba(30,45,70,.16)` |

- 左侧条：`flex:0 0 4.5px`，`border-radius:2.5px`，靠容器 padding 内缩，不贴边。
- 右侧爪印：42×42 实心 SVG，心形肉垫 + 四个脚趾（内侧大、外侧小），`fill` 取与左条同一个 accent，肉垫 `.95`、脚趾 `.88`。
- 语义色沿用旧表：info `#3b82f6/#2563eb`、warning `#f59e0b/#d97706`、error `#ef4444/#dc2626`、success `#22c55e/#16a34a`。
- 尺寸：移动端字号 12、padding `11px 15px`、圆角 10、`maxWidth calc(100vw - 28px)`、top 10；桌面字号 13、padding `12px 17px`、圆角 12、`maxWidth 380px`、top 18。
- 错误色爪印不透明度降到 `.8`：纯饱和红 + 实心肉垫在小卡片上像血手印。
- 常驻条（`timeout:0`）不加爪印。

### 爪印为什么不压在字上

第一版按「文字 z-index 2、爪印 z-index 1」做背景水印，不预留右侧空间。实际渲染出来，短句卡片是 `fit-content` 宽，右端正好落在爪印位置——「第 1-20 楼已总结完成」的「完成」、「有楼层内容变动，先去总结区处理」的「处理」都被色块糊住。字虽然在上层、仍然可读，但看起来脏。

改成独立 flex 格子：`flex:0 0 42px;align-self:center`，排在文字后面。卡片因此宽约 51px（42 + gap 9），但**永不重叠**。长句到 `max-width` 才换行，图案始终钉在右端。

### 代码位置

- `src/utils.js`：新增 `pawMarkup(accent)`、`toastShellStyle({dark,isMobile})`；`notify()` 与 `notifyDetail()` 共用外壳。删除 `mountToastWash()`。
- `src/ui/panel.js`：删除 `@keyframes memoir-toast-wash-strong/soft`、`.memoir-toast-wash`、`.cc-wash-strong/.cc-wash-soft`、`@media (prefers-reduced-motion:reduce)` 那条兜底。

### 走过的弯路（别再走）

| 方案 | 结论 |
|---|---|
| 整条实心彩底 | 多条同时出现像一叠报错横幅 |
| 左侧 60px 色带 | 卡片只有 60px 高，比例失衡 |
| 整卡淡染 + 圆形图标 | 玻璃质感消失，不如小条高级 |
| 顶边彩线 / 外圈发光 / 位移脉冲 | 用户明确否决 |
| 纯黑白反色 | 配美化皮肤太极端 |
| 雾蓝 / 薄荷 / 石墨 / 藏蓝纯色底 | 用户要「保留左侧小条不贴边」的形态 |
| 右缘同心圆 / 方格纸 / 兔耳 / 猫头轮廓 | 卡片高度放不下具象轮廓，猫头只露两只耳朵像「山」 |
| 数学符号 ∑∫√ 竖排 | `∫` 渲染成 `J`、`√` 成 `V`，像乱码 |
| 书脊三竖条 / 书签丝带 | 像信号强度、像下载按钮 |
| **实色底 + 4.5px 条 + 42px 爪印（采用）** | 图案天生紧凑，42px 里能完整成立 |

---

## 二、刷新页面误报 source changed

### 用户看到的现象

动了一个跟前文完全无关、也不会替换内容的正则（`<ws_comments>`，聊天里出现 0 次），一刷新聊天页面，自动总结就报「源消息或已有总结范围发生变化」，停在那里。

### 排查结论

先按「内容真的变了」查，三次都不成立：

1. 用 241 楼真实聊天按 `chat_compactor` 键重算指纹：`#1 楼 0-234 hv=2 changed=false 取 235/235 MATCH`，不匹配 0/1。
2. 主线与 `- Branch #2.jsonl` 逐楼比 `mes/name/swipe_id/is_user`：差异 0 处；整个聊天 `<ws_comments>` 出现 0 次。
3. 抛 `source-changed` 的路径（`verifyApprovedSources`）一定会先写 `changed = true` 再存盘；而文件里 `changed=false`，说明**根本没走到那条路**。

真凶在两处，都不写标记，所以文件看着干干净净：

- `automation-policy.js` 的 `selectAutomaticRange`：区间越界（`endMes >= messages.length`）直接返回 `{reason:"source-changed"}`。刷新时 `context.chat` 还没装满，`234 >= 230` 就判死。
- `stale-detection-service.js` 的 `syncSegmentStaleState`：消息长度不够时直接 `markApprovedRangeChanged()`。这个标记**会存盘**，所以同一条区间会被永久挂上「有变动」，自动总结被自己的标记卡住，必须手动点「批量重新校验」才能解开。

### 改法

- `selectAutomaticRange` 增加第 5 个参数 `options.outOfRangeWaitedMs`，导出 `OUT_OF_RANGE_GRACE_MS = 5000`。越界先返回 `{reason:"waiting", outOfRange:true}`；超窗才返回 `source-changed`。字段本身坏掉（起点为负、起止颠倒、非整数）仍然立刻拦——那种等多久都不会好。
- `automation-service.js` 模块内维护 `outOfRangeSince`：第一次撞见越界时开始计时，`outOfRangeOptions()` 把「等了多久」递给策略层；区间回到边界内就清零；`chatChanged()` 也清零（换聊天等于换一套楼层）。
- `syncSegmentStaleState` 先用本轮 `loadedFloors` 判一下：区间还在装载范围之外就 `continue`，不写任何标记。
- 为什么是 5 秒：刷新一般 1-2 秒内装完，慢网络 3-4 秒；5 秒既覆盖真实装载，又不至于让真错误等太久。

---

## 三、指纹版本读法统一

`hashVersion` 字段和 v2 算法是同一次提交（`b2cfef6`）加的，所以：

- 有 `hashVersion: 2` → v2
- 其余（缺失、1）→ v1

散在各处的 `hashVersion || 1` 语义本来没错，但默认值容易走样。现在统一成 `segment-hash-service.js` 的 `resolveHashVersion(record)`，替换了 6 处调用点（`automation-service` 三处、`approval-service`、`stale-detection-service`、`range-revalidate-service`、`fusion-service`）。

同时加 `isKnownHashVersion(record)`：认不出来的版本号（手改过 json、来自更新的版本）算不出可信指纹。

- `verifyApprovedSources`：认不出来就跳过这一条，不判死。真缺指纹的区间由体检里「没有源指纹」那条负责提示。
- `fusion-service`：认不出来直接拒绝。融合是破坏性操作，宁可不动。

另外补了一个漏传参数：`automation-service.js` 的 `finish()` 里「批准后自动隐藏」重算指纹时没传版本，一律按默认 v2；v1 记录会稳定判成内容已变。现在按 `journal.hashVersion` 算。

---

## 四、验证

- 全量测试：30 文件 199 用例 → **202 用例全绿**（policy +2、segment-hash +1）。
- i18n：416 key，zh/en 缺失 0。
- 布局：workspace 30/30、summary 3/3、settings 95/96（长期已知误报）。
- 视觉：`toast-final.png` 深/浅 × 四语义 + 长文案 + 常驻条，确认爪印与文字不重叠、红爪印不刺眼。