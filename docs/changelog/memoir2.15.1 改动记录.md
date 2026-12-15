# memoir 2.15.1 改动记录

日期：2026-12-15
范围：诊断文本的三处信息缺陷
前置版本：2.15.0（`ac93124`）

真实触发场景：用户一进酒馆、还没进任何聊天就打开面板复制诊断，拿到的是
`Error: {}`、`range=undefined-undefined`、以及横跨 01:44 到 22:13 却没有日期的请求行。

---

## 一、目的

让诊断文本在最常见的两种场景下真的能用：初始化阶段就报错、以及跨天复盘。

## 二、现象

1. 控制台有 `22:40:40.406 E Error: {}`，没有消息、没有栈。
2. `judge total=0 next=empty range=undefined-undefined missing=-`。
3. 请求 8 条时间横跨 01:44 到 22:13，看不出哪条在前一天。

## 三、根因

1. 捕获层用 `JSON.stringify` 描述参数。`Error` 的 `message` / `stack` / `name` 是不可枚举属性，序列化结果就是 `{}`。所有以对象形式进来的错误都会退化成空壳。
2. 判定日志直接拼 `predicted.startFloor` / `endFloor`，`empty` 状态下这两个字段不存在，被模板字符串转成字面量。
3. 请求行只格式化 `HH:MM:SS`。请求日志存 `localStorage` 跨会话累积，跨天是常态。

## 四、改法

### 1. 错误对象单独摊开

新增 `isErrorLike()`（用 `Object.prototype.toString` 判 `[object Error]` / `[object DOMException]`，跨 realm 也认）与 `describeError()`：

- 输出 `Name: message`
- 有栈时附前两帧，每帧截 120 字，跳过首行（那是 `Name: message` 的重复）
- 整行控制在 300 字缓冲上限内
- 全程 `try/catch`，读属性抛错时降级成 `[unreadable]`
- 放在 JSON 分支之前，错误对象不必白跑一次序列化

### 2. 判定日志抽纯函数

`automation-ui.js` 导出 `formatJudgeLine(predicted, context)`：

```
【Memoir】judge total=0 next=empty range=- missing=- batch=2 keep=1 mode=manual
```

用 `Number.isFinite` 判断，`0` 是有效值不会被当成缺失。`renderNextLine` 只替换那一行日志的拼接，DOM 输出没动。

### 3. 请求行按需带日期

`request-log-service.js` 导出 `formatRequestTime(ms, { withDate })`；`formatRequestLog(source?)` 先扫这 8 条是否同一天：

- 跨天：`12-15 22:13:46`
- 同一天：`22:13:46`

`source` 是新增的可选参数，默认仍读内存日志，只为让单测能直接喂数据。面板 UI 里的请求行不变。

### 4. 文案

`settings.requestLogStats` 补「其余是其他扩展的普通日志」，中英同步。

## 五、坑点

- `Error.stack` 各引擎格式不同，只取前两帧、不解析，避免过度设计。
- 栈里可能带绝对路径，属环境信息不含正文，仍按 120 字截断防止撑爆缓冲。
- `describe` 是最热路径（每条 console 输出都走），错误分支必须在 JSON 之前。
- `0` 楼是合法楼层，判定日志里不能用真值判断，必须用 `Number.isFinite`。
- 请求行日期只在复制文本里加，UI 不加，两处格式不一致是有意的。

## 六、影响

- 控制台：错误行从 0 信息变成「类型 + 消息 + 两帧栈」，其余日志格式不变。
- 判定日志：只改字符串，不影响 `predicted` 计算和 UI 渲染。
- 请求日志：存储结构不变，日期由时间戳现算，老数据不用迁移。
- 面板 UI：零变化，只有统计行文案改字。
- 风险集中在 `describe` 一个函数，且全程兜底。

## 七、验证

1. `tests/diagnostics-format.test.mjs` 12 例：错误展开、无栈、自定义名字、栈只取两帧、自引用不抛错、`DOMException`、空状态写 `-`、0 楼不算缺失、请求时间带不带日期、跨天与同日、空列表。
2. 语法：三个改动文件 `node --check` 通过。
3. 全量：34 个文件 249 例全绿（2.15.0 基线 237 + 12）。
4. i18n：引用 key 432 条，中英缺失 0、多余 0。
5. 真机：重新复制诊断，需要看到具体错误消息与栈、`range=-`、请求行日期符合跨天规则。