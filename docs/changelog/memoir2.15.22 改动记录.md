# memoir 2.15.22 改动记录（草稿被覆盖的补刀）

## 2.0 事故现场

真机副本（`星途璀璨`，mode=draft，batch=2，keep=1，floors=5）上出现：

- 两次「总结 0 楼 - 1 楼 成功！草稿已生成」toast；
- 两个不同 draft ID（`draft_ebe26171…` → `draft_57b68aea…`），区间都是 `#0-1`；
- 请求日志两条 `自动总结 · ok · 入 3169 字 · 出 102 字`，间隔约 1.5 分钟；
- 诊断快照：`status=awaiting-review / pending=yes / ranges=0(-)`。

结论：同一段楼层被生成了两份草稿，后一份覆盖前一份。

## 2.1 根因

2.15.21 只在**执行侧**认了「待审」这个中间态：

```js
const awaitingReview = mode === "draft" && status === "awaiting-review" && pending;
if (mode !== "manual" && reason !== "user-paused" && !awaitingReview && ...) { ...pending = null... }
```

**事件层的清灰块没认**，仍然是：

```js
if (mode !== "manual" && reason !== "user-paused" && !busy) {
    status = "idle";                       // ← awaiting-review 被抹成 idle
    if (pendingIsForeign(pending)) ...     // pending 本身留着了
}
```

于是下一个楼层变化（`floors total=5`）走一遍 `forceCheck`：`pending` 还在，但 `status` 已经变成 `idle`。紧接着进入 `execute()`，`awaitingReview` 因为 `status !== "awaiting-review"` 而不成立，解封块把 `config.pending = null` 真正执行掉，闸门 `skip("pending")` 失效 → 同一段楼层重新生成 → 覆盖。

这是典型的「规则写了两份、改了一份」。

## 2.2 修法：规则只留一份

新增 `src/services/automation-guard.js`：

- `isAwaitingReview(config)`：`draft` + `awaiting-review` + `pending` 三者同时成立；
- `shouldResetLock(config)`：手动模式 / `user-paused` / 待审，三种情况一律返回 false。

三处改成同一份判断：

| 位置 | 原来 | 现在 |
| --- | --- | --- |
| `app.js` `forceCheck` 清灰块 | `mode !== "manual" && reason !== "user-paused"` | `shouldResetLock(config) && !automation.busy` |
| `app.js` 开机 1 秒解封块 | `mode !== "manual" && reason !== "user-paused"` | `shouldResetLock(config)` |
| `automation-service.js` `execute()` | 内联三段条件 | `isAwaitingReview(config)` |

## 2.3 顺带补一个时序漏洞

`whenIdle` 等的是 `GENERATION_ENDED / GENERATION_STOPPED / MESSAGE_RECEIVED`，但酒馆的 `isGenerating` 在 `finally` 里才落回 `false`——事件可能早几十毫秒。原来此时会**再挂一轮事件等待**，而下一个事件可能远到下一句话，只能靠 30 秒兜底醒，表现为「该总结晚半分钟」。

现在：`wokenByEvent` 标记这一轮是被事件叫醒的；若醒来看见还忙，跳过事件等待、直接走短退避（2 次 × 500ms），最坏约 1 秒再判。

## 2.4 十条自检（增量部分）

| # | 关注点 | 结论 |
| --- | --- | --- |
| 1 | 目的 | 待审草稿不能被任何自动行为覆盖；「清灰」规则只留一份实现 |
| 2 | 逻辑 | 待审 = 流程中间态而非封锁；抹掉 `status` 等于抹掉凭证，比抹掉 `pending` 更隐蔽 |
| 3 | 方案 | 抽 `automation-guard`，三处共用；新增 `wokenByEvent` 短路 |
| 4 | 坑点 | 待审永久卡住 → `commit()` 必清、丢弃重来会清、异聊必清；短退避次数用尽 → 仍是「等下次楼层变化」，不循环 |
| 5 | 性能 | 只多一次布尔判断，无新增定时器 |
| 6 | 与其他功能联系 | 只替换条件表达式，清灰块内其余动作（journal 清理、刷新）不变 |
| 7 | 不影响其他功能 | `another-tab` / `capability-unavailable` 这类非用户暂停仍可被事件解开，不会制造新的「该总结不动」 |
| 8 | 其他 | 面板在待审期间显示「待人工审核 + 确认采用 / 丢弃重来」，与状态一致 |
| 9 | 方案反思 | 2.15.21 的教训不是漏条件，是同一规则写三份；所以本次不补条件，先收敛实现 |
| 10 | 螺旋上升 | 以后凡是「能不能动用户的暂停 / 待审状态」的判断，一律走 `automation-guard`，并用单测钉住 |

## 2.5 验收

- 全量 `run-all.ps1`：**44 文件 / 335 例 / 0 失败**（2.15.21：43 / 328）。
- 新增 `tests/automation-guard.test.mjs`（6 例）；`automation-idle-event.test.mjs` 9 例，新增「待审状态本身也不能被抹掉」「事件叫醒后仍忙走短退避」两条。

## 2.6 追加（2.15.23）

待审凭证保住之后暴露出配套动作的缺口：**「丢弃重来」没有清 `pending`**。它只写 `paused / draft-discarded`，凭证还挂在 `config.pending` 上；2.15.22 起 `skip("pending")` 真正生效，于是用户点「恢复并检查一批」会被自己的旧凭证挡住，表现成「点了没反应」。

修法：`draft-panel.js` 的驳回分支在写状态前 `runtime.state().pending = null`，与 `commit()` 里「采用即清」对齐。确认采用走 `commit()`（本来就会清），换聊天走 `pendingIsForeign`（异聊才清），三条出口都齐了。
