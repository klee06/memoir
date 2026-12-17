# memoir 2.15.25 改动记录

> 2.15.24 的真机验收（我在内置浏览器里跑的）抓到两处「显示与判定不一致」，
> 外加我在造测试副本时撞见的一个存档重置口子。这一版只动判据与文案，
> 不碰调度参数、不碰 `pending` / `journal` 的语义。

## 1. 验收时看到的现场

真机日志（`星途璀璨` 小存档，2.15.24）：

```
03:42:09.147 judge total=7 next=ready range=0-1 ... mode=draft      ← 真实模式：草稿
03:42:10.356 check start structural=false
03:42:10.464 check end result=scheduled                             ← 同一批事件，被按半自动收工
03:42:10.636 check start structural=false
03:42:10.745 check end result=scheduled
03:42:40.694 judge ... mode=auto-approve
03:42:42.009 exec skip=draft-discarded
03:42:42.009 check end result=draft-discarded                       ← 半秒后才读到真实配置
```

同一段时间面板上是「下一批 0–1 **可以开始** · 有一份待确认的草稿」——执行侧第一道闸
就停在 `pending` 上，一句「可以开始」纯属骗人。

## 2. 切聊天那一拍为什么会被读成半自动

`automation.state()` 的实现是：

```js
const state = () => ensureAutomation(getStore(), host.identity()?.key || "");
```

它每一拍都**现读**当前聊天的元数据。切聊天 / 刚加载完的那一瞬间，元数据可能还没落位：

- `getStore()` 在 `context.chatMetadata` 上补齐 `extensions.chat_compactor`，此时里面还没有
  `automation` → `ensureAutomation` 走「新存档」分支，返回 `{ mode: "manual", batchSize: 20, keepRecent: 10 }`；
- 或者 `identity()` 还没拿到 key，传进去的是 `""`（另一条更危险的路，见 §3）。

于是一个纯粹的时序问题，被 `tick()` 当成了结论：`mode === "manual"` → `schedule()` → 印 `result=scheduled`。
半秒后元数据到位，下一次检查读到 `draft`，才把真实结论补上。

**功能上没有致命后果**（`schedule()` 在半自动下走到 `attempt()` 也会被同一道闸门挡回来），
但它有两个代价：日志把排查的人带偏；这一拍本该开跑的机会被吞了。

## 3. 顺带堵掉的口子：空 chatKey 不许重置存档

`ensureAutomation(store, chatKey)` 原来的归属判断：

```js
const ownsIt = previous && (!previous.ownerChatKey || previous.ownerChatKey === chatKey);
if (previous && !ownsIt && isBranchChat()) { ...分支：只换归属... }
else if (previous && ownsIt) { ...补 schemaVersion... }
else { store.automation = 出厂默认; }        // ← chatKey === "" 会掉到这里
```

`chatKey === ""`（没选聊天 / 正在加载 / 切的半路上）时 `ownsIt` 为假，又不是分支，
于是**把手里这份真实的 `mode / pending / journal` 整份改写成 `manual + null`**。
调用方紧接着 `saveState()` 一次，待审草稿就凭空没了——这正是 2.15.21 那类事故的形状，
只是这次的触发条件不需要任何用户操作，只需要一个瞬间。

现在空 key 一律当「归属未知，别动」：

```js
const key = String(chatKey ?? "");
const ownsIt = previous && (!previous.ownerChatKey || !key || previous.ownerChatKey === key);
```

- 空 key：返回原样配置，不改 `mode / pending / journal`，也不往存档里写空归属；
- 真 key 到了：`if (!previous.ownerChatKey && key) previous.ownerChatKey = key`，照旧补归属；
- 归属明确不同（换文件名的副本）：照旧从出厂默认开始——这条是设计，不是 bug。

## 4. 判据搬进 guard：manual 要复读一次

```js
// src/services/automation-guard.js
export function decideCheckAction(config, { manualConfirmed = false } = {}) {
    if (config?.mode !== "manual") return "run";
    return manualConfirmed ? "manual" : "recheck";
}
```

`tick()` 的新流程：

| 判定 | 动作 | 日志 |
| --- | --- | --- |
| `run` | `automation.run()` | `started` / 真实 skip 码 |
| `recheck` | 记一笔「存疑」，按退避（0.5s 起）再读一次 | 无（不刷屏） |
| `manual` | 直接收工，不排定时器 | `check end result=manual-mode` |

为什么复读是安全的：

- 半自动本来就不自动跑，多这半秒不改变任何行为；
- 瞬时误读的那一次，复读会拿到真实配置 → `run()` → 该跑就跑，等于**把吞掉的那一拍捡回来**；
- `manualConfirmed` 在每个新窗口开头清一次，不会跨窗口串味；
- 真正半自动的窗口里最多多一次 tick（无日志），不会形成循环（第二次读数直接命中 `manual`）。

## 5. 面板：待审时只说在等谁

`renderNextLine()` 在「有楼层被改动」之后、「预计区间 / 下一批」之前插了一行：

```js
if (isAwaitingReview(config, chatKey)) {
    ... 用 pending.range 的楼层 ...
    el.innerHTML = `${pendingLabel} ${pendingRange} <span class="cc-dash-note is-warn">${t("automation.nextPending")}</span>`;
    return;
}
```

- 文案：`automation.nextPending` = 「等你确认这份草稿」/「waiting for you to confirm the draft」；
- 区间取 `pending.range.startFloor–endFloor`（缺字段就不画，不瞎猜）；
- `nextLineChatKey = chatKey` 一起写，换聊天时这一行才擦得掉；
- 半自动模式沿用 `automation.nextManual` 的标签，不另造词。

`automation.block.*` 那套「拦截原因」原样保留：它现在只在真正 `run()` 被 skip 时才出现，
不会再和 ready 胶囊同排打架。

### 5.1 真机上又抓到同一族的第二句：「可以开始 · 有一份待确认的草稿」

按下「丢弃重来」之后，面板立刻变成：

```
已暂停
下一批 0–1 可以开始 · 有一份待确认的草稿     ← 草稿已经被我自己丢了
```

原因不是凭据没清（凭据确实清了，`pending` 已成 `null`），而是 `lastSkip` 的残留：
那句话来自上一次 `execute()` 被 `skip("pending")` 拦下的记录，`blockNote()` 只在
**一分钟**后才让它过期。这一分钟里，`ready` 分支老老实实把它拼在「可以开始」后面。

修法不是缩短时效（那会伤到 `waiting-save` / `window-timeout` 这类要长期留痕的原因），
而是认清 `pending` 这一种原因在 `ready` 分支里**永远不成立**：

- 真有本聊天的待审凭据 → 上面那一支已经提前 `return`，连草稿区间都列出来了；
- 凭据已清（丢弃 / 采用）→ 再说「有一份待确认的草稿」就是假话；
- 凭据是别的聊天的 → 执行入口会先清灰，也不该在这里提。

```js
const skip = runtime?.lastSkip;
const note = skip?.code === "pending" ? "" : blockNote(skip);
```

其余原因（`host-busy`、`running`、`editing`、`waiting-save`、`window-timeout`）照旧。

## 6. 自检（逐条对着代码走）

1. `decideCheckAction(null)` → `run`：没有配置就交给执行侧报 `no-chat`，不在这里拦。
2. `recheck` 分支只读一次 `state()` 吗？——是，且不写任何状态，不 `schedule()`。
3. 新窗口重置 `manualConfirmed` 会不会打断复读？——不会：复读的定时器在同一个窗口内，
   期间 `checkTimer` 非空，新事件会共用这个定时器（`if (checkTimer) return`）。
4. 窗口到期时残留的 `manualConfirmed` 会不会带到下一次？——下一次 `forceCheck()` 开新窗口时清掉。
5. `manual-mode` 这个码会不会被面板当成人话？——只在 `check end result=` 里出现，
   面板读的是 `lastSkip`；本次没有调 `run()`，`lastSkip` 保持不变。
6. 去掉 `schedule()` 之后半自动还会不会「该跑不跑」？——不会：半自动由「保存并检查一批」驱动，
   事件层本来就不该自动开跑；且 `attempt()` 在 `mode==="manual"` 时同样直接返回。
7. 空 key 改动会不会影响「换文件名的副本」？——不会：那条走的是「两个 key 都存在且不同」。
8. 分支聊天还认不认？——`isBranchChat()` 分支只在 `ownsIt === false` 时进入，空 key 已归入 `ownsIt`。
9. 待审分支会不会挡住「有楼层被改动」的告警？——不会：改动检查排在前面，语义更急。
10. 待审 + 半自动同时成立时显示什么？——「预计区间 0–1 · 等你确认这份草稿」，两句话不冲突。

## 7. 验收数字

- 单测：**45 文件 / 359 例 / 0 失败**（guard 12→13、store 4→6、新增 `automation-next-pending` 4 例）。
- i18n：引用 447 键，zh/en 缺失 0，两边 key 完全一致。
- 布局：`workspacePage 30/30`、`summaryPage 3/3`、`settingsPage 99/99`，总结页分组与注入卡顺序 OK。
- 真机（见下一节）。

## 8. 真机复验

酒馆 1.19.1，`星途璀璨` 小存档 + 两份按存档改归属造出来的副本（`Probe3` 验完即删）。

| # | 验收项 | 结果 |
| --- | --- | --- |
| 1 | 切聊天那一拍不再印 `scheduled` | 通过。连续在「待审存档 ↔ 副本」之间切进切出十几轮，日志里只有 `exec skip=pending` / `check end result=pending` / `result=started` / `result=draft-discarded`，`scheduled` 一次也没出现 |
| 2 | 待审聊天连发事件仍 `exec skip=pending`，`pending.id/createdAt` 不变 | 通过。每次进入该聊天都只有 `exec skip=pending`；磁盘上 `pending.id=draft_57b68aea-…`、`createdAt=1797534800243` 全程未变 |
| 3 | 丢弃重来副本 `exec skip=draft-discarded`，`journal=saved` 时撤销可点 | 前半通过：点「丢弃重来」后状态转「已暂停」，下一个事件报 `exec skip=draft-discarded`、`check end result=draft-discarded`。后半沿用 2.15.24 的真机结论——本版没动 `isJournalUndoable`，且副本里没有可撤的 journal 记录 |
| 4 | 待审时 next 行显示「等你确认这份草稿」，不再出现「可以开始」 | 通过。待审存档与副本都读到「下一批 0–1 **等你确认这份草稿**」，不含「可以开始」 |
| 5 | 丢弃之后「可以开始」后面不再挂假的待审原因 | 通过。修前当场复现「可以开始 · 有一份待确认的草稿」，修后同一路径只剩「下一批 0–1 可以开始」 |

未验：长回复超过 8 秒的兜底唤醒（这台酒馆未连 API，生不出长回复），只有单测覆盖。
