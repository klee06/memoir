import { test } from "node:test";
import assert from "node:assert/strict";
import {
    clearConsoleLog,
    consoleStats,
    describe,
    formatConsoleLog,
    formatDiagnostics,
    getConsoleLog,
    installConsoleCapture,
    isImportant,
    pushConsoleEntry,
    CONSOLE_MAX,
} from "../src/services/console-log-service.js";

function reset() {
    clearConsoleLog();
    const state = globalThis.__memoirConsoleLog;
    if (state) {
        state.buf = [];
        state.start = 0;
        state.restored = true;
    }
}

test("describe 把各种参数都变成一行，循环引用不打转", () => {
    assert.equal(describe("abc"), "abc");
    assert.equal(describe(12), "12");
    assert.equal(describe(null), "null");
    assert.equal(describe(undefined), "undefined");
    assert.equal(describe(() => {}), "[function anonymous]");
    const loop = { name: "x" };
    loop.self = loop;
    const text = describe(loop);
    assert.ok(text.includes("[circular]"), "循环引用要打标记而不是抛错");
    assert.ok(describe({ a: 1n }).includes("1"));
});

test("环形缓冲只留最新 200 条，顺序从旧到新", () => {
    reset();
    for (let i = 0; i < CONSOLE_MAX + 25; i++) {
        pushConsoleEntry({ level: "log", text: `L${i}`, source: "console" });
    }
    const list = getConsoleLog({ all: true });
    assert.equal(list.length, CONSOLE_MAX);
    assert.equal(list[0].text, "L25", "最旧的被挤掉");
    assert.equal(list[list.length - 1].text, `L${CONSOLE_MAX + 24}`);
});

test("默认档只给插件打点、错误和两个全局异常", () => {
    reset();
    pushConsoleEntry({ level: "log", text: "酒馆自己的噪声", source: "console" });
    pushConsoleEntry({ level: "log", text: "【Memoir】judge total=315", source: "console" });
    pushConsoleEntry({ level: "warn", text: "别的扩展警告", source: "console" });
    pushConsoleEntry({ level: "error", text: "TypeError: boom", source: "console" });
    pushConsoleEntry({ level: "error", text: "window.onerror: x", source: "error" });
    pushConsoleEntry({ level: "error", text: "unhandledrejection: y", source: "rejection" });

    const focused = getConsoleLog();
    assert.equal(focused.length, 4, "插件打点 + 三条错误类");
    assert.ok(focused.some((item) => item.text === "TypeError: boom"));
    assert.ok(!focused.some((item) => item.text === "酒馆自己的噪声"));
    assert.equal(getConsoleLog({ all: true }).length, 6, "全部原文不滤");
});

test("isImportant 的边界：debug 也算噪声，error 一律保留", () => {
    assert.equal(isImportant({ level: "debug", text: "x", source: "console" }), false);
    assert.equal(isImportant({ level: "error", text: "x", source: "console" }), true);
    assert.equal(isImportant({ level: "log", text: "【Memoir】x", source: "console" }), true);
    assert.equal(isImportant({ level: "log", text: "【Memoirish】x" }), false);
    assert.equal(isImportant({ level: "log", text: "【Memoir】", source: "console" }), true);
});

test("consoleStats 数与错误数分开算，清空后归零", () => {
    reset();
    pushConsoleEntry({ level: "log", text: "a" });
    pushConsoleEntry({ level: "error", text: "b" });
    pushConsoleEntry({ level: "warn", text: "c" });
    const stats = consoleStats();
    assert.equal(stats.total, 3);
    assert.equal(stats.errors, 1);
    assert.equal(stats.mine, 1, "错误也算要留的证据，进自家环形");
    clearConsoleLog();
    assert.deepEqual(consoleStats(), { total: 0, mine: 0, errors: 0 });
});

test("重复装钩子只包一层，且原函数照常被调用", () => {
    const original = { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const saved = {
        log: globalThis.console.log,
        info: globalThis.console.info,
        warn: globalThis.console.warn,
        error: globalThis.console.error,
        debug: globalThis.console.debug,
    };
    let nativeCalls = 0;
    for (const level of Object.keys(original)) {
        original[level] = () => {
            nativeCalls++;
        };
        globalThis.console[level] = original[level];
    }
    delete globalThis.console.__memoirCaptured;
    const state = globalThis.__memoirConsoleLog;
    if (state) state.captured = false;
    reset();

    assert.equal(installConsoleCapture(), true, "第一次装成功");
    const wrapped = globalThis.console.log;
    assert.equal(installConsoleCapture(), false, "第二次不再包装");
    assert.equal(globalThis.console.log, wrapped, "包装函数没被套第二层");

    globalThis.console.log("hello", 1);
    assert.equal(nativeCalls, 1, "原函数必须照常执行");
    assert.ok(
        getConsoleLog({ all: true }).some((item) => item.text.includes("hello 1")),
    );

    for (const level of Object.keys(saved)) {
        globalThis.console[level] = saved[level];
    }
    delete globalThis.console.__memoirCaptured;
    if (state) state.captured = false;
    reset();
});

test("formatDiagnostics 三段齐全，带毫秒与档位说明", () => {
    reset();
    pushConsoleEntry({ level: "error", text: "TypeError: boom", at: 1766000000000 });
    const text = formatDiagnostics({
        version: "2.15.0",
        header: "2026-12-15 10:22:31",
        requestText: "10:22:30 · 自动总结 · 12.4s · ok",
        requestLimit: 20,
        all: false,
    });
    assert.ok(text.startsWith("memoir 2.15.0"));
    assert.ok(text.includes("2026-12-15 10:22:31"));
    assert.ok(text.includes("—— 请求（最近 20 次）——"));
    assert.ok(text.includes("12.4s"));
    assert.ok(text.includes("—— 控制台（"));
    assert.ok(text.includes("仅插件与错误"));
    assert.ok(/\d{2}:\d{2}:\d{2}\.\d{3} E TypeError: boom/.test(text), "行首带毫秒");
});

test("请求为空时也给出占位，不会出现空段", () => {
    reset();
    const text = formatDiagnostics({ version: "2.15.0", requestText: "" });
    assert.ok(text.includes("（还没有记录）"));
    assert.ok(text.includes("（没有记录）"));
});

test("诊断首行带聊天名，没名字时不留空点", () => {
    reset();
    const named = formatDiagnostics({ version: "2.15.12", chat: "聘江山·前传" });
    assert.ok(named.startsWith("memoir 2.15.12 · 聘江山·前传"));
    const bare = formatDiagnostics({ version: "2.15.12" });
    assert.ok(bare.startsWith("memoir 2.15.12\n"), "没有聊天名就不要挂个孤零零的点");
});

test("formatConsoleLog 每行「时间 级别 正文」", () => {
    reset();
    pushConsoleEntry({ level: "warn", text: "careful", at: 1766000000000 });
    const line = formatConsoleLog({ all: true });
    assert.match(line, /^\d{2}:\d{2}:\d{2}\.\d{3} W careful$/);
});

test("localStorage 不可用时静默降级，不抛错", () => {
    reset();
    const saved = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem() {
                throw new Error("blocked");
            },
            setItem() {
                throw new Error("blocked");
            },
            removeItem() {
                throw new Error("blocked");
            },
        },
        configurable: true,
    });
    assert.doesNotThrow(() => {
        pushConsoleEntry({ level: "error", text: "still ok" });
        clearConsoleLog();
    });
    Object.defineProperty(globalThis, "localStorage", {
        value: saved,
        configurable: true,
    });
});

test("持久化只留自家条目，外部空壳错误不落盘", async () => {
    const saved = globalThis.localStorage;
    const store = new Map();
    Object.defineProperty(globalThis, "localStorage", {
        value: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k),
        },
        configurable: true,
    });
    try {
        reset();
        pushConsoleEntry({ level: "error", text: "Error: {}", source: "console" });
        pushConsoleEntry({ level: "error", text: "【Memoir】自家失败", source: "console" });
        pushConsoleEntry({ level: "error", text: "window.onerror: boom", source: "error" });
        await new Promise((r) => setTimeout(r, 700));
        const raw = store.get("memoir:consoleLog:v1") || "[]";
        const texts = JSON.parse(raw).map((x) => x.text);
        assert.ok(!texts.includes("Error: {}"), "外部空壳错误不该占配额");
        assert.ok(texts.includes("【Memoir】自家失败"), "自家 error 要留");
        assert.ok(
            texts.some((t) => t.startsWith("window.onerror")),
            "全局崩溃不按前缀判断，要留",
        );
    } finally {
        Object.defineProperty(globalThis, "localStorage", {
            value: saved,
            configurable: true,
        });
    }
});