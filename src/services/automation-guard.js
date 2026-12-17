/**
 * 「自动总结的封锁状态该不该被清掉」这一条判断，只写一份。
 *
 * 这条规则原来散在三处：事件层清灰块、开机 1 秒解封块、执行侧 execute()。
 * 三处只要有一处漏了某个条件，就会出现「用户刚做的动作被下一条消息抹掉」：
 *
 *   - 漏了 user-paused   → 点暂停后发一句话，自动总结自己恢复并继续写盘；
 *   - 漏了 awaiting-review → 草稿模式生成完等你确认，一个楼层变化就把
 *                            status 抹回 idle、pending 清空，下一批重新生成，
 *                            把还没看的那份草稿覆盖掉。
 *
 * 所以判断收敛到这里，三处都调它，别再各写一份。
 */

/**
 * 草稿模式下「已生成、等人确认」的中间态。
 *
 * 它不是封锁，是流程中的正常一站：此时不能解封、不能清 pending，
 * 否则用户还没点确认，那份草稿就失去了归属凭证。
 */
export function isAwaitingReview(config) {
    return Boolean(
        config &&
            config.mode === "draft" &&
            config.status === "awaiting-review" &&
            config.pending,
    );
}

/**
 * 事件层 / 开机自检能不能把 paused / reason / status / pending 抹回空闲。
 *
 * @param {object} config 自动化配置
 * @returns {boolean} true = 可以清灰；false = 这段状态是用户意图或待审中间态，必须留着
 */
export function shouldResetLock(config) {
    if (!config) return false;
    // 手动模式下一切都是用户自己点的，不该被事件顺手改
    if (config.mode === "manual") return false;
    // 用户点的暂停只认「恢复」按钮
    if (config.reason === "user-paused") return false;
    // 草稿待审：凭证要留到用户确认或丢弃
    if (isAwaitingReview(config)) return false;
    return true;
}
