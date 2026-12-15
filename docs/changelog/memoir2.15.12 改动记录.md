# Memoir 2.15.12 改动记录 — 暂停时说清第几次，控制台不再被重复淹掉

## 一、问题现象

**暂停那边。** 真档截图里的红字是一句：

```
⚠️ 上次自动总结失败：signal timed out
```

但那次的实际情况是「连续第二次接口超时，按 2.15.10 的规则判定接口真的不行，暂停」。文案与事实错位，读起来像偶发失败。用户此前也一直在问「为什么暂停」。

**控制台那边。** 一次故障刷出来的序列长这样：

```
05:01:52.792 I 【Memoir】judge total=241 next=ready range=235-236 ...
05:01:53.468 L 【Memoir】收到执行指令,开始检查楼层...
05:04:23.615 I 【Memoir】judge total=241 next=ready range=237-238 ...
```

而默认档「仅插件与错误」的放行条件就是 `【Memoir】` 前缀 + error（`console-log-service.js:129-134`），等于默认档专门放行这些重复行。

## 二、根因

**根因一：`lastError` 没有次数，并且和 `reason` 互斥渲染。**

暂停分支（`automation-service.js`，2.15.10 起）写的是：

```js
config.paused = true;
config.reason = failureCode;
config.status = "paused";
```

而 `lastError` 在更早处已写成 `{ code, message, at }`，没有次数字段。展示端（`automation-ui.js`）是：

```js
reason.textContent = lastError
    ? `⚠️ ${t("automation.lastError")}：${lastError.message || lastError.code}`
    : config.reason
      ? reasonText(config.reason)
      : "";
```

三元让两者只能显示一个。生成类失败必然有 `lastError`，于是 `reasonText("timeout")` 那条中文永远走不到——缺的不是数据，是被自己的渲染逻辑吞了。

**根因二：控制台只有逐条渲染一条路。**

`panel.js` 里是一对一 `forEach`，一条 entry 一行。缓冲层（`pushConsoleEntry`）不做去重是对的（缓冲必须保真），问题只在渲染层没有聚合概念。

## 三、改法

**改动一：次数进 `lastError`，文案分三层**

1. `automation-service.js` 暂停分支补：

```js
if (config.lastError && generationFailures >= 2) {
    config.lastError.count = generationFailures;
}
```

只在「连续两次」那档写。确定性失败（原文被改、设置被改、注入不可用）`generationFailures` 已被清成 0，count 留空，文案仍是「上次」——不会说成「连续 1 次」。

2. `automation-ui.js` 改成三层判定：

| 情形 | 主行 | 次行 |
| --- | --- | --- |
| 手动暂停（`reason === "user-paused"`） | 「已暂停；已有总结与隐藏状态保留。」 | 无，且不上红字 |
| `lastError.count >= 2` | 「⚠️ 连续 2 次自动总结失败：<接口原话>」 | 「停下来的原因：<reason 译名>」 |
| `lastError` 存在但无 count | 「⚠️ 上次自动总结失败：<接口原话>」 | 暂停时同样补原因行 |
| 只有 `reason` | `<reason 译名>` | 无 |

3. 弹窗（`reminder-ui.js`）：`（连续 2 次，已暂停）` 插在「失败」之后，其余原样。

4. 点恢复时 `delete lastError.count`——否则刚恢复，红字就挂着「连续 2 次」，看着像立刻又失败了。

**改动二：控制台相邻同文折叠（只在渲染层）**

1. `console-log-service.js` 新增导出纯函数 `groupConsoleEntries(list)`：

```js
if (current && current.level === level && current.text === text) {
    current.count += 1;
    if (t < current.t) current.t = t;
    if (t > current.last) current.last = t;
    continue;
}
```

三条边界写在注释里：只在相邻之间合、级别不同不合、首末取 min/max 不依赖顺序。

2. `panel.js` 的 `renderConsoleLog()` 改为「列表 → 分组 → 整体 reverse → 渲染」：

- `count === 1`：与 2.15.11 逐字一致（时间带毫秒、无徽标）；
- `count > 1`：时间显示 `05:01:52 → 05:04:23` + `×N` 徽标，跨天时补 `MM-DD`；
- 统计行在折叠确实变少时改用 `settings.requestLogStatsFolded`：「显示 20 条（折叠后 3 行）/ 共 200 条」。

3. `formatConsoleLog()` / `formatDiagnostics()` **一行未改**。复制诊断仍是逐条原文。

## 四、为什么不把复制诊断也折叠

诊断文本是发给别人（或发给我）排查用的。折叠会丢掉「这条到底出现了几次、间隔多久」的一手信息——恰恰是判断「重试了几轮」「是不是每句话都在重复触发」的关键。所以：**界面为读，文本为证**，两边故意不一致，且这一点写进了 CHANGELOG 的 Note。

## 五、对其他正常功能的影响

| 功能 | 影响 |
| --- | --- |
| 请求日志页 | 未改动 |
| 复制诊断文本 | 未改动，仍逐条全文 |
| 控制台缓冲（200 条环形）/ 出错落盘 / 清空 / 筛选计数 | 未改动，缓冲层一行未碰 |
| 「全部原文」档 | 同样折叠，但外部扩展日志重复少，几乎看不出差别 |
| 读盘失败、本机状态类失败（`request-aborted` 等） | 不写 count，文案与 2.15.11 一致 |
| 确定性失败（`source-changed` / `settings-changed` / `injection-disabled`） | 文案主行不变，暂停时多一行原因小字 |
| 手动暂停 / 恢复 | 手动暂停不再显示过期的 ⚠️ 红字（以前会挂着）；恢复后次数被摘掉 |
| `host.save` 落盘校验 | 不受影响：`settingsKey()` 只比 mode/batch/keep/hide/paused/reason/owner/phase/pending，不含 `lastError` |
| 2.15.10 的连续计数与三处清零 | 未改动，只读它 |
| 撤销 / 隐藏 / 注入 / 体检 / 弹窗外观 | 未改动 |

## 六、验证

- 全量回归：**38 文件 286 例全绿**（2.15.11 基线 37 文件 279 例 + 新增 `console-fold` 7 例；`automation-integration` 用例数不变，新增两条断言）。
- 新增 `tests/console-fold.test.mjs` 七例：相邻合并、跨行不合并、级别不同不合并、首末取 min/max（乱序输入）、空/脏输入、缺字段、不改动原条目。
- `automation-integration.test.mjs` 补断言：连续第二次失败后 `lastError.count === 2`；读盘失败分支 `lastError.count === undefined`。
- i18n：新增 3 键（中英各一），引用 434 → 437，双向缺失 0。
- 布局：`settingsPage: div open=99 close=100` 为存量问题，本次未触碰。
- 语法：5 个改动 js 文件 `node --check` 全过。

## 七、残留

- 原因小字在 `timeout` 那条偏长（「总结接口长时间没有响应（可能是 API 断流或被拒绝），本轮已停止。」），手机上会占两行。要么给几个高频 code 配短译名，要么就接受——目前没做短译名表，避免又一套文案要维护。
- 折叠只解决「看」，不解决「占」。200 条配额仍被同文行占满时，早期的不同类型行照样会被挤出去。要真解决得在写入端做「同文压制」（同文 N 次只记一条 + 计数），那会破坏缓冲保真，暂不做。
- 跨天时间跨度只在 `count > 1` 时补日期，单条仍只有时分秒——与旧版一致，没顺手改。