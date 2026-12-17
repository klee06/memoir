# Memoir 2.15.27 改动记录

版本：2.15.27（2026-12-18）
基线：2.15.26（`fe03848`）
提交：`29c3f0b` fix(ui): 生成中不再说「本轮没跑」，失败后给出可点的重试出口

---

## 1. 这一版解决什么

2.15.26 定版后，用户在真机上（2.15.24 截图 + 诊断快照）指出两处自相矛盾：

**问题一：生成明明在跑，面板却说「本轮没跑」。**
状态胶囊是「生成中」，同一块区域却写着
「下一批 40–59 可以开始 · 忙太久，本轮没跑，再变时重试」。
诊断快照印证：07:15–07:17 反复 `check end result=timeout` + `check defer 10s`，
随后 07:17:20 才 `生成失败（timeout）第 1 次`。

根因在 `src/core/app.js`：check 窗口（约 25 秒）到期时会记一条
`automation.noteSkip("window-timeout")`，而这个码属于**常驻**集合（不自动过期）。
用户自己这一批正在生成时，窗口只是在「等自己」，却照样被记成「没跑成」，
于是那句口语文案一直挂在「生成中」旁边。

**问题二：两次失败后直接停在「等待新增楼层」，没有任何可点的出口。**
只剩一条 ⚠️「上次自动总结失败：总结接口超过 120 秒没有响应」，
「恢复并检查一批」是**灰的**——它当时只在 `paused` 时可点。
用户除了再发一句话，没有任何手动重试方式。文案本身也太口语。

## 2. 改法（8 文件 / +157 −12）

1. **`src/core/app.js`：窗口到期加闸门。**
   只有 `!automation.busy` 时才写 `window-timeout`；自己这批在跑时的窗口到期
   属于「在等自己」，不再记账。

2. **`src/ui/automation-ui.js` `renderNextLine()`：把「正在跑」摆在所有备注之前。**
   `case "ready"` 分支最前面插入 `if (runtime?.busy)` → 直接渲染
   「下一批 X–Y · 正在生成这一批」并 return，任何 skip 备注都不参与这一行。

3. **新增模块级纯函数 `retryableFailure(config)`**：
   `lastError` 存在且 `level !== "skip"` 即视为「上一次真的没跑成」。

4. **失败态下给出唯一手动出口。**
   `retryable = !config.paused && retryableFailure(config)` 命中时，
   ready 行改写为「… 可以开始 · 上次没生成成功，点「恢复并检查一批」可立刻重试」，
   优先于 pending / blockNote 分支。

5. **「恢复并检查一批」可用性放宽**：
   由 `config.paused` 改为 `!config.paused && !retryableFailure(config)` 才禁用——
   真失败停在等待态时按钮可点。`action("resume")` 里同时补
   `if (!runtime.state().paused) runtime.state().lastError = null;`：
   点「再试一次」要把失败痕迹收掉，否则红字与提示看起来像点了没反应。

6. **i18n**：新增 `automation.nextRunning`（zh「正在生成这一批」/ en「generating this batch now」）、
   `automation.nextRetry`（zh「上次没生成成功，点「恢复并检查一批」可立刻重试」/
   en「the last run didn't finish; press Resume & check to retry now」）；
   两条口语文案（`automation.block.waitingSave` / `automation.block.windowTimeout`）
   改写为「酒馆持续忙碌/存盘较慢，本轮检查未能执行，稍后自动重试」。

7. **测试**：新增 `tests/automation-running-and-retry.test.mjs` 5 例
   （busy 分支必须早于备注、`window-timeout` 只在非 busy 时记、失败态按钮可点且清痕迹、
   next 行给出唯一手动出口、全量文案里不许再出现「本轮没跑」「忙太久」）。

8. 顺手修掉一条**测试自身**的脆弱点：`tests/automation-next-pending.test.mjs`
   原先按固定 4500 字符截取源码，函数一变长就会把断言悄悄截没
   （本版就踩到，两个老用例先失败）。改为「截到下一个 `\nfunction ` 声明」。

## 3. 明确没改的东西

- 超时失败仍然**不排** 20 秒补跑（否则「跑满 120 秒 + 再等 20 秒」叠成四分钟）；
  连续失败升级为暂停的判据也没动，仍然只对非 timeout 生效
  （这就是快照里两次都写「第 1 次」的原因——计数是单次执行内的局部量）。
- 「已暂停时下一批仍写可以开始」用户明确说**不用**改，保持原样。

## 4. 测试

- 全量 46 文件 365 例通过（2.15.26 为 45 文件 360 例）。
- i18n：引用 449 键，zh/en 缺失 0、单边 0。
- 布局：workspacePage 30/30、summaryPage 3/3、settingsPage 99/99，三项结构断言 OK。

## 5. 真机验收（酒馆 1.19.1，本机 A:\ST）

外部中转站 `odyfree.spinsnow.fun` 的 `/chat/completions` 依旧全线挂起，
本轮用可控 mock（`127.0.0.1:8123`，fast/slow/hang/fail 四档）配合探针存档验证。

| 场景 | 造法 | 结果 |
| --- | --- | --- |
| 生成中不再说「本轮没跑」 | mock=slow（单批 40s，跨过约 25 秒的 check 窗口） | 全程「下一批 0–1 · 正在生成这一批」，跨窗口后不变，日志里 `window-timeout` 一次都没出现 |
| 慢速批正常走完 | mock=slow × 2 批 | 两批各成功后自动续跑，最终「已完成 · 下一批 4–5 还差 1 楼」 |
| 失败态有手动出口 | mock=hang（120 秒超时） | 超时后停在「等待新增楼层 · 下一批 0–1 可以开始 · 上次没生成成功，点「恢复并检查一批」可立刻重试」，「恢复并检查一批」为可点状态 |
| 点恢复真的能重跑 | 上一步原地把 mock 切回 slow，点「恢复并检查一批」 | 红字与失败痕迹立即消失，状态转「生成中」并写「正在生成这一批」，随后成功、链路继续 |
| 连续失败升级暂停不受影响 | mock=fail（HTTP 500） | 两次失败 → 「已暂停」，原因写明 `Internal Server Error` 与暂停缘由，恢复按钮可点 |

验收期间真实存档 `星途璀璨 - 2026-12-17@22h46m11s311ms.jsonl`
（`mode=draft / status=awaiting-review / pending.id=draft_57b68aea…`）未被改动。

## 6. 收尾

- 探针存档 `P7` / `P7a`–`P7e` 全部删除；`127.0.0.1:8123` 上的 mock 进程已结束。
- 验收期间临时改过的独立 API 已还原：
  `apiUrl=https://odyfree.spinsnow.fun/v1`、
  `model=gemini-4-hydrogen-单u1M支持工具`、`apiKey` 51 位原值、`transport=relay`。
- 验收开始时发现酒馆服务进程（8000）已不在，已用 `node server.js` 重启，面板与聊天一切正常。
- 仍然只有单测覆盖的一条：「长回复超过 8 秒」的兜底唤醒（`idleGuardDelays` 8/20/45）——
  这台酒馆的主 API 还没有一条能稳定出长回复的通路。
