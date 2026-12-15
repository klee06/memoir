# Memoir 2.15.9 改动记录 — 楼层够了却不开始

## 一、问题现象

用户的真实聊天 240 楼、每批 2 楼、保留 2 楼、auto-approve。总结完 235-236、237-238，工作台显示「已完成 / 可以开始 / 237-238」，界面完全正确，但自动化就是不动。

控制台：

```
05:01:52.792 I 【Memoir】judge total=241 next=ready range=235-236 missing=0 batch=2 keep=2 mode=auto-approve
05:01:53.468 L 【Memoir】收到执行指令,开始检查楼层...
05:04:23.615 I 【Memoir】judge total=241 next=ready range=237-238 missing=0 batch=2 keep=2 mode=auto-approve
```

请求日志里三条失败：05:01:48 「失败 20 · signal is aborted without reason」、05:03:00 与 05:04:15 两次 `empty-response`。

同一份代码在 14 楼、868 字的小聊天上完全正常。

## 二、根因

三条叠加，缺一条都不会犯。

**1. 打开聊天时自己的两个定时器打架。**

`app.js:136` 初始化 1 秒后 `schedule("init-force-" + Date.now())`。`schedule()` 会记下当时的 `scheduledEpoch = epoch`，定时器到点时 `if (scheduledEpoch !== epoch) return`。

而酒馆打开聊天必然触发 `CHAT_CHANGED` → `chatChanged()` → `cancel()` → `epoch++`。

1 秒这个窗口谁先谁后全看运气。小聊天写盘和重载都在几百毫秒内，`init-force` 躲得开；26MB / 241 楼，光重载就要好几秒，必撞。撞上之后那次排程就成了过期排程，直接丢弃。

**2. `chatChanged()` 只取消，不重排。**

```
cancel(); lastTrigger = ""; clearOutOfRangeWait(); notify();
```

没有 `schedule`。所以重载之后，除非用户再发一句话触发 `MESSAGE_SENT` → `forceCheck`，否则没有任何人再问一次「现在该不该总结」。

界面显示的是上一次判定留下的状态，看起来一切正常，实际已经没有在跑的东西了。

**3. 重载掐断的请求被记成接口故障。**

`cancel()` 里 `controller.abort()` 抛出的 `AbortError`（`DOMException`，数字码 20）在 2.15.8 的失败分类里落到兜底的「生成类」，处理是 `paused = true` + 弹窗。

一次正常的页面重载，在插件眼里就是一次 API 故障。用户回来看到的是「已暂停」，还得手动恢复。

## 三、改法

**改动一：`chatChanged()` 补一次续跑（`src/core/app.js`）**

在 `CHAT_CHANGED` 处理器末尾、`updateSettings({ skipZeroFloor: false })` 之后：

```js
setTimeout(() => forceCheck(), 1200);
```

`forceCheck` 是 `registerEventHandlers` 内的 `const`，定义在这个处理器之后，但回调延迟执行，不存在 TDZ 问题。

选 `forceCheck` 而不是自己写判断，是因为它已经自带三件事：20 秒、每 500 毫秒一次的检查窗口；非 manual、非 `user-paused`、非 committing/hiding 时清掉 paused/reason/status/pending/journal 的「清灰」；`host.busy()` 轮询。而且 `mode !== "manual"` 时直接就 `automation.run()`。

延迟 1.2 秒是为了等存档读完、界面渲染完，别在重载的半路上又去读 26MB。

**改动二：`schedule()` 忙时重试（`src/services/automation-service.js`）**

原来：

```js
timer = setTimeout(() => {
    if (config.paused) return;
    if (active || manualBusy || host.busy()) return;   // ← 信号就丢在这里
    void run(...);
}, 500);
```

现在把回调抽成 `attempt()`，加一个 `let deferred = 0`：

```js
const blocked = active || manualBusy || host.busy();
if (blocked && deferred < 20) { deferred += 1; timer = setTimeout(attempt, 500); return; }
if (blocked) return;
```

20 次 × 500 毫秒 ≈ 10 秒上限。`config.mode === "manual"`、`paused`、`pending`、`hasDraft()` 仍然直接 return——那些是用户的意图或已有待办，不是「忙」，重试没有意义。

**改动三：`AbortError` 单独归一类（同文件 catch）**

```js
const isAbort = error?.name === "AbortError" || error?.code === 20 || error?.code === "ABORT_ERR";
```

判完 `aborted`（用户主动取消）之后再判 `isAbort`，得到 `request-aborted`，并入「本机状态类」那一档：回等待、不暂停、写 `lastError`。

`i18n` 中英各加一条 `automation.reason.request-aborted`。

## 四、为什么这么改能对上现象

用户的三条失败刚好对应三步：

- 05:01:48「失败 20 · signal is aborted without reason」= 改动三要解决的：重载掐了请求，被记成故障。这条一旦落进 `paused = true`，后面就全停了。
- 之后两次 `empty-response` 是用户手动去点、接口真的给空内容，与本次改动无关。
- 235-236 与 237-238 两批总结成功、界面正确、自动化不动 = 改动一、二要解决的：排程被丢，没人再问。

## 五、坑点

**坑一：`forceCheck` 的 1.2 秒不能省。** 立刻调用等于在 `chatChanged()` 里同步再跑一遍，那时存档还在读、`host.busy()` 为真，反而要进 `checkDeadline` 的 20 秒窗口空转。

**坑二：`deferred` 必须每次 `schedule()` 重新归零。** 它和 `retryCount` 不同：`retryCount` 是「这一轮 API 失败了几次」，必须在整轮跑通后才清；`deferred` 是「这一次排程被挡了几回」，每次新排程都要从 0 开始，否则用久了会累积到 20 再也不会重试。

**坑三：`request-aborted` 不能并进 `cancelled`。** `cancelled` 是用户主动暂停/切聊天，有可恢复事务要处理；`request-aborted` 是外部中断，事务那一套不该跑。

**坑四：仍然不重试生成类失败。** `request-aborted` 不重试。它在重载时必然出现，重试只会烧请求，而且下一次 `forceCheck` 本来就会再来一遍。

## 六、对其他正常功能的影响

| 功能 | 影响 |
| --- | --- |
| 手动模式 | `mode === "manual"` 仍在 `attempt` 最前面直接 return，不受重试影响 |
| 用户主动暂停 | `paused` 判断在最前，不重试。新增测试专门锁这条 |
| 有待审草稿 | `pending` / `hasDraft()` 仍直接 return，不会趁忙偷跑 |
| 生成类失败 | 分类顺序未变，仍在最后兜底弹窗 + 暂停 |
| 读盘类失败 | 重试一次的分支在 `request-aborted` 之前，互不干扰 |
| 双端同聊天 | `another-tab` / `stale-tab` 分支未动 |
| 换聊天 | 只多了一次 1.2 秒后的 `forceCheck`，其余逻辑原样 |

## 七、验证

- 语法：`app.js`、`automation-service.js` 过 `node --check`
- i18n：中英各 582 key，双向缺失 0
- 全量回归：37 文件 277 例全绿（基线 274 + 新增 3）
- 新增用例：
  - `an aborted request returns to waiting instead of pausing`
  - `schedule waits out a running batch instead of dropping the resume`
  - `schedule does not retry when automation is paused`

## 八、残留

- `READ_TIMEOUT_MS` 仍有两份（`automation-host-adapter.js:9` 与 `branch-memory-service.js:50`），改一处会漏另一处。
- `read()` 用 `AbortSignal.timeout` 且不接外部 signal，切聊天仍要干等 45 秒才结算。要根治得换 `AbortSignal.any`。
- 2.15.8 的读盘重试是「一次 5 秒」，若那次重试也失败就放弃本轮，等下次楼层变化。