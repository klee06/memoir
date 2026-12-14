import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureChatStore } from "../src/core/context.js";
import {
    commitStructuralChange,
    ensureHistory,
    historyState,
    historySteps,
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

/** 把前两段融合成一段；tag 用来制造"融合结果不一样"的第二次融合 */
async function fuse(tag = "融合后") {
    const store = ensureChatStore();
    const ranges = store.approvedRanges.slice();
    const merged = ranges.slice(0, 2).reduce(
        (acc, range) => ({
            startMes: Math.min(acc.startMes, range.startMes),
            endMes: Math.max(acc.endMes, range.endMes),
        }),
        ranges[0],
    );
    const next = [merged, ...ranges.slice(2)].map((range, index) => ({
        id: `f${index}`,
        startMes: range.startMes,
        endMes: range.endMes,
    }));
    await commitStructuralChange(
        "融合",
        async () => {
            markFusionSnapshot();
            setDoc(
                next,
                next.map((_, index) => `${tag}${index}`),
            );
            sealFusionSnapshot();
        },
        { truncate: true },
    );
}

function threeSegments() {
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
}

test("re-fusing on the same step replaces the branch instead of stacking a duplicate", async () => {
    threeSegments();
    await fuse();
    assert.equal(segments(), 2);
    assert.equal(historySteps().steps.length, 2);

    // 退回三段，再融合一次（结果内容相同）
    assert.equal(undo().ok, true);
    assert.equal(segments(), 3);
    await fuse();

    // 关键：栈还是两格，没有多出一条内容相同的 0-5
    assert.equal(historySteps().steps.length, 2);
    assert.equal(historyState().canRedo, false);

    const back = undo();
    assert.equal(back.ok, true);
    assert.equal(segments(), 3);
    // 再撤就是起点，不存在第三条岔路
    assert.equal(undo().ok, false);
});

test("the abandoned branch is not reachable after re-fusing", async () => {
    threeSegments();
    await fuse("旧");
    assert.equal(undo().ok, true);

    // 第二次融合结果与第一次不同 —— 旧的那条线必须彻底断掉
    await fuse("新");
    assert.equal(historySteps().steps.length, 2);

    const back = undo();
    assert.equal(back.ok, true);
    assert.equal(segments(), 3);
    // 撤到底，不能从旧分支里把"旧融合"捞回来
    const again = undo();
    assert.equal(again.ok, false);
    assert.equal(again.reason, "start");
});

test("a failed fusion leaves the history untouched", async () => {
    threeSegments();
    await fuse();
    assert.equal(undo().ok, true);
    const before = historySteps().steps.length;

    await assert.rejects(
        commitStructuralChange(
            "融合",
            async () => {
                markFusionSnapshot();
                throw new Error("boom");
            },
            { truncate: true },
        ),
        /boom/,
    );

    // 失败不产生新时间线：格子数和位置都不该动
    assert.equal(historySteps().steps.length, before);
    assert.equal(historyState().canRedo, true);
    assert.equal(redo().ok, true);
    assert.equal(segments(), 2);
});