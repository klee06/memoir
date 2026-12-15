import { test } from "node:test";
import assert from "node:assert/strict";
import {
    clearRequestLog,
    currentChatLabel,
    formatRequestLog,
    getRequestLog,
    hasMultipleChats,
    recordRequest,
    MAX_ENTRIES,
} from "../src/services/request-log-service.js";

test("默认记成第 1 次尝试", () => {
    clearRequestLog();
    recordRequest({ kind: "manual", ok: false, code: "timeout", message: "超时" });
    const [entry] = getRequestLog();
    assert.equal(entry.attempt, 1);
});

test("重试的那条带 attempt=2，复制出来的文本里能看到「重试」", () => {
    clearRequestLog();
    recordRequest({ kind: "manual", ok: false, code: "timeout", message: "第一次超时" });
    recordRequest({
        kind: "manual",
        ok: true,
        attempt: 2,
        ms: 3200,
        replyChars: 800,
    });
    const lines = formatRequestLog().split("\n");
    assert.equal(lines.length, 2);
    assert.ok(!lines[0].includes("重试"), "第一次失败不该标重试");
    assert.ok(lines[1].includes("重试"), "第二次要能看出是重试");
    assert.ok(lines[1].includes("ok"), "第二次是成功的");
});

test("没有 attempt 字段的旧日志按第 1 次算，不显示重试", () => {
    clearRequestLog();
    recordRequest({ kind: "manual", ok: true, ms: 1000 });
    assert.ok(!formatRequestLog().includes("重试"));
});

test("日志最多留 MAX_ENTRIES 条，重试也不会把它撑爆", () => {
    clearRequestLog();
    for (let i = 0; i < MAX_ENTRIES + 12; i += 1) {
        recordRequest({ kind: "manual", ok: true, ms: 10 });
    }
    assert.equal(getRequestLog().length, MAX_ENTRIES);
    // 一次故障常常横跨五次以上请求，8 条会把起点挤掉
    assert.ok(MAX_ENTRIES >= 20);
});

test("聊天名取 chatId 的「 - 」前半段，没有上下文就是空串", () => {
    assert.equal(currentChatLabel(), "");
    const saved = globalThis.SillyTavern;
    globalThis.SillyTavern = {
        getContext: () => ({
            chatId: "聘江山·前传 - 2026-11-30@01h33m05s948ms",
        }),
    };
    try {
        assert.equal(currentChatLabel(), "聘江山·前传");
    } finally {
        if (saved === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = saved;
    }
});

test("同一天同一个聊天不重复标名字，混了不同聊天才标", () => {
    const base = { kind: "manual", ok: true, ms: 100 };
    const one = [
        { ...base, t: 1766000000000, chat: "甲" },
        { ...base, t: 1766000001000, chat: "甲" },
    ];
    assert.equal(hasMultipleChats(one), false);
    assert.ok(!formatRequestLog(one).includes("甲"), "同源不该每行重复");

    const two = [...one, { ...base, t: 1766000002000, chat: "乙" }];
    assert.equal(hasMultipleChats(two), true);
    const lines = formatRequestLog(two).split("\n");
    assert.ok(lines[0].endsWith("甲"));
    assert.ok(lines[2].endsWith("乙"), "标签落在行尾，位置固定");
});

test("chat 字段照实落库，超长截到 12 字带省略号", () => {
    clearRequestLog();
    recordRequest({ ok: true, ms: 10, chat: "聘江山·前传" });
    recordRequest({ ok: true, ms: 10 });
    recordRequest({ ok: true, ms: 10, chat: "这是一个非常非常长的聊天名字超过十二个字" });
    const [a, b, c] = getRequestLog();
    assert.equal(a.chat, "聘江山·前传");
    assert.equal(b.chat, "", "取不到聊天名就存空串，显示时省略");
    assert.equal(c.chat.length, 13);
    assert.ok(c.chat.endsWith("…"));
});