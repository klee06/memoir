import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isAwaitingReview,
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

test("待审判断三个条件缺一不可", () => {
    const pending = { id: "draft-1", chatKey: "a" };
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "awaiting-review" }), false);
    assert.equal(isAwaitingReview({ ...base, mode: "draft", status: "idle", pending }), false);
    assert.equal(
        isAwaitingReview({ ...base, mode: "auto-approve", status: "awaiting-review", pending }),
        false,
    );
    assert.equal(isAwaitingReview(null), false);
});

test("普通自动模式照旧清灰", () => {
    assert.equal(shouldResetLock({ ...base }), true);
    assert.equal(shouldResetLock({ ...base, status: "completed" }), true);
    assert.equal(shouldResetLock(null), false);
});
