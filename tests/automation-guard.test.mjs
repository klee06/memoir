import { test } from "node:test";
import assert from "node:assert/strict";
import {
    decideCheckAction,
    isAwaitingReview,
    isJournalSettled,
    isJournalTerminal,
    isJournalUndoable,
    shouldResetLock,
} from "../src/services/automation-guard.js";

const base = {
    mode: "auto-approve",
    paused: false,
    reason: "",
    status: "idle",
    pending: null,
};

test("手动模式不参与清灰", () => {
    assert.equal(shouldResetLock({ ...base, mode: "manual" }), false);
});

test("用户点的暂停只认恢复按钮", () => {
    const config = { ...base, paused: true, reason: "user-paused", status: "paused" };
    assert.equal(shouldResetLock(config), false);
});

test("其它原因的暂停照旧可以被事件解开", () => {
    // 例如 another-tab / capability-unavailable：这些不是用户意图，
    // 条件恢复了就该继续跑，不能变成新的「该总结不动」。
    assert.equal(shouldResetLock({ ...base, paused: true, reason: "another-tab" }), true);
});

test("丢弃重来之后的暂停也认用户意图，不被下一条消息解开", () => {
    // 文案承诺「不再自动生成同一区间」；事件层替用户解封就等于把刚扔掉的那段又做一遍。
    const config = { ...base, paused: true, reason: "draft-discarded" };
    assert.equal(shouldResetLock(config), false);
});

test("草稿待审是正常中间态，不能被清灰", () => {
    const config = {
        ...base,
        mode: "draft",
        status: "awaiting-review",
        pending: { id: "draft-1", chatKey: "a" },
    };
    assert.equal(isAwaitingReview(config), true);
    assert.equal(shouldResetLock(config), false);
});

test("待审只看凭证：status 被谁写一次都还在待审", () => {
    const pending = { id: "draft-1", chatKey: "a" };
    // 2.15.21 的事故：status 被事件层抹回 idle，判据跟着失效，同一区间又生成一份。
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "idle", pending }), true);
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "generating", pending }), true);
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "", pending }), true);
    // 反方向：status 说待审但没凭证，不算——凭证是唯一权威，和面板显示同一口径。
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "awaiting-review" }), false);
    assert.equal(isAwaitingReview(null), false);
    assert.equal(isAwaitingReview(undefined), false);
});

test("自动模式下结果不可用的待审同样受保护", () => {
    // 全自动模式里模型返回了不可用内容时也会留 pending 等人工看一眼，
    // 那也是不能事件抹掉的凭证——以前 mode 一卡，这条就漏了。
    const config = {
        ...base,
        mode: "auto-approve",
        paused: true,
        reason: "result-needs-review",
        pending: { id: "draft-2", chatKey: "a" },
    };
    assert.equal(isAwaitingReview(config), true);
    assert.equal(shouldResetLock(config), false);
});

test("别的聊天留下的凭证不算这一份的待审", () => {
    // 不区分归属的话，切聊天 / 建分支留下的残留会把当前聊天永久按停：
    // 清灰被挡住、执行被 skip("pending")，用户手上还没有草稿可点。
    const pending = { id: "ghost", chatKey: "other-chat" };
    assert.equal(isAwaitingReview({ ...base, mode: "draft", pending }, "this-chat"), false);
    assert.equal(shouldResetLock({ ...base, pending }, "this-chat"), true);
    // 自己的凭证照旧算
    assert.equal(
        isAwaitingReview({ ...base, mode: "draft", pending: { id: "d", chatKey: "this-chat" } }, "this-chat"),
        true,
    );
    // 拿不到当前聊天标识时不做归属判断，宁可按待审保护
    assert.equal(isAwaitingReview({ ...base, mode: "draft", pending }), true);
});

test("普通自动模式照旧清灰", () => {
    assert.equal(shouldResetLock({ ...base }), true);
    assert.equal(shouldResetLock({ ...base, status: "completed" }), true);
    assert.equal(shouldResetLock(null), false);
});

test("journal 结算：saved / originals-restored 也算做完", () => {
    // 它们是「活儿干完了、收尾那次落盘没确认」的残留，不是待对账的中间态。
    for (const phase of ["completed", "undone", "invalidated", "saved", "originals-restored"]) {
        assert.equal(isJournalSettled(phase), true, `${phase} 算已结算`);
    }
    for (const phase of ["committing", "hiding", "restoring", "undoing", ""]) {
        assert.equal(isJournalSettled(phase), false, `${phase} 还没结算`);
    }
    assert.equal(isJournalSettled(undefined), false);
});

test("journal 终结比结算窄：saved / originals-restored 还要补写一次", () => {
    assert.equal(isJournalTerminal("completed"), true);
    assert.equal(isJournalTerminal("undone"), true);
    assert.equal(isJournalTerminal("invalidated"), true);
    assert.equal(isJournalTerminal("saved"), false);
    assert.equal(isJournalTerminal("originals-restored"), false);
});

test("撤销认的阶段与 undo() 入口一致", () => {
    assert.equal(isJournalUndoable("completed"), true);
    assert.equal(isJournalUndoable("saved"), true);
    assert.equal(isJournalUndoable("originals-restored"), true);
    assert.equal(isJournalUndoable("undone"), false);
    assert.equal(isJournalUndoable("invalidated"), false);
    assert.equal(isJournalUndoable("committing"), false);
    assert.equal(isJournalUndoable(undefined), false);
});

test("读到半自动要复读一次：一次读数不算结论", () => {
    // 切聊天 / 刚加载完的一瞬间，state() 会短暂返回出厂默认（mode=manual）。
    // 只凭一次读数就收工，日志会写成 manual-mode（真实模式可能是草稿或自动），
    // 这一次该跑的机会也一起丢掉。所以第一次只回 recheck，隔一拍再读。
    assert.equal(decideCheckAction({ ...base, mode: "manual" }), "recheck");
    assert.equal(
        decideCheckAction({ ...base, mode: "manual" }, { manualConfirmed: true }),
        "manual",
    );
    // 非半自动一次就够；复读标记不该影响它们
    assert.equal(decideCheckAction({ ...base }), "run");
    assert.equal(decideCheckAction({ ...base }, { manualConfirmed: true }), "run");
    assert.equal(decideCheckAction({ ...base, mode: "draft" }), "run");
    // 拿不到配置时别拦，交给执行侧报 no-chat
    assert.equal(decideCheckAction(null), "run");
    assert.equal(decideCheckAction(undefined), "run");
});
