import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureChatStore } from "../src/core/context.js";
import {
    commitStructuralChange,
    ensureHistory,
    historyState,
    markFusionSnapshot,
    redo,
    resetHistory,
    sealFusionSnapshot,
    undo,
} from "../src/services/state-snapshot-service.js";
import { buildSummaryText } from "../src/services/summary-blocks.js";

function setDoc(ranges, bodies) {
    const store = ensureChatStore();
    store.cumulativeSummary = buildSummaryText(
        ranges.map((range, index) => ({
            startFloor: range.startMes,
            endFloor: range.endMes,
            body: bodies[index] ?? `正文${index}`,
        })),
    );
    store.approvedRanges = ranges.map((range) => ({ ...range }));
}

function segments() {
    return (ensureChatStore().cumulativeSummary.match(/【第/g) || []).length;
}

async function fuse() {
    const store = ensureChatStore();
    const ranges = store.approvedRanges.slice();
    const merged = ranges.slice(0, 2).reduce((acc, range) => ({
        startMes: Math.min(acc.startMes, range.startMes),
        endMes: Math.max(acc.endMes, range.endMes),
    }), ranges[0]);
    const nextRanges = [merged, ...ranges.slice(2)].map((range, index) => ({
        id: `f${index}`,
        startMes: range.startMes,
        endMes: range.endMes,
    }));
    await commitStructuralChange("融合", async () => {
        markFusionSnapshot();
        setDoc(nextRanges, nextRanges.map((_, index) => `融合后${index}`));
        sealFusionSnapshot();
    });
}

test("fusion can be undone and redone in one round trip", async () => {
    resetHistory();
    setDoc(
        [
            { id: "a", startMes: 0, endMes: 5 },
            { id: "b", startMes: 6, endMes: 10 },
            { id: "c", startMes: 11, endMes: 15 },
        ],
        ["一", "二", "三"],
    );
    ensureHistory();
    await fuse();
    assert.equal(segments(), 2);
    assert.equal(historyState().canUndo, true);
    assert.equal(historyState().canRedo, false);

    const back = undo();
    assert.equal(back.ok, true);
    assert.equal(segments(), 3);
    assert.equal(back.canRedo, true);

    const forward = redo();
    assert.equal(forward.ok, true);
    assert.equal(segments(), 2);
});

test("a write after fusion still leaves redo reachable", async () => {
    resetHistory();
    setDoc(
        [
            { id: "a", startMes: 0, endMes: 5 },
            { id: "b", startMes: 6, endMes: 10 },
            { id: "c", startMes: 11, endMes: 15 },
        ],
        ["一", "二", "三"],
    );
    ensureHistory();
    await fuse();

    // 融合之后又发生一次普通写入（保存、删段、外改都算）
    await commitStructuralChange("编辑", async () => {
        const store = ensureChatStore();
        store.cumulativeSummary = store.cumulativeSummary.replace("融合后0", "改过");
    });

    const first = undo();
    assert.equal(first.ok, true);
    assert.equal(first.canRedo, true);
    const second = undo();
    assert.equal(second.ok, true);
    assert.equal(segments(), 3);
    // 撤到融合前后，"恢复"必须还能一路走回去
    assert.equal(second.canRedo, true);
    assert.equal(redo().ok, true);
    assert.equal(redo().ok, true);
    assert.equal(segments(), 2);
});

test("repeated fusion keeps every hop reversible", async () => {
    resetHistory();
    setDoc(
        [
            { id: "a", startMes: 0, endMes: 5 },
            { id: "b", startMes: 6, endMes: 10 },
            { id: "c", startMes: 11, endMes: 15 },
            { id: "d", startMes: 16, endMes: 20 },
        ],
        ["一", "二", "三", "四"],
    );
    ensureHistory();
    await fuse();
    await fuse();
    await fuse();
    assert.equal(segments(), 1);

    for (const expected of [2, 3, 4]) {
        const step = undo();
        assert.equal(step.ok, true);
        assert.equal(segments(), expected);
        assert.equal(step.canRedo, true);
    }
    for (const expected of [3, 2, 1]) {
        const step = redo();
        assert.equal(step.ok, true);
        assert.equal(segments(), expected);
    }
});