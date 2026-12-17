import { test } from "node:test";
import assert from "node:assert/strict";
import {
    CONSOLE_MAX,
    MINE_MAX,
    clearConsoleLog,
    consoleStats,
    getConsoleLog,
    pushConsoleEntry,
} from "../src/services/console-log-service.js";

function reset() {
    clearConsoleLog();
    const state = globalThis.__memoirConsoleLog;
    if (state) {
        state.buf = [];
        state.start = 0;
        state.mine = [];
        state.mineStart = 0;
        state.restored = true;
    }
}

test("别的扩展刷满主缓冲后，本插件的打点一条不少", () => {
    reset();
    for (let i = 0; i < 60; i++) {
        pushConsoleEntry({ level: "log", text: `【Memoir】check #${i}` });
    }
    // 主缓冲只有 200 格，按真机上 QR助手 的刷法（每秒两行）这 200 格只够一百秒
    for (let i = 0; i < CONSOLE_MAX * 3; i++) {
        pushConsoleEntry({ level: "log", text: `别人的 DOM 更新 #${i}` });
    }
    const focused = getConsoleLog();
    const mine = focused.filter((item) => item.text.startsWith("【Memoir】"));
    assert.equal(mine.length, 60, "自家 60 条必须还在，不能被挤掉");
    assert.equal(mine[0].text, "【Memoir】check #0", "顺序仍是旧到新");
    assert.equal(consoleStats().mine, 60);
    // all 是原始时间线：主缓冲里被挤掉的就是没了，不能假装还在
    assert.equal(
        getConsoleLog({ all: true }).some(
            (item) => item.text === "【Memoir】check #0",
        ),
        false,
        "全部视图不掺私货，避免两份时间线打架",
    );
});

test("自家环形也有上限，不会无限涨", () => {
    reset();
    for (let i = 0; i < MINE_MAX + 30; i++) {
        pushConsoleEntry({ level: "log", text: `【Memoir】L${i}` });
    }
    // 再把主缓冲冲一遍，让"还能从主缓冲看到"这条退路也断掉，只留自家环形
    for (let i = 0; i < CONSOLE_MAX * 2; i++) {
        pushConsoleEntry({ level: "log", text: `别人的噪声 #${i}` });
    }
    assert.equal(consoleStats().mine, MINE_MAX, "自家环形自己也要封顶");
    const list = getConsoleLog();
    assert.equal(list.length, MINE_MAX);
    assert.equal(list[list.length - 1].text, `【Memoir】L${MINE_MAX + 29}`);
    assert.equal(
        list.some((item) => item.text === "【Memoir】L0"),
        false,
        "最旧的自家条目被自己的环形挤掉",
    );
});

test("别人家的报错仍出现在默认视图里，不被自家配额挤掉", () => {
    reset();
    pushConsoleEntry({ level: "log", text: "酒馆自己的噪声" });
    pushConsoleEntry({ level: "error", text: "TypeError: 别人的扩展炸了" });
    const focused = getConsoleLog();
    assert.ok(
        focused.some((item) => item.text.includes("别人的扩展炸了")),
        "别人的报错也是线索，默认视图要留着",
    );
    assert.ok(
        !focused.some((item) => item.text === "酒馆自己的噪声"),
        "普通噪声仍不进默认视图",
    );
});
