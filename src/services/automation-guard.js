/**
 * 「自动总结的封锁状态该不该被清掉」这一条判断，只写一份。
 *
 * 这条规则原来散在三处：事件层清灰块、开机 1 秒解封块、执行侧 execute()。
 * 三处只要有一处漏了某个条件，就会出现「用户刚做的动作被下一条消息抹掉」：
 *
 *   - 漏了 user-paused   → 点暂停后发一句话，自动总结自己恢复并继续写盘；
 *   - 漏了待审 pending   → 草稿模式生成完等你确认，一个楼层变化就把
 *                          status 抹回 idle、pending 清空，下一批重新生成，
 *                          把还没看的那份草稿覆盖掉。
 *
 * 所以判断收敛到这里，三处都调它，别再各写一份。
 */

/**
 * 这份凭证是不是别的聊天留下的（切聊天 / 建分支的残留）。
 *
 * @param {object} pending 待审凭证
 * @param {string} [chatKey] 当前聊天标识
 */
export function isPendingForeign(pending, chatKey = "") {
    if (!pending?.chatKey) return false;
    return Boolean(chatKey) && pending.chatKey !== chatKey;
}

/**
 * 有没有一份生成结果正等人处理。
 *
 * 判据只有 pending 一项，**不看 status**。2.15.21 的事故根因就是拿
 * `status === "awaiting-review"` 当判据：status 是给人看的展示字段，
 * generating / committing / waiting / idle 谁都能写一次，写一次凭证就失效，
 * 于是「凭证还在、但判定说不用留」→ 同一区间又生成一份，把草稿盖掉。
 *
 * 也不看 mode。自动模式下模型返回不可用内容时同样会留下 pending 等人工看一眼
 * （reason=result-needs-review），那也是一份不能被事件抹掉的凭证。
 * 面板显示「待人工审核」用的就是 `config.pending`，这里和它保持同一口径：
 * 有凭证 = 待审，凭证是唯一权威。
 *
 * 唯一例外：凭证上写的是**别的聊天**。那是切聊天 / 建分支留下的残留，
 * 不属于这一份存档的待审；把它当待审会把当前聊天永久按停，谁也解不开。
 *
 * @param {object} config 自动化配置
 * @param {string} [chatKey] 当前聊天标识；不传就不做归属判断（调用方拿不到时）
 */
export function isAwaitingReview(config, chatKey = "") {
    const pending = config?.pending;
    if (!pending) return false;
    if (isPendingForeign(pending, chatKey)) return false;
    return true;
}

/**
 * 事件层 / 开机自检能不能把 paused / reason / status / pending 抹回空闲。
 *
 * @param {object} config 自动化配置
 * @param {string} [chatKey] 当前聊天标识，用来判定 pending 是不是这一份的
 * @returns {boolean} true = 可以清灰；false = 这段状态是用户意图或待审中间态，必须留着
 */
export function shouldResetLock(config, chatKey = "") {
    if (!config) return false;
    // 手动模式下一切都是用户自己点的，不该被事件顺手改
    if (config.mode === "manual") return false;
    // 用户点的暂停只认「恢复」按钮
    if (config.reason === "user-paused") return false;
    // 「丢弃重来」的暂停同理：文案承诺的是「不再自动生成同一区间」，
    // 事件层替用户解封就等于把刚扔掉的那一段又总结一遍。
    // 要重来请点「恢复」。
    if (config.reason === "draft-discarded") return false;
    // 待审：凭证要留到用户确认或丢弃
    if (isAwaitingReview(config, chatKey)) return false;
    return true;
}

/**
 * 一次楼层检查该怎么收尾。
 *
 * manual 为什么不能一次读数就认：切聊天、刚加载完的那一瞬间，聊天的元数据
 * 可能还没落位，`state()` 会短暂返回出厂默认（mode=manual）。那时如果直接
 * 按半自动收工，会出现两件事——日志写成 manual-mode（真实模式可能是草稿或自动，
 * 排查时被带偏），而这一次本该开跑的机会也白白丢掉。
 *
 * 所以第一次读到 manual 只算「存疑」，隔一拍复读一次，两次都 manual 才认。
 * 半自动本来就不该自动跑，多等这半秒不改变任何行为；而瞬时误读的那一次，
 * 复读会拿到真实配置，该跑就跑，等于顺手把丢掉的这一拍捡回来。
 *
 * @param {object} config 自动化配置
 * @param {{manualConfirmed?: boolean}} [options] 是否已经复读过一次
 * @returns {"run" | "recheck" | "manual"}
 */
export function decideCheckAction(config, { manualConfirmed = false } = {}) {
    if (config?.mode !== "manual") return "run";
    return manualConfirmed ? "manual" : "recheck";
}

/**
 * 这一批任务是不是已经做完（或已作废），没有「待对账的中间动作」了。
 *
 * 真值 = 可以开始新一批、记录可以被清掉、别的标签页也不算在跑。
 *
 * saved / originals-restored 是「活儿干完了，只是收尾那次落盘没写进盘」的残留：
 * undo() 明确接受这两种阶段并会先补写一次再撤，所以它们不能被当成脏事务抹掉——
 * 一摞掉，撤销入口就凭空消失了。
 *
 * 以前这里是 `["completed","undone","invalidated"]` 一份字面量散在 7 处，
 * undo() 另外认一份，两边不一致就出了上面那个问题。
 */
const JOURNAL_SETTLED = new Set([
    "completed",
    "undone",
    "invalidated",
    "saved",
    "originals-restored",
]);

export function isJournalSettled(phase) {
    return JOURNAL_SETTLED.has(phase);
}

/**
 * 日志真正终结了：recover() 对它无事可做。
 * 比 isJournalSettled 窄——saved / originals-restored 还要补写一次收尾。
 */
const JOURNAL_TERMINAL = new Set(["completed", "undone", "invalidated"]);

export function isJournalTerminal(phase) {
    return JOURNAL_TERMINAL.has(phase);
}

/**
 * 撤销按钮能动的阶段：与 undo() 的入口条件同一份。
 * 别的入口（按钮点亮、服务入口）都读这里，别再各写一份。
 */
const JOURNAL_UNDOABLE = new Set(["completed", "saved", "originals-restored"]);

export function isJournalUndoable(phase) {
    return JOURNAL_UNDOABLE.has(phase);
}
