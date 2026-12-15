# memoir 2.15.8 改动记录

日期：2026-12-16
范围：读盘/对账失败不再暂停自动化；迟到的失败不再覆盖新状态；退避收敛为一次
前置版本：2.15.7（`2f66c8c`）

---

## 一、目的

`paused` 一旦置真就把自动化永久锁死，只能手点「恢复」。读盘失败、锁在别处、盘上对不上这类本机瞬时问题，没理由停自动化。

## 二、现象

- 明明还差十几楼，忽然弹「自动总结失败」，工作台停在「已暂停」
- 点「恢复」之后才继续，不点就一直停
- 有时是自己主动暂停 / 切了后台，45 秒后被改写成「读取超时」

## 三、根因

### 3.1 自锁

| 位置 | 行为 |
| --- | --- |
| catch 里 | 任何失败都 `config.paused = true` |
| `schedule()` 回调首句 | `config.paused` → 直接 return，不重排 |
| `execute()` 开头 | `if (config.paused) return skip("paused")` |
| `execute()` 开头 | 唯一清 `paused` 的地方 |

`paused` 只能由 `execute()` 清，而进 `execute()` 要先过 `paused`。门锁在门里面。

那段“强行解除一切封锁”当初就是为这个写的，但它在 `execute()` 内部，而闸门在 `execute()` 外面。

### 3.2 迟到覆盖

原判据：

```js
if (localEpoch !== epoch && error?.code === "timeout") return;
```

只拦 `timeout`。而读盘用的是 `AbortSignal.timeout(READ_TIMEOUT_MS)`（`adapter:122`），**不接外部 signal**，`cancel()` 打断不了它。它一定跑满 45 秒再抛 `read-timeout`，这个码不等于 `"timeout"`，`if` 不成立，继续往下写状态。

结果：自己点的暂停 / 切后台 / 切聊天，45 秒后被改写成「上次自动总结失败：读取超时」，并按 3.1 永久停住。

## 四、改法

### 4.1 判据精确到“迟到码”

```js
if (
    localEpoch !== epoch &&
    (error?.code === "timeout" || error?.code === "read-timeout")
) {
    if (["generating", "committing", "hiding"].includes(config.status)) {
        config.status = config.pending ? "awaiting-review" : "waiting";
        config.reason = "";
    }
    return;
}
```

**没有一刀切成 `localEpoch !== epoch`。** 试过，会弄坏两件事：正常取消后界面停在「生成中」，采纳中取消丢了 `cancelled` 原因、可恢复事务标记不对。取消是立刻返回的，属于本次执行的真实结果，必须照常处理；只有跑满超时才结算的才是“迟到”。

### 4.2 失败分三档

| 失败码 | 处理 |
| --- | --- |
| `read-failed` / `read-timeout` | 静默重试**一次**、5 秒后；还失败就放弃本轮，回等待，不暂停、不弹窗，写一条 `lastError` |
| `another-tab` / `stale-tab` / `save-unconfirmed` | 不重试、不暂停，回等待，等下次触发 |
| 其余（接口错误、断流、`timeout`、`cancelled`） | 原样：`paused = true` + 弹窗 |

`save-unconfirmed` 不重试的理由：数据已经在内存里，下一次任何保存都会带上去，重试纯属浪费。

### 4.3 为什么只重试一次

第一版写的是 5 档退避（5/10/20/40/60，预算 5 分钟）。算下来最坏是：

\[
45 \times 5 + (5+10+20+40+60) = 360\ \text{秒}
\]

六分钟里界面一直「等待中」不动，比报错更像死了。而第二次失败已经能判定“不是瞬时抖动”，后面三次是在等同一个坏状态。改一次后最坏 95 秒，且下一次楼层变化通常几十秒内就到，那本来就是一次天然重试。

### 4.4 重试计数必须清在“对账通过”

```js
if (!consistent) throw automationError("stale-tab");
retryCount = 0;   // ← 只能在这里
```

放 `execute()` 开头是灾难：每次重试进入 `execute()` 都先归零，`retryCount` 永远攒不到上限，退化成**无限重试**。实测 80 毫秒内连跑 7 轮读盘。这个坑是在调试时打日志才发现的——测试只断言“至少重试一次”，无限重试也能通过。

### 4.5 留痕

手机上翻不到控制台。完全静默会让读盘坏掉表现成「一直在等楼层」，比报错更难排查。所以放弃本轮时写 `config.lastError`，工作台会显示一句：

> 读取存档失败，本轮先跳过。自动化没有暂停，下一次楼层变化会再试。

不弹窗、不暂停。

## 五、会不会影响其他正常功能

| 功能 | 影响 |
| --- | --- |
| 正常自动总结 | 不变 |
| 生成类失败弹窗 + 暂停 | 不变，一个字没动 |
| 手动暂停 / 恢复 | 不变 |
| 撤销 / 崩溃恢复 | 不变，仍真读盘、仍走 `read` |
| 普通取消 | 保持不变（见 4.1 的反例） |
| 采纳中取消 | 不变，仍标 `cancelled`、仍可恢复 |
| 工作台状态 | 读盘失败显示「等待中」；放弃后多一行原因 |
| 切换聊天 | 不变，`cancel()` 仍清定时器 |
| 两个标签页 | `another-tab` 回等待，不再弹窗 |
| 融合 | 不变，走 `manual` 独立错误处理 |

## 六、坑点

- **不能一刀切拦所有 epoch 变化**，会弄坏正常取消和采纳中取消。
- **`retryCount = 0` 的位置是死的**：放 `execute()` 开头就是无限重试。必须放在对账通过之后。
- **`queueRetry` 要 `unref`**，否则测试进程被吊住。
- **`retryDelays` 要做成参数**，否则全量回归没法快速验证“重试用完”。
- **放弃后要清零计数**，否则一次连续失败会让这个实例永远不再重试。
- **`schedule()` 的 trigger 去重**：`if (trigger === lastTrigger) return`。退避走自己的定时器，绕开了这个坑。
- **重试期间不会触发卡死看门狗**：`stuck()` 判据是 `stage !== "idle" && !active`，重试时 `finally` 已把 stage 置 idle。

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 **274 例**全绿（2.15.7 为 272，本次 +2） |
| 新增 | 读盘失败一次静默重试且不暂停、重试一次后放弃并写 `lastError` |
| 改写 | 读超时（暂停→等待）、`another-tab`/`stale-tab`（暂停→等待） |
| 无限重试 | 单跑复现脚本：修复前 80ms 内 7 轮，修复后 2 轮即放弃 |
| i18n | 433 key，中英各缺 0 |
| 语法 | `node --check` 通过 |

## 八、未做

- **没有让 `read()` 可中断。** 切聊天仍要等读盘跑满 45 秒才结算（只是不再写状态）。`AbortSignal.any([...])` 能提前断掉，但要动 5 个调用点签名，排 2.15.9。
- **`deadline = Date.now() + 5000`（等待 host.saving 结束）没动。** 失败后落回 `waiting`，不是故障。
- **`READ_TIMEOUT_MS` 仍是两份**（`adapter:9` 与 `branch-memory-service:50` 各一个 `45_000`），改一处会漏另一处。排 2.15.9。
- **`pageSuspect` 在模块级、`confirmedKey` 在实例级**，单实例无影响，2.15.9 顺手统一。