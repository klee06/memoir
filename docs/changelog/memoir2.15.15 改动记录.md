# memoir 2.15.15 改动记录

> 主题：补上「第一次接口抽风」之后没人接手的断链。
> 基线：2.15.14（`26fb066`）。本轮 39 文件 299 例全绿。

## 一、目的

昨晚（2.15.9 / 2.15.10）修好了两件事：重载后能自己发现「楼层够了」，以及一次接口抖动不再立刻停机。但两次修的是**入口**和**判定**，中间那段「失败之后由谁接着跑」没有落实：成功路径末尾会排下一次自动续跑，失败路径不排。结果是存量档案在没人说话时永久停在「等待中」。

这一版补上这个缺口。

## 二、现象

可复现路径：

1. 237-238 那批开跑 → 上游 502 → 判为瞬时 → 计数 = 1 → 状态回「等待中」，`paused = false`，日志写「第 1 次，不暂停，等下次楼层变化再试」。
2. 之后什么都不发生。面板显示「下一批 237-238 可以开始」、按钮可点，但不会自己动。
3. 直到用户发一句话、切聊天、或刷新页面（`CHAT_CHANGED` → 1.2 秒后 `forceCheck()`）。

第二种形态：`schedule()` 忙等待 20×500ms 用尽后直接 `return`，`lastTrigger` 已占用，同一信号不再来，同样断在这里。

## 三、根因

| 位置 | 事实 |
| --- | --- |
| `automation-service.js` 成功路径末尾 | 只有 `processRange` 成功才排 `auto-resume`（1.5 秒后） |
| 瞬时失败分支 | 只 `notify()` + `console.warn` + `return`，不排任何定时器 |
| `app.js` | 全插件只有一个 `setInterval`（聊天可见性监控），没有周期性对账 |
| `schedule()` | `deferred < 20` 是硬上限，到点 `return`，无保底 |

即：「等下次楼层变化」在没人说话时等于永久等待，而自动总结最常用的场景恰恰是存量档案没人说话。

## 四、改法

- 新增闭包态 `generationRetryTimer` / `generationRetryUsed`（单次配额）与 `queueGenerationRetry(config, failureCode)`：
  - 20 秒后回调，捕获 `epoch`，期间换聊天 / 取消 / 暂停即作废；
  - 回调时若 `active || manualBusy || host.busy()`，顺延 3 秒，最多 10 次；
  - 否则 `void run()`（`run()` 开头自带 manual / paused / pending / draft / journal 五道闸，不会越权）。
- 瞬时失败第一次：先试排补跑，排上就 `return`（状态仍回「等待中」）；配额已用则照旧「等下次楼层变化」。
- 复位点：生成成功、`resetGenerationFailures()`（点恢复）、`chatChanged()`、`cancel()`、进入暂停。
- `schedule()`：快速窗口（`scheduleFastLimit × scheduleFastStepMs`）用尽后，再等 `scheduleSlowLimit × scheduleSlowMs`（默认 2×30 秒）。
- 上述间隔与上限全部提为 `createAutomationService` 形参（`generationRetryDelayMs` / `scheduleStartDelayMs` / `scheduleFastStepMs` / `scheduleFastLimit` / `scheduleSlowMs` / `scheduleSlowLimit`），默认值即线上值，测试可传几十毫秒。

## 五、坑点预测（与实测对照）

| 预测 | 结果 |
| --- | --- |
| 与读盘重试共用定时器互相 `clearTimeout` | 已避开：独立变量、独立配额 |
| 暂停后闹钟仍挂着，20 秒后自动开跑 | 暂停分支显式 `clearTimeout`；回调也检查 `paused` |
| 闹钟到点时上一批在收尾，机会白丢 | 忙则顺延 3 秒 ×10，不顺延计数 |
| 点恢复后旧闹钟与手动那次撞成双跑 | 恢复时清定时器 + 归还配额；`epoch` 变化亦作废 |
| 测试真等 20 秒 | 间隔参数化，用例传 40–60ms、20ms |
| 一次故障多花一次 API | 只给 1 次配额，第二次即停，不形成循环 |

## 六、会不会影响其他正常功能

- **读盘失败重试**：`retryCount` / `retryTimer` / `retryDelays` 一行未改。
- **手动模式**：`run()` 第一道闸就返回，补跑进去只是空转一次。
- **暂停 / 恢复语义**：触发条件不变，恢复仍清零、仍摘掉次数文案。
- **撤销 / 注入 / 隐藏 / 融合**：不涉及。
- **控制台与请求日志**：补跑会多一条请求记录，符合「日志是证据」。
- **唯一行为改变**：失败后从「等下一句话」变成「20 秒后自己再试一次」，多一次 API 调用。

## 七、验证

- 新增 4 例（`automation-integration.test.mjs` 33 → 37）：
  1. 第一次抽风后自己再跑、成功即清零并落盘；
  2. 补跑也失败才暂停且 `lastError.count === 2`；
  3. 换聊天作废未到点的补跑；
  4. 忙超过快速窗口后慢速重试仍把信号补上。
- 全量回归：39 文件 **299 例** 全绿（基线 295 + 4）。
- i18n：441 引用，双向缺失 0；布局为存量 `settingsPage: div open=99 close=100`。
- `node --check`：`automation-service.js` 通过。
- 真档观察要点：控制台应出现成对的「第 1 次，不暂停，20 秒后自己再试一次」→「按计划重试上一次失败的生成」，且随后确实进入生成。