# memoir 2.15.2 改动记录

日期：2026-12-15
范围：日志前缀统一，让「这行是不是插件打的」有唯一判据
前置版本：2.15.1（`ffbbd27`）

---

## 一、目的

诊断文本里的 error 行要能一眼分出归属。用户在手机上看不到控制台，只能靠这份文本判断问题出在哪。

## 二、现象

2.15.1 的实机诊断里出现：

```
22:54:35.391 E Error: {}
```

这行没有任何可诊断内容，也看不出是插件自己打的还是酒馆/其他扩展打的。同时源码里前缀写法不统一。

## 三、根因

`isImportant()` 用 `text.startsWith("【Memoir】")` 判断「自家日志」，但写入端有三处没守这条规矩：

| 位置 | 原写法 |
| --- | --- |
| `src/ui/automation-ui.js:178` | `console.error("[memoir] 自动操作失败", error)` |
| `src/services/automation-service.js:441` | `console.warn("[memoir] 消息指纹与存档不一致…")` |
| `src/ui/segments-panel.js:340` | `console.error(e)` |

`[memoir]` 是早期小写风格，`console.error(e)` 是 catch 块里临时加的一直没补文案。

补充结论：`Error: {}` 本身**不是插件产生的**。插件捕获真正的 Error 对象时，2.15.1 会输出 `Error` 或 `Error: 具体消息 | 栈帧`，2.15.0 会输出裸 `{}`，都不可能产出「前缀 + 空花括号」这种组合。它来自外部代码用两个参数打印（首参 `"Error:"`，次参是个已被摊平成空对象的错误）。

## 四、改法

只改字面量与参数，不动控制流：

- `automation-ui.js:178` → `console.error("【Memoir】自动操作失败", error)`
- `automation-service.js:441` → `console.warn("【Memoir】消息指纹与存档不一致，但总结内容一致，继续提交")`
- `segments-panel.js:340` → `console.error("【Memoir】强行保存失败", e)`

新增源码级守卫 `tests/console-prefix.test.mjs`：递归扫 `src/`，任何 `console.error` / `console.warn` 的首参数都必须是 `【Memoir】` 开头的字面量，并禁止残留 `[memoir]`。

## 五、坑点

- `automation-service.js:441` 是 warn。warn 级只有带前缀才进默认档，改完它会从「隐藏」变「显示」。这是有意的，但属行为变化。
- `segments-panel.js:340` 的 `e` 可能是字符串不是 Error。首参换成固定文案后，`e` 仍作为第二参交给 `describe`，341 行的 notify 与 `e.message` 不动。
- 不能为了让守卫通过去改 `isImportant` 的实现。判据是契约，改的是写入端。
- 守卫用宽松切片（调用点后 160 字符）判断首参，多行写法也能覆盖；不会误判注释里出现的 `console.error` 字样以外的内容。

## 六、影响

- error 级本来就全进默认档，改前缀只改显示文本，不改变可见性。
- warn 级仅这一条由隐藏转显示。
- 存储结构、环形缓冲、UI 排版、i18n 全部不变。
- 新判据：**带 `【Memoir】` 是插件自己的，不带的是酒馆或其他扩展**。

## 七、验证

1. 语法：四个改动文件 `node --check` 通过。
2. 新增 `console-prefix.test.mjs` 2 例通过。
3. 全量：35 个文件 251 例全绿（2.15.1 基线 249 + 2）。
4. i18n：432 key，中英缺失 0、多余 0。
5. 升版本后重跑全量，确认版本号改动不影响任何断言。
6. 真机：诊断默认档里自家日志全部带 `【Memoir】`，`Error: {}` 这类无前缀行可直接判为外部。