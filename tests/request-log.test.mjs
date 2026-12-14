import { test } from "node:test";
import assert from "node:assert/strict";
import {
    clearRequestLog,
    formatRequestLog,
    getRequestLog,
    recordRequest,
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

test("日志最多留 8 条，重试也不会把它撑爆", () => {
    clearRequestLog();
    for (let i = 0; i < 12; i += 1) {
        recordRequest({ kind: "manual", ok: true, ms: 10 });
    }
    assert.equal(getRequestLog().length, 8);
});