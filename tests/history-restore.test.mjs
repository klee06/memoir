import { test } from "node:test";
import assert from "node:assert/strict";
import {
    ensureHistory,
    historyState,
    markChanged,
    resetHistory,
} from "../src/services/state-snapshot-service.js";

// 让 chatKey 非空，持久化才有地方落
globalThis.__memoirContext = {
    chatMetadata: { extensions: {} },
    chat: [],
    characters: [{ avatar: "a.png", name: "A" }],
    characterId: 0,
    chatId: "c1",
    groupId: null,
};

const KEY = JSON.stringify(["character", "a.png", "c1"]);
const PREFIX = "memoir:history:";
const mem = new Map();

globalThis.sessionStorage = {
    getItem: (key) => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => mem.set(key, String(value)),
    removeItem: (key) => mem.delete(key),
};

const range = (startMes, endMes) => ({ startMes, endMes });

function setStore(summary, ranges) {
    globalThis.__memoirContext.chatMetadata = {
        extensions: {
            chat_compactor: {
                version: 1,
                approvedRanges: ranges,
                approvedBaselineRanges: [],
                cumulativeSummary: summary,
                approvedBaselineSummary: "",
            },
        },
    };
}

/** 清内存栈但保留持久化内容，模拟刷新页面 */
function simulateReload() {
    const raw = mem.get(PREFIX + KEY);
    resetHistory(KEY);
    if (raw != null) mem.set(PREFIX + KEY, raw);
}

function setup(summary, ranges) {
    resetHistory(KEY);
    mem.clear();
    setStore(summary, ranges);
}

test("刷新后自动采纳又推了一步：历史接得上，撤销能点", () => {
    setup("", []);
    ensureHistory();
    setStore("A", [range(0, 14)]);
    markChanged("采纳A");
    setStore("A\nB", [range(0, 14), range(15, 29)]);
    markChanged("采纳B");
    assert.equal(historyState().canUndo, true, "先确认基线本来能撤");

    simulateReload();
    // 刷新期间自动采纳跑了下一批，这一笔没进历史
    setStore("A\nB\nC", [range(0, 14), range(15, 29), range(30, 44)]);

    const stack = ensureHistory();
    assert.equal(stack.entries.length, 4, "旧历史要留着，当前内容再压一格");
    assert.equal(stack.index, 3);
    const state = historyState();
    assert.equal(state.canUndo, true, "撤销必须能点");
    assert.equal(state.canRedo, false, "指针在末尾，重做应当不可用");
});

test("撤回之后刷新：指针跟回那一格，重做仍然可用", () => {
    setup("", []);
    ensureHistory();
    setStore("A", [range(0, 14)]);
    markChanged("采纳A");
    setStore("A\nB", [range(0, 14), range(15, 29)]);
    markChanged("采纳B");

    // 用户撤回一步，当前内容回到「只有 A」
    setStore("A", [range(0, 14)]);
    simulateReload();

    const stack = ensureHistory();
    assert.equal(stack.index, 1, "当前内容等于历史里某一格时，指针要落回那一格");
    const state = historyState();
    assert.equal(state.canRedo, true, "重做要能点回去");
});

test("换了分支（内容对不上）：照旧清空，不串线", () => {
    setup("", []);
    ensureHistory();
    setStore("A", [range(0, 14)]);
    markChanged("采纳A");

    simulateReload();
    setStore("完全不同的另一段", [range(30, 44)]);

    const stack = ensureHistory();
    assert.equal(stack.entries.length, 1, "认不出是同一时间线就重来");
    const state = historyState();
    assert.equal(state.canUndo, false);
    assert.equal(state.canRedo, false);
});

test("融合把多段压成一段：不是前缀，照旧清空", () => {
    setup("", []);
    ensureHistory();
    setStore("A\nB", [range(0, 14), range(15, 29)]);
    markChanged("采纳B");

    simulateReload();
    setStore("压成一段的融合结果", [range(0, 29)]);

    const stack = ensureHistory();
    assert.equal(stack.entries.length, 1, "融合是换基准，不能当成线性推进");
    assert.equal(historyState().canUndo, false);
});

test("按钮灰着的时候要能说出原因：没得撤、重做到头", () => {
    setup("", []);
    ensureHistory();
    // 只有一格：没得撤，而且不是"历史丢了"
    const state = historyState();
    assert.equal(state.canUndo, false);
    assert.equal(state.undoReason, "empty");
    assert.equal(state.canRedo, false);
    assert.equal(state.redoReason, "end");
    assert.ok(!state.undoReason.includes("floor"), "一格时不该报成撤到底");

    setStore("A", [range(0, 14)]);
    markChanged("采纳A");
    setStore("A\nB", [range(0, 14), range(15, 29)]);
    markChanged("采纳B");
    assert.equal(historyState().canUndo, true, "推了两步就应该能撤");
    assert.equal(historyState().undoReason, "");
});