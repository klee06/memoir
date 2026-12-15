# memoir 2.15.7 改动记录

日期：2026-12-16
范围：动手前不再每次都读整份存档，改用内存；只在三种信号下读盘
前置版本：2.15.6（`a9f783b`）

---

## 一、目的

解决「点一下按钮要等 3-8 秒、每批总结前都要先读 26MB」的问题。读的不是算力，是把整份聊天文件从磁盘搬进来核对。

## 二、现象

- 点暂停、点恢复、保存设置，都要先卡几秒
- 每批自动总结开始前有明显的等待
- 草稿提醒、融合提醒出现得慢

## 三、根因

`inSyncWithDisk`（`automation-service.js:192`）的前提是「盘才是真相」，所以每次动手前都要 `host.read()` 一次全量。

但这个前提在单页面场景下是多余的：`ensureChatStore()`（`core/context.js:23`）返回的就是 `chatMetadata.extensions.chat_compactor` 这个内存对象，`getStore()` 注入的正是它（`app.js:71/81`）。也就是说，全部真相一直在内存里，只是不信自己。

## 四、改法

### 4.1 adapter 新增 `readFresh`

```js
let pageSuspect = true;   // 页面级：内存可能与磁盘脱节
let pageHidden = false;
let pageSignalsBound = false;

function bindPageSignals() {
    // visibilitychange：隐藏→置 pageHidden；重新可见→pageSuspect = true
    // storage：同源其它页面写过 localStorage → pageSuspect = true
}

// 实例内
let confirmedKey = "";

async function readFresh(target) {
    bindPageSignals();
    const context = getContext();
    const store = context?.chatMetadata?.extensions?.[EXTENSION_ID];
    if (store && target?.key === confirmedKey && !pageSuspect) {
        return { store, messages: context.chat || [], fromMemory: true };
    }
    return read(target);
}
```

`read()` 成功返回前记下 `pageSuspect = false; confirmedKey = target.key;`——这是「盘上等于内存」的唯一凭据。`confirm` 内部也会调 `read`，所以保存验证成功后同样会刷新凭据。

### 4.2 判定规则

| 情况 | 结果 |
| --- | --- |
| 页面刚打开 / 刷新 | 读盘（`pageSuspect` 初始为真） |
| 从后台回到前台 | 读盘 |
| 同源其它页面写了 localStorage | 读盘 |
| 换了聊天 / 分支 | 读盘（`confirmedKey` 不匹配） |
| 上述都不满足 | 用内存 |

### 4.3 替换范围

| 位置 | 改成 |
| --- | --- |
| `automation-service.js` `run()` 对账 | `readFresh` |
| `automation-service.js` `commit()` 采纳前 | `readFresh` |
| `automation-service.js` `manual()` 前置核对 | `readFresh` |
| `reminder-ui.js` 草稿提醒校验 | `readFresh` |
| `reminder-ui.js` 融合提醒校验 | `readFresh` |
| `syncDiskThenRead` 的重读、`recover`、`undo`、失败收尾 | **保持 `read`** |

## 五、会不会影响其他正常功能

这是本次最需要交代的部分，逐条列。

| 功能 | 影响 | 依据 |
| --- | --- | --- |
| 连续自动总结 | 变快，行为不变 | 对账条件在内存模式下恒真，仍走生成→采纳→隐藏 |
| 手动暂停 / 恢复 | 变快 | `manual` 不再先读整份 |
| 保存设置 | 变快 | `settingsOnly` 本来就只比配置 |
| 撤销 | 不变 | `undo` 仍 `read` |
| 崩溃恢复 | 不变 | `recover` 仍 `read` |
| 切换聊天 / 分支 / 导入 / 删除 | 不受影响 | `confirmedKey` 不同，强制读盘 |
| 手动编辑消息 / swipe | 不受影响 | 改动落在 `context.chat`，指纹用的就是它 |
| 隐藏楼层 | 不受影响 | `hideChatMessageRange` 同步改内存 |
| 千千结等插件写 metadata | 不受影响 | `contentKey` 只比 memoir 自己的字段 |
| 楼层基准迁移 | 不受影响 | 走 `persistChatMetadata`，不经 `readFresh` |
| 融合 | 不受影响 | 走 `saveState` |
| 两个标签页 | 自动兜住 | 切走即 `pageSuspect`，回来重读 |
| 手机切 App 再回来 | 自动兜住 | 同上 |

**唯一发现不了的情况**：页面一直开着、一直不切走、同时有外部程序直接改了这个聊天文件。这种改动在下次保存时会被 ST 的完整性校验拦下（要求输入 `OVERWRITE`），不归 memoir 管。

## 六、坑点

- **`readFresh` 返回引用，不是快照。** `store` 是 `chatMetadata` 里的对象，`messages` 是 `context.chat`。所有调用点只做比较，但 `commit` 里会重新赋值 `remote`，要确认没有就地写入。已逐处检查。
- **`store` 不存在时必须退回读盘。** 否则 `sameSummary({}, realStore)` 判成不一致，会误入「盘上落后」分支。
- **`sourceSignature(remote.messages)` 与 `sourceSignature(context.chat)` 是同一个引用，恒真。** 这是设计的一部分：以内存为准。
- **测试环境没有 `document` / `window`**，信号绑定必须判空；`pageSuspect` 是模块级变量，多实例共享，现实中只有一个实例。
- **`readFresh` 不能替代 `confirm`。** `confirm` 是写完后的验证，必须真读；`readFresh` 是动手前的核对，信任内存即可。
- **测试桩要一起迁。** 六处模拟「盘上内容不同」的桩原本打在 `read` 上，服务改调 `readFresh` 后会失效——不迁就会出现「测试通过但什么都没测到」。

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 272 例全绿（2.15.6 为 267 例，本次 +5） |
| 新增用例 | adapter 4 例（首次读盘→信任内存 / 离开后重读 / 换聊天重读 / store 缺失回退）、integration 1 例（对账走 `readFresh`） |
| 桩迁移 | `automation-fixture`、`automation-service`、`automation-lock-recovery`、`batch10-lock`、`reminder-ui` 补 `readFresh`；`automation-integration` 六处桩从 `read` 挪到 `readFresh` |
| 语法 | 三个改动文件 `node --check` 通过 |
| 行为回归 | 集成测试 26 例全绿，包含 stale-tab 冲突、保存挂起重试、读超时不二次读 |

## 八、未做

- **没有开关。** 判定全自动，用户不用考虑什么时候开什么时候关。
- **没有时间兜底。** 状态真要漂移，`confirm` 在写的时候就报出来了；定期补读只会造成无谓卡顿。
- **`reminder-ui` 的两处只是换了取数入口**，`verifiedDraft` / `verifiedSummary` 的缓存逻辑没动。
- **`read()` 仍然是「盘上落后时」的唯一手段**，`syncDiskThenRead` 与 `recover` 依赖它，不能删。