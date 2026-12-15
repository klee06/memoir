# memoir 2.13.7 改动记录

## 起因

「从酒馆反向代理导入」只能看到 9 个预设，而 API 钥匙库（st-api-vault）里管理着 18 条。用户质疑为什么不全。

## 两份数据的真实关系

不是「酒馆 api 存的」和「钥匙库写了反向代理的」两种东西，而是一份数据、两个写入者：

- 酒馆的预设存在 `settings.json` 的 `proxies` 数组里，由 API 面板的「保存」写入（`openai.js` 的 `setProxyPreset`）。
- 钥匙库通过 `import('../../../../openai.js')` 拿到**同一个 live 模块**的 `proxies` 数组，直接 `push` 再 `saveSettingsDebounced()`。写完之后和酒馆自己写的没有区别，数组里每项只有 `{name, url, password}`，没有来源标记。
- 钥匙库真正的库在 `extension_settings.apiVault.profiles`（`MODULE = 'apiVault'`），每条是 `{id, name, url, key, model, proxyRef, stRef, extRefs}`。只有挂了 `proxyRef` 的条目才会被它下发到 `proxies`。

memoir 原来只读 `proxies`，所以天生只能看到那 9 条。钥匙库里另外 9 条要么只对应 `secrets.json` 的密钥槽，要么存在别的扩展字段里。

合并后不会出现 18 + 9 = 27：钥匙库写进 `proxies` 的那几条会被读到两次，去重后只剩一份，结果约 18 条。

## 改法

一个平铺列表，不加分组：

| 规则 | 做法 |
| --- | --- |
| 顺序 | 酒馆预设在前，钥匙库补在后 |
| 去重 | 地址 + 密钥同时相同才合并，留先出现的那条 |
| 地址比较 | 忽略大小写与尾部斜杠 |
| 重名 | 只有真撞名才给钥匙库那条加「（钥匙库）」，再撞补 ` (2)` |
| 无地址 | 不列出，计数后写进提示 |
| 选项值 | `p:<下标>` / `v:<id>`，避免两个来源下标撞车 |
| 模型 | 钥匙库条目带 `model`，模型框为空时填入 |

## 改动文件

- `src/utils.js`：新增 `mergeProxySources()`，纯函数，不依赖 DOM 和 i18n（后缀由调用方传入）
- `src/ui/settings-ui.js`：新增 `loadProxySources()`；`populateStProxyOptions()` 改用合并结果；下拉 change 处理器按前缀解析并回填
- `i18n/zh-cn.json`、`i18n/en-us.json`：新增 `apiStProxyMergedHint`、`apiStProxySkipped`、`apiStProxyVaultSuffix`
- `tests/proxy-preset-merge.test.mjs`：新建，8 例
- `manifest.json`：2.13.6 → 2.13.7
- `CHANGELOG.md`：顶部新增 `## [2.13.7]`

## 坑点与处理

- `extensionSettings.apiVault` 可能还没加载或版本升级改结构：读取全程防御式，拿不到就当没装，退回只显示酒馆预设。
- 去重不能连「同站点两把不同 key」一起合并：判据必须是地址和密钥同时相同。
- 选项值改成带前缀后，change 处理器里原来的 `Number(value)` 必须同步改，否则全部回填失效。
- 钥匙库某些条目密钥只在 `secrets.json` 里且是掩码：这类仍然列出地址，密钥填不出时保留用户原来填的 key，不清空。
- 下拉重建后不会自动选中原来那条（每次打开设置页重新渲染），与原行为一致。

## 测试

全量 32 文件 225 用例全绿（基线 217 + 新增 8）。i18n 418 key，中英缺失 0。

布局检查仍报 `settingsPage: div open=95 close=96`，已用 HEAD 版 `panel.js` 复核，是存量结果：第 331 行那个「极其关键」的 `</div>` 是刻意关闭外层卡片的，脚本按同函数内配对判它失配，浏览器里是配平的。与本版无关，未改动。

## 下一步

同批次后续做 2.14.0：P1 触发时机改为状态驱动、P3 forceCheck 不再无条件打断、P4 收紧强行解锁、P2 统一拦截原因、P5 保存未确认不再让撤销永久失效、P6 固定 trigger 去重、P7 快照栈失效原因、P8 融合撤销空转、P9 控制台日志并入最近请求。