import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, formatDiagnostics } from "../src/services/console-log-service.js";
import { formatJudgeLine } from "../src/ui/automation-ui.js";
import {
    formatRequestLog,
    formatRequestTime,
} from "../src/services/request-log-service.js";

test("错误对象要摊开成消息和栈，不能是空壳 {}", () => {
    const error = new Error("boom");
    const text = describe(error);
    assert.ok(text.startsWith("Error: boom"), "消息要出来");
    assert.ok(text.includes("|"), "栈的第一帧要跟一段");
    assert.ok(!text.includes("{}"), "绝不能只剩 {}");
});

test("没有栈的错误只给类型和消息", () => {
    const error = new Error("no stack here");
    error.stack = "";
    assert.equal(describe(error), "Error: no stack here");
});

test("自定义名字的错误保留名字", () => {
    const error = new TypeError("bad type");
    assert.ok(describe(error).startsWith("TypeError: bad type"));
});

test("错误栈最多带两帧，整行不失控", () => {
    const error = new Error("deep");
    error.stack = [
        "Error: deep",
        "    at one (a.js:1:1)",
        "    at two (b.js:2:2)",
        "    at three (c.js:3:3)",
        "    at four (d.js:4:4)",
    ].join("\n");
    const text = describe(error);
    assert.ok(text.includes("a.js"), "第一帧要在");
    assert.ok(text.includes("b.js"), "第二帧要在");
    assert.ok(!text.includes("c.js"), "第三帧之后丢掉");
    assert.ok(text.length < 320, "整行控制在缓冲上限附近");
});

test("自引用的错误对象不抛错", () => {
    const error = new Error("loop");
    error.self = error;
    assert.doesNotThrow(() => describe(error));
    assert.ok(describe(error).includes("loop"));
});

test("DOMException 也当错误处理", () => {
    if (typeof DOMException !== "function") return;
    const error = new DOMException("aborted", "AbortError");
    const text = describe(error);
    assert.ok(text.includes("AbortError") || text.includes("aborted"));
});

test("判定日志在空状态下写 -，不写 undefined", () => {
    const line = formatJudgeLine(
        { state: "empty" },
        { total: 0, size: 2, keep: 1, mode: "manual" },
    );
    assert.ok(!line.includes("undefined"), `不能出现 undefined: ${line}`);
    assert.ok(line.includes("range=-"), "缺区间写 -");
    assert.ok(line.includes("missing=-"), "缺差数写 -");
    assert.ok(line.includes("total=0"), "0 要正常输出");
    assert.ok(line.includes("mode=manual"));
});

test("判定日志在等待状态写真实区间", () => {
    const line = formatJudgeLine(
        { state: "waiting", startFloor: 0, endFloor: 1, missing: 1 },
        { total: 2, size: 2, keep: 1, mode: "manual" },
    );
    assert.ok(line.includes("range=0-1"), "0 楼不能被当成缺失");
    assert.ok(line.includes("missing=1"));
    assert.ok(line.includes("next=waiting"));
});

test("请求时间默认只给时分秒，跨天才带日期", () => {
    const at = new Date(2026, 11, 15, 22, 13, 46).getTime();
    assert.equal(formatRequestTime(at), "22:13:46");
    assert.equal(formatRequestTime(at, { withDate: true }), "12-15 22:13:46");
});

test("同一份日志跨天时每条都带日期", () => {
    const now = new Date(2026, 11, 15, 22, 13, 46).getTime();
    const list = [
        { t: now - 24 * 3600 * 1000, kind: "auto", ok: true, ms: 1000, attempt: 1 },
        { t: now, kind: "auto", ok: true, ms: 1000, attempt: 1 },
    ];
    const lines = formatRequestLog(list).split("\n");
    assert.equal(lines.length, 2);
    for (const line of lines) assert.match(line, /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
});

test("同一天的日志不带日期", () => {
    const now = new Date(2026, 11, 15, 22, 13, 46).getTime();
    const list = [
        { t: now - 3600 * 1000, kind: "auto", ok: true, ms: 1000, attempt: 1 },
        { t: now, kind: "auto", ok: true, ms: 1000, attempt: 1 },
    ];
    const lines = formatRequestLog(list).split("\n");
    for (const line of lines) assert.match(line, /^\d{2}:\d{2}:\d{2} /);
});

test("空列表返回空串，复制按钮据此提示", () => {
    assert.equal(formatRequestLog([]), "");
});

test("状态快照排在请求之前，且不带任何聊天正文", () => {
    const text = formatDiagnostics({
        version: "2.15.19",
        stateText: "mode=auto-approve batch=20 keep=2 paused=false",
        requestText: "10:22:30 · 自动总结 · 12.4s · ok",
    });
    assert.ok(text.includes("—— 状态 ——"));
    assert.ok(
        text.indexOf("—— 状态 ——") < text.indexOf("—— 请求"),
        "先给机器怎么想的，再给请求明细",
    );
    assert.ok(text.includes("mode=auto-approve"));
});

test("没有状态快照时不出现空段", () => {
    const text = formatDiagnostics({ version: "2.15.19", requestText: "x" });
    assert.ok(!text.includes("—— 状态 ——"));
});