# Memoir 2.11 改动记录

## 版本状态

| 项 | 值 |
| --- | --- |
| 版本号 | 2.11.0 |
| 提交 | `2608033` |
| 分支 | `feat/memoir-fix-and-enhancements` |
| 作者字段 | `Asobi-123`（未改） |
| 备份目录 | `memoir2.11 - 段落高亮每次必亮 传输层重试` |
| 酒馆扩展 | 已 reset 到 `2608033`，工作区干净 |
| 推送 | 未推（origin 仍停在 `b4b935a`，2.9 ~ 2.11 五个提交都在本地） |

---

## A 包：段落工具的黄色高亮

### 现象

点第 1 段，金色标记闪一下就没；点别的段，干脆什么都不亮。

### 根因

不是一处问题，是三处“静默放弃”叠在一起。

**1. 定位用的是 `offsetTop` / `offsetLeft`**

```js
const baseTop = textarea.offsetTop;   // 相对 offsetParent
```

`offsetParent` 取决于祖先链上谁有定位。手机上点一下 textarea 会触发 `focus`，视口和键盘状态一变，布局可能重排，`offsetTop` 的参照就变了。算出来的位置偏一点，标记就跑到别处；偏得多，高度变成负数。

**2. 算不出位置就 return，什么都不画**

```js
if (topFrom === null || !Number.isFinite(topFrom)) {
    return;
}
```

`measureCaretTop` 在 `clientWidth <= 20` 或量取异常时返回 `null`，这里直接放弃。

**3. 高度不够也 return**

```js
if (!(boxHeight > 4)) return;
```

这是最隐蔽的一条：位置算偏导致段落在视野外，`boxHeight` 变成 0 甚至负数，于是**一个 div 都不创建**。用户看到的就是“点了没反应”。

**4. 顺带一提：滚动会把标记删掉**

```js
const drop = () => { clearSegMarker(wrap); };
textarea.addEventListener("scroll", drop);
```

手机上 `focus()` 引起的滚动常常紧跟在绘制之后到达，于是刚画上就没了。

### 改法

| 原来 | 现在 |
| --- | --- |
| `offsetTop` / `offsetLeft` | `getBoundingClientRect()` 相减，与 `offsetParent` 无关 |
| 量不出位置就 return | 按 `\n` 数行 × 行高估一个，继续画 |
| 高度 ≤ 4 就 return | 保底画一行高，位置夹在可视区内 |
| 滚动就删标记 | 滚动时重算 `top` / `height`，标记保留 |
| 定时器 1.8 秒淡出 | 不变（这是你要的“亮几秒消失”） |

消失逻辑没动：每次点击都重建标记、重新计时 1.8 秒，再淡出移除。旧的先撤掉，不会出现两条。

清理时机补了三处：点进正文（高亮让位给光标）、收起段落工具、面板重建。原来这三处都靠 1.8 秒自然过期，现在主动收，避免残留标记盖在正在编辑的行上。

### 实测

用无头 Edge 加载真实 CSS 和从源码里抽出来的四个函数（`measureCaretTop`、`segMarkerOffsets`、`paintSegMarker`、`clearSegMarker`），模拟点第 1 / 3 / 20 段：

| 点的段 | 滚动位置 | 标记 top | 标记高度 | 覆盖情况 |
| --- | --- | --- | --- | --- |
| 第 1 段 | 0 | 14px | 62px | 正好盖住「第 1 次总结」标题 + 两行正文 |
| 第 3 段 | 55 | 84px | 62px | 同上，位置准确 |
| 第 20 段 | 1155 | 84px | 63px | 同上，位置准确 |

三段都在，高度都等于三行，没有一次落空。改之前第 2 段之后就会因为高度算成负数而不画。

**一项没验到**：滚动后标记是否跟随。无头浏览器里 `textarea` 不派发 `scroll` 事件（我单独做了实验确认，事件根本不触发），所以这一条只能你在手机上看。代码是同步重算，没有依赖 `requestAnimationFrame`，理论上滚动一帧就对上。

---

## B 包：传输层重试

### 原来缺什么

只有“空回重试”（模型回了但内容是空的 / 被内容过滤），判断靠这一条正则：

```js
/empty|content[_ -]?filter|filtered|moderation|safety|policy|blocked|refus/
```

超时、断网、429、5xx 的 message 里一个都匹配不上，所以直接抛错、整段总结失败。手机上一次超时就白等两分钟。

### 判定表

| 错误 | 重试 | 理由 |
| --- | --- | --- |
| `code: timeout`（120 秒无响应） | 是 | 最典型的偶发 |
| `code: relay-http`，429 / 500 / 502 / 503 / 504 | 是 | 服务端临时问题 |
| `code: relay-http`，401 / 403 / 404 / 400 | 否 | 配置错，重试一百次也一样 |
| `code: relay-empty`（200 但没有 body） | 是 | 很像瞬时抽风 |
| `code: relay-upstream` | 否 | 酒馆把上游错误塞在 200 里，多半是 key 或参数问题 |
| `code: provider-incomplete` | 否 | 独立 API 没配好 |
| `AbortError` / `signal.aborted` | 否 | 用户主动停止 |
| message 含 `failed to fetch` / `ECONNRESET` / `ETIMEDOUT` / `ENOTFOUND` / `EAI_AGAIN` / `socket hang up` 等 | 是 | 网络层中断 |
| message 含 `Custom provider failed: 5xx / 429` | 是 | 直连模式只把状态码写进 message |
| 其他一切 | 否 | 认不出来的不赌 |

### 实现位置

包在 `provider-router.runSummaryProvider` 这一层。全项目只有 4 个调用点（总结 2 处、融合 2 处）都走它，一处包住就覆盖了三条链路：酒馆主 API、独立 API 直连、独立 API 走酒馆转发。

新文件 `src/services/transport-retry.js`，两个导出：

- `classifyTransportError(error)` —— 纯函数，返回 `{retryable, reason}`
- `withTransportRetry(task, {signal, delayMs, onRetry})` —— 跑一次，可重试就等 2 秒再跑一次

只重试一次，不递增、不递归。等待期间监听 `AbortSignal`，一中止立刻返回，不用等满 2 秒。

### 请求数上限

| 场景 | 请求次数 |
| --- | --- |
| 传输失败 → 重试 → 还失败 | 2 |
| 传输成功但空 → 空回重试 → 空 | 2（各 1 次） |
| 传输失败 → 重试成功但空 → 空回重试 | 3 |
| 传输失败 → 重试成功但空 → 空回重试里又传输失败 → 再重试 | 4（硬上限） |

和你上次定的“最坏 4 次”一致。

### 日志里能看出来

`recordRequest` 新增 `attempt` 字段，`formatRequestLog` 在第 2 次尝试那条后面加一个“重试”。一次重试成功会长这样：

```
12:01:03 · 手动总结 · 120.0s · 失败 timeout · 总结接口超过 120 秒没有响应
12:01:06 · 手动总结 · 3.2s · 出 800 字 · 重试 · ok
```

不弹 toast，按你定的。

---

## 验证结果

### 静态检查

- 语法：59 个 .js 全部通过（新增 `transport-retry.js`）
- 文案：411 个 key，中英各缺 0，单边 0（本次没加新文案）
- 页面结构：workspace 29/29、summary 3/3、settings 95/96（差 1 是既有字符串里的 `</div>`）

### 测试

| 文件 | 结果 | 说明 |
| --- | --- | --- |
| `transport-retry` | 15/0 | 新增：13 种错误分类 + 4 条重试行为（两次、一次、二次失败、中止） |
| `request-log` | 4/0 | 新增：attempt 默认值、重试标记、旧日志兼容、8 条上限 |
| `batch6-ui` | 12/0 | 改了 1 条旧断言（原来说“滚动即撤”，现在改成“滚动重算”） |
| `batch8-ui` | 14/0 | 改了 1 条（滚动监听的移除函数名变了） |
| 其余 20 个文件 | 与基线一致 | 8 个既有失败项数字一个没变 |

8 个既有失败项（与本次无关，数字必须保持一致）：

```
automation-host-adapter      7/1
automation-integration       1/5
automation-policy            1/2
automation-service           1/2
fusion-service               0/6
reminder-ui                  0/8
segment-hash-service         0/1
summary-automation-generation 1/1
```

### 推翻的旧决策

`batch6-ui` 第 10 条原来是“滚动后要撤掉标记，避免错位”，`batch8-ui` 第 12 条盯着 `drop` 这个函数名。这两条都是 2.6 / 2.8 时定的，本次改动正好推翻它们，所以测试跟着改，不是把测试改到能过为止。

---

## 回滚

```powershell
cd C:\Users\Admin\Desktop\memoir\memoir
git reset --hard c8270b8
```

酒馆：

```powershell
$ext='A:\ST\SillyTavern\data\default-user\extensions\memoir'
git -C $ext fetch 'C:\Users\Admin\Desktop\memoir\memoir' feat/memoir-fix-and-enhancements
git -C $ext reset --hard c8270b8
```

---

## 还要你在手机上看一眼的

1. **点第 1 段、第 3 段、第 20 段**，每次都要亮满大约两秒再淡出
2. **亮着的时候上下滑一下**，标记应该跟着那段走，不是消失、也不是停在原地
3. **点进正文**，标记应该立刻消失、键盘正常弹出
4. **断网状态下点一次总结**，等两秒应该看到它自己再试一次；日志里会出现两条，第二条带“重试”
5. **故意把 key 填错**，应该立刻报错、**不**重试

第 2 条是唯一没法在电脑上验的，重点看它。