# memoir 2.13.4 改动记录

日期：2026-12-15
分支：`feat/memoir-fix-and-enhancements`（HEAD 起点 `527f41e`，2.13.3）

## 一、现象

手机上全自动模式，已经聊到 301 楼，每批 15 楼、保留 1 楼，仪表盘写着「下一批 285–299 可以开始」，但状态徽章是「等待新增楼层」，进度条没满。橙红字还挂着一条「上次自动总结失败：signal timed out」。「恢复并检查一批」按钮**显示着但点不动**，只能刷新页面。

楼层算术是对的：`limitMes = startMes + batchSize + keepRecent - 1 = 285 + 15 + 1 - 1 = 300`，`currentMaxFloor >= limitMes` 带等号，301 楼（索引 300）满足，`predictNextRange` 返回 `ready`。

`signal timed out` 是 `config.lastError` 里的历史记录，只在 `saveTerminalPhase(completed)` 时清，不参与当前判定，不是这次的病因。

## 二、原因：手动锁没有出口

关键证据是恢复按钮**可见但禁用**：

```js
byId("recover").hidden = !unresolved;   // 有未完成 journal 才出现
byId("recover").disabled = runtime.busy; // 忙就禁用
```

可见说明有未完成记录，禁用说明 `runtime.busy` 为真。而 `runtime.busy` 是：

```js
get busy() { return stage !== "idle" || manualBusy; }
```

链条：

1. 自动总结正在跑一批（请求总量约 26.8 万 token）。
2. 用户去设置页保存了一次自动化参数，走 `manual()`，先 `manualBusy = true`。
3. 接着 `cancel(); if (active) await active;` —— **没有任何超时**。
4. `cancel()` 只做 `epoch++`、`clearTimeout(timer)`、`controller.abort()`。手机上长请求常常不响应 abort，`active` 永不结算。
5. `manualBusy` 永久为 `true` → `runtime.busy` 永久为真 → 恢复按钮永久禁用。
6. 每次 `execute()` 首行 `if (!target || active || manualBusy || host.busy() || isEditing()) return;` 静默返回，状态冻结在 `waiting`。
7. `stuck()` 判手动锁卡死时要求 `!active`，而 `active` 正好挂着，于是永远返回 `null`，「释放」入口也不出现。

三层叠加：**没有超时 → 判据不成立 → 唯一解锁按钮被禁用**，只能刷新页面。

## 三、改法

### 1. 等待上一批加 3 秒上限

`src/services/automation-service.js`，新增常量与带超时的等待：

```js
const MANUAL_ACTIVE_WAIT_MS = 3000;
...
if (active)
    await Promise.race([
        Promise.resolve(active).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, MANUAL_ACTIVE_WAIT_MS)),
    ]);
```

正常收尾（写盘 + 注入同步）都在 3 秒内，等满还没回来就说明旧任务不会结算了。继续执行不会写坏数据：`host.lock` 与 `diskInSync` 仍会拦住真正冲突的写入，撞上会报 `stale-tab`。

### 2. `stuck()` 不再要求 `active` 为空

```js
const manualStale =
    manualBusy &&
    manualAnchor > 0 &&
    now - manualAnchor >= manualLimit;
```

三档阈值不变：普通 45 秒、融合 5 分钟、收尾 20 秒。融合本来就不是 `active` 路径，这条改动对它没有影响。

### 3. 恢复按钮到点自动可点

`src/ui/automation-ui.js` 新增 `syncRecoverState()`：

```js
const stuckNow = runtime.busy ? runtime.stuck?.({ forAutoRelease: true }) : null;
el.disabled = !runtime.host.identity() || (runtime.busy && !stuckNow);
if (runtime.busy && !stuckNow) recoverTickTimer = setTimeout(syncRecoverState, 1000);
```

不忙时可点；忙但锁未超阈值先压住，按秒复查，45 秒到点自己亮。用 `forAutoRelease: true` 忽略 flagged，避免「被拦过一次」就当成超时。

对应地，`manual()` 在 `recovery && deadlock` 时直接摘内存锁，不再去等那个不会结算的旧任务。恢复本身不生成新总结、不重复写入，后面仍走磁盘对账。

### 4. 先校验待对账记录，再写暂停态

`manual()` 的 `invoke` 里，`recovery-required` 的检查挪到 `config.paused = true; config.reason = "manual-operation"` 之前。原来的顺序下，一旦抛错，暂停态已经写进去了，一次失败的保存会给后续留个假暂停。

## 四、没动的

- `GENERATION_TIMEOUT_MS`（240 秒）不变。这次不是超时值的问题。
- `stuck()` 仍然只报不自动释放，避免误判打断正在跑的融合。
- 选批、预测、进度条、隐藏边界、提示条、折叠条、过滤器、融合全部未改。

## 五、验收

- 全量测试：31 文件 210 用例全绿（2.13.3 为 30 文件 205 例，新增 `tests/automation-lock-recovery.test.mjs` 5 例）。
- i18n：无新增 key。
- 备份：`B:\酒馆插件\memoir\backups\memoir2.13.4 - 手动锁超时 恢复入口`。