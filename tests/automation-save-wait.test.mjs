import { test } from "node:test";
import assert from "node:assert/strict";
import { createAutomationService } from "../src/services/automation-service.js";
import { ensureAutomation } from "../src/state/automation-store.js";

/**
 * 2.15.19 的取证用例：酒馆一直在存盘时，这一轮不能"什么都没发生"。
 *
 * 真机上「44 楼该总结却不动」查到最后，唯一完全不留痕的出口就是这里：
 * 只把 status 写成 waiting 就 return，lastError / lastSkip 都不写。
 * 现在至少要留下 waiting-save 和等了多久，面板才有常驻原因可显示。
 */
function build({
    saveWaitMs = 1200,
    saving = () => false,
    saveRetryStepMs = 500,
    saveRetryMax = 6,
} = {}) {
    const chat = Array.from({ length: 30 }, (_, i) => ({
        name: "A",
        mes: `source ${i}`,
    }));
    const store = {};
    const config = ensureAutomation(store, "a");
    config.mode = "auto-approve";
    let generated = 0;
    const freshCalls = [];
    const host = {
        identity: () => ({ key: "a" }),
        context: () => ({ chat }),
        busy: () => false,
        saving,
        capable: () => true,
        assertCurrent: () => {},
        lock: async (_, action) => action(),
        read: async () => ({ store: structuredClone(store), messages: chat }),
        readFresh: async () => {
            freshCalls.push(1);
            return { store: structuredClone(store), messages: chat };
        },
    };
    const service = createAutomationService({
        host,
        getStore: () => store,
        getSettings: () => ({
            summaryGenerationMode: "independent-api",
            independentApiConfig: { apiUrl: "url", model: "model" },
        }),
        // 走到这里就说明已经越过"等存盘"这道门了
        processRange: async () => {
            generated += 1;
        },
        saveWaitMs,
        saveRetryStepMs,
        saveRetryMax,
    });
    return {
        service,
        config,
        store,
        freshCalls,
        generated: () => generated,
    };
}

test("酒馆一直在存盘：本轮记成 waiting-save，且不发起生成", async () => {
    // 默认 1.2 秒，测试里压到 60ms，走的仍是同一条代码路径；
    // 这里只验「这一轮怎么退出」，补跑单独放在下面两条用例里
    const f = build({ saveWaitMs: 60, saving: () => true, saveRetryMax: 0 });

    await f.service.run();

    assert.equal(f.service.lastSkip?.code, "waiting-save", "出口要留痕");
    assert.ok(f.service.lastSkip?.ms >= 50, "要记下等了多少毫秒");
    assert.equal(f.generated(), 0, "存盘没结束时不许发起生成");
    assert.equal(f.freshCalls.length, 0, "也不许读盘对账");
    assert.equal(f.config.status, "waiting", "状态回等待");
    assert.equal(f.config.paused, false, "这是让位，不是故障");
    assert.equal(f.service.busy, false, "退出后不能挂着 busy");
});

test("存盘一下就结束：照常往下走，不记 waiting-save", async () => {
    let seen = 0;
    const f = build({
        saving: () => {
            seen += 1;
            return seen === 1;
        },
    });

    await f.service.run();

    assert.notEqual(
        f.service.lastSkip?.code,
        "waiting-save",
        "没超时就不该记成存盘失败",
    );
    assert.equal(f.freshCalls.length >= 1, true, "存盘结束就要立刻去读盘对账");
});

test("noteSkip 能把窗口到期的原因交给面板", async () => {
    const f = build();
    f.service.noteSkip("window-timeout");
    assert.equal(f.service.lastSkip?.code, "window-timeout");
    assert.ok(f.service.lastSkip?.at > 0, "要带时刻，面板据此判断是否常驻");
    f.service.noteSkip("");
    assert.equal(f.service.lastSkip?.code, "window-timeout", "空码不许覆盖");
});

/* ---- 2.15.20：等存盘退锁补跑 ---- */

function captureConsole() {
    const lines = [];
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = (...args) => lines.push(args.join(" "));
    console.warn = (...args) => lines.push(args.join(" "));
    return {
        lines,
        restore() {
            console.log = origLog;
            console.warn = origWarn;
        },
    };
}

function waitFor(predicate, ms = 3000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
            if (predicate()) {
                clearInterval(timer);
                resolve();
            } else if (Date.now() - started > ms) {
                clearInterval(timer);
                reject(new Error("等不到补跑"));
            }
        }, 10);
    });
}

test("存盘一直不结束：退锁补跑，用尽后收手并留痕", async () => {
    const cap = captureConsole();
    // 每轮等的窗口压到 40ms、补跑间隔 10ms、只补 2 次，跑的仍是真代码
    const f = build({
        saveWaitMs: 40,
        saving: () => true,
        saveRetryStepMs: 10,
        saveRetryMax: 2,
    });
    try {
        await f.service.run();
        await waitFor(() => cap.lines.some((l) => l.includes("连续超时")));
        assert.equal(f.generated(), 0, "存盘一直没结束，绝不许发起生成");
        assert.equal(f.freshCalls.length, 0, "也不许读盘对账");
        assert.equal(f.service.lastSkip?.code, "waiting-save", "收手也要留原因");
        assert.equal(f.config.status, "waiting", "状态回等待");
        assert.equal(f.config.paused, false, "这是让位，不是故障");
        assert.equal(f.service.busy, false, "补跑之间不能挂着 busy");
        const retries = cap.lines.filter((l) => l.includes("退锁后第"));
        assert.equal(retries.length, 2, "补 2 次就要留 2 行");
        assert.ok(
            cap.lines.some((l) => l.includes("已补跑 2 次")),
            "用尽时要明说等下次楼层变化",
        );
    } finally {
        cap.restore();
    }
});

test("补跑时存盘已经结束：照常读盘对账并继续", async () => {
    const cap = captureConsole();
    const startedAt = Date.now();
    const f = build({
        saveWaitMs: 40,
        // 头 150ms 在存盘：第一轮的 40ms 窗口必然等到超时，补跑那一轮才结束
        saving: () => Date.now() - startedAt < 150,
        saveRetryStepMs: 20,
        saveRetryMax: 3,
    });
    try {
        await f.service.run();
        await waitFor(() => f.freshCalls.length > 0);
        assert.ok(f.service.lastSkip?.code !== "waiting-save", "补跑成功就不该留存盘原因");
        assert.ok(f.generated() >= 1, "过了这道门就该真的跑这一批");
        assert.ok(
            cap.lines.some((l) => l.includes("补跑第 1 次")),
            "补跑要留一行，真机上才对得上账",
        );
    } finally {
        cap.restore();
    }
});

test("取消（换聊天 / 手动操作）会作废还没到点的补跑", async () => {
    const cap = captureConsole();
    const f = build({
        saveWaitMs: 40,
        saving: () => true,
        saveRetryStepMs: 60,
        saveRetryMax: 6,
    });
    try {
        await f.service.run();
        f.service.cancel();
        await new Promise((resolve) => setTimeout(resolve, 200));
        const starts = cap.lines.filter((l) => l.includes("收到执行指令"));
        assert.equal(starts.length, 1, "取消之后不许再在旧存档上补跑");
    } finally {
        cap.restore();
    }
});
