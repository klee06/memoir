# memoir 2.15.6 改动记录

日期：2026-12-16
范围：隐藏/还原之后不再重写整份存档；撤销去掉一次多余收尾写
前置版本：2.15.5（`4baa9c8`）

---

## 一、目的

把「改一下可见性」的代价从「写两遍整份存档 + 读一遍」降到「写一遍（ST 自己）+ 读一遍」。

## 二、现象

一批自动总结在手机上要卡很久，中间磁盘一直在动。25.8MB / 242 楼的存档，一批下来落在盘上的量超过 150MB。

## 三、根因

`hideChatMessageRange`（`A:\ST\SillyTavern\public\scripts\chats.js:147-169`）最后一行是 `await saveChatConditional()`——ST 自己已经存过盘了。memoir 紧接着调 `host.save()`，而 `host.save()` 是 `saveChat()` + 回读验证，等于同一份文件写两遍、读一遍。

四处同样的形状：

| 位置 | 场景 |
| --- | --- |
| `finish()` `:366→:372` | 自动采纳后隐藏 |
| `finish()` `:386→:387` | 隐藏失败，回滚取消隐藏 |
| `recover()` `:639→:640` | 恢复时还原原状 |
| `undo()` `:706→:707` | 撤销时还原原状 |

另外两处：

- `syncDiskThenRead`（`:213`）用 `host.save(target, () => true)` 把内存写下去，`verify` 恒真却仍白读一次，而下一行 `:217` 自己又要读。
- `undo()`（`:705 / :716 / :720`）连着三次 `saveState`，每次都是「写 26MB + 读 26MB」，中间只隔几行。

## 四、改法

### 4.1 从 `save` 拆出 `confirm`

`automation-host-adapter.js`：

```js
async function confirm(target, verify) {
    let stored = await read(target);
    if (!verify(stored)) {
        const deadline = Date.now() + READBACK_TIMEOUT_MS;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, READBACK_INTERVAL_MS));
            try { stored = await read(target); } catch { continue; }
            if (verify(stored)) break;
        }
    }
    assertCurrent(target);
    if (!verify(stored)) throw automationError("save-unconfirmed");
    return stored;
}

async function save(target, verify, { confirmWrite = true } = {}) {
    assertCurrent(target);
    try { await getContext().saveChat(); } catch (error) { /* save-failed */ }
    if (!confirmWrite) return null;
    return confirm(target, verify);
}
```

回读轮询那一段原封不动搬进 `confirm`，只是不再附带一次写。`save` 的签名向后兼容。

### 4.2 四处改走 `confirmHidden`

```js
async function confirmHidden(target, verify) {
    try {
        return await host.confirm(target, verify);
    } catch (error) {
        if (error?.code !== "save-unconfirmed") throw error;
        return host.save(target, verify);
    }
}
```

`verify` 的判据一个字不改：还是检查 `is_system` 是否按预期变化。

**为什么保留补写。** 只读确认有两个真实窗口会失败：一是第一次读就超过 1.5 秒的轮询预算，循环不进；二是 ST 那次 `saveChatConditional` 实际没写进去（`saveChat` 吞错）。补写让这两个窗口都有第二次机会，因此**报错频率与改动前相同**，省掉的只是正常路径那一次写。

### 4.3 `syncDiskThenRead` 免回读

```js
await host.save(target, () => true, { confirmWrite: false });
```

下一行自己会 `read`。

### 4.4 撤销去掉一次收尾写

删除 `undo()` 里保存 `originals-restored` 的 `saveState`，由紧随其后的 `saveTerminalPhase("undone")` 一次写完。

安全性：`recover()` 的还原分支接受 `["hiding", "restoring", "undoing", "originals-restored"]`（`:630`），`undoing` 本来就在里面。崩在中间时，盘上是 `undoing` + 未回滚的 store，`recover` 沿同一条路把还原和回滚都补上，终态一致。

## 五、坑点

- **少一次写，也就少一次「碰巧救回来」。** 改动前，ST 保存失败时 memoir 的第二次 `saveChat` 有可能恰好把它写对；改动后没有这个后手，会读旧数据 → 抛 `save-unconfirmed` → 走 catch 还原。为了不把这种偶发情况变成「莫名暂停」，4.2 保留了补写：先确认，确认不出来才写。正常路径省写，异常路径与以前一致。
- **只读确认的预算按「进入函数」算。** `READBACK_TIMEOUT_MS = 1500`、间隔 120ms。一次真读在这份存档上要 3-8 秒，第一次读完期限已过，循环不进入。所以 `confirm` 实际上基本只读一次——这既是它便宜的原因，也是 4.2 必须保留补写的原因。
- **测试夹具必须补 `confirm`。** `automation-fixture.mjs` 的 host 是手写对象，不补会直接 TypeError。
- **`automation-undo.test.mjs:17` 的断言仍然成立**：`unhide` 之后还有 `saveTerminalPhase` 的写，`lastIndexOf("save")` 仍在 `unhide` 之后。但语义重点已经从「写」变成「确认」，后续若要提高清晰度可以补一条 `confirm` 位置断言。
- **`host.confirm` 是新方法**，任何第三方或旧版本构造的 host 对象若直接喂给 service 会缺方法。仓库内唯一的 host 工厂是 `createAutomationHost`，测试夹具同步补齐。

## 六、影响面

- `save()` 向后兼容（新增可选参数，默认行为不变）。
- 不碰 metadata 结构、不碰状态机、不碰 UI、不动 i18n。
- 每批自动总结少一次 26MB 写；一次撤销少两次写、两次读（约 104MB）。
- 写入次数下降，同时降低两次写相邻触发 ST 覆盖校验（弹窗要求输入 `OVERWRITE`）的概率。

## 七、验证

| 项 | 结果 |
| --- | --- |
| 全量测试 | 37 文件 267 例全绿（2.15.5 为 263 例，本次 +4） |
| 新增用例 | adapter 3 例（confirm 不写盘 / confirm 失败闭合 / save 免回读）、integration 1 例（隐藏后紧跟 confirm，finish 只剩两次写） |
| 语法 | 改动 2 个源文件 `node --check` 通过 |
| 相关文件 | adapter 14、integration 25、undo 3、hide 3、commit 4 全绿 |
| i18n / 布局 | 本版未改动，沿用 2.15.5 的校验结果 |

## 八、未做

- **⑧「元数据不全量写」取消。** `saveMetadata()` 在 ST 里就是 `saveChatConditional()`，没有增量接口。21 处调用里 15 处已走 `saveMetadataDebounced`（ST 的 400ms 防抖会合并同一串操作），1 处楼层基准迁移必须立即写（注释写明「晚一步就会读到旧 pending 报 stale-tab」），其余都在编辑总结、融合、恢复等低频操作上。没有可改的空间。
- **`saveState` 仍是「写 + 读」全量。** 它是流程状态的强一致写入，且 ST 没有轻量接口，改不动。根治在 2.15.7 的 ⑨（内存权威，不再每次读整份盘）。
- **`finish()` 的 `:361` 与 `:400` 两次 `saveState` 保留。** 前者在隐藏前记意图（崩溃可分辨「隐藏到一半」），后者是终态，都不能省。