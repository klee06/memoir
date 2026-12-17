# Memoir 2.15.26 改动记录

版本：2.15.26（2026-12-18）
基线：2.15.25（`e3ef2f1`）
提交：`fe03848` fix(automation): undo 一并作废采纳后自动生成的那份草稿

---

## 1. 这一版解决什么

2.15.25 定版后做真机端到端验收（生成 → 待审 → 采用 → 撤销 → 丢弃重来），
在「采纳之后紧接着撤销」这条路上抓到一处对不上：

- 采纳 0–1 之后，自动化按下一批（2–3）立刻生成了一份新的待审草稿；
- 此时点「撤销最近自动采用」，总结回退到采纳前，缺口重新变成 0–1；
- 但那份 2–3 的草稿还挂着，面板于是写「下一批 2–3 等你确认这份草稿」；
- 更关键的是：这份草稿是拿「刚被撤掉的那批总结」当上下文写出来的，撤销之后它的前提已经不存在。

## 2. 改法

`src/services/automation-service.js` 的 `undo()`，在还原总结快照的同一步：

```js
journal.phase = "originals-restored";
Object.assign(getStore(), structuredClone(journal.before));
// 撤销之后，紧接着自动生成的那份草稿是拿"已被撤掉的那批总结"当上下文写出来的……
config.pending = null;
config.reason = "";
```

只加一行副作用：`pending` 随撤销一起清掉，下一批重新对齐到真实缺口。
没有动调度、没有动 `pending` 在其它路径（采纳、丢弃、异聊清理）上的语义。

## 3. 为什么不做成"保留草稿、只改文案"

保留就要在面板上同时表达「真正的下一批是 0–1」和「手上还攥着一份 2–3 的旧草稿」，
文案与 i18n 都要加分支；而那份草稿的正文本身建立在已不存在的总结之上，
留着多半也只能丢。清掉是唯一不需要解释的状态。

## 4. 测试

- 新增 1 例 `tests/automation-undo.test.mjs`：
  「undo drops the draft that was generated after the adoption」——
  采纳并收尾后挂上一份 2–3 的 `pending`，`undo()` 之后 `pending === null`、
  `cumulativeSummary === ""`、`journal.phase === "undone"`。
- 全量 45 文件 360 例通过（2.15.25 为 359 例）。
- i18n：引用 447 键，zh/en 缺失 0、单边 0。
- 布局：workspacePage 30/30、summaryPage 3/3、settingsPage 99/99，三项结构断言 OK。

## 5. 真机验收（酒馆 1.19.1，本机 A:\ST）

### 5.1 透明端点下的全流程

外部中转站 `odyfree.spinsnow.fun` 的 `/models` 正常，但 `/chat/completions` 全线挂起
（非流式 >150s、流式 45s 无响应，多个模型均如此），因此本轮用本地 OpenAI 兼容 mock
（`127.0.0.1:8123`，经酒馆 `/api/backends/chat-completions/generate` 转发，走的就是插件
自己的 relay 通路）跑通了整条链：

| 步骤 | 结果 |
| --- | --- |
| 生成 0–1 | `04:21:00 · 自动总结 · 1.5s · 入 3.2k / 出 260 · 成功`，状态转「待人工审核」 |
| 草稿预览 | ID / 楼层 #0-1 / 请求模式 independent-api / 实际模式 independent-api / 模型名 / 正文五段完整 |
| 确认采用 | `approvedRanges` 变 0–1，`cumulativeSummary` 写入「【第1次总结】(楼 0-1)」 |
| 撤销 | `approvedRanges` 清空、`cumulativeSummary` 清空、`journal.phase=undone`、按钮转灰 |
| 丢弃重来 | 状态转「已暂停」，面板「下一批 0–1 可以开始」，不再挂「有一份待确认的草稿」 |
| 恢复 | 重新生成 0–1，采纳后自动接 2–3，链路正常 |

### 5.2 本版修复点的真机复现

- 修前（2.15.25）：采纳 0–1 → 自动生成 2–3 → 撤销，面板停在「下一批 2–3 等你确认这份草稿」，
  而 `approvedRanges` 已空（缺口是 0–1）。
- 修后（2.15.26）：同一路径撤销后，面板显示「已暂停 · 下一批 0–1 可以开始」，
  存档里 `pending` 为 null，撤销按钮转灰。

### 5.3 真实模型那一轮

外部中转站当前不可用，改用用户已有的另一条独立 API 配置（`nonbiri.sweet-home.io`，
模型 `[公益]神秘渠道42/glm-5.3-flash-free`）跑了一次真实生成：

- `04:28:28 · 自动总结 · 8.9s · 入 3.2k / 出 102 · 成功`；
- 返回正文被正确解析成【主线剧情】/【支线剧情】/【状态变更】/【未解决事项】四段结构，
  因为 2–3 楼本身就是占位「1」，模型如实写成「无」，属于正确行为；
- 说明「请求 → 解析 → 待审」这一段对真实模型的输出同样成立。

### 5.4 仍然没验到的一条

「长回复超过 8 秒」的兜底唤醒（`idleGuardDelays` 8/20/45）依旧只有
`automation-idle-event` 13 例单测覆盖：这台酒馆的主 API 还没有一条能稳定出长回复的通路。

## 6. 收尾核对

- 测试副本 `Probe5` / `Probe6` 已删除，真实存档
  `星途璀璨 - 2026-12-17@22h46m11s311ms.jsonl` 未被污染：
  `mode=draft / paused=false / pending.id=draft_57b68aea… / createdAt=1797534800243`，
  `approvedRanges` 空、`cumulativeSummary` 空。
- 验收期间临时改过的插件设置已全部还原：
  `summaryGenerationMode=independent-api`、`currentApiProfileId=profile_1796838085888`（卡嘉莉）、
  `independentApiConfig = odyfree + gemini-4-hydrogen-单u1M支持工具 + 51 位 key`、
  「悠哉」配置的模型回到 `[公益]deepseek/deepseek-flash`。
- 本地 mock 进程已结束，8123 端口已释放。
