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
function build({ saveWaitMs = 5000, saving = () => false } = {}) {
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
    // 默认 5 秒，测试里压到 60ms，走的仍是同一条代码路径
    const f = build({ saveWaitMs: 60, saving: () => true });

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
