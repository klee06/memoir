import { test } from "node:test";
import assert from "node:assert/strict";
import { createAutomationService } from "../src/services/automation-service.js";
import { ensureAutomation } from "../src/state/automation-store.js";

function fixture(processRange) {
    const chat = Array.from({ length: 30 }, () => ({ mes: "source" }));
    const store = {};
    const config = ensureAutomation(store, "a"); config.mode = "draft";
    let key = "a";
    const host = { identity: () => ({ key }), context: () => ({ chat }), busy: () => false,
        capable: () => true, assertCurrent: t => { if (t.key !== key) throw new Error("changed"); },
        lock: async (_, action) => action(), read: async () => ({ store: structuredClone(store), messages: chat }),
        readFresh: async () => ({ store: structuredClone(store), messages: chat }) };
    const service = createAutomationService({ host, getStore: () => store,
        getSettings: () => ({ summaryGenerationMode: "independent-api", independentApiConfig: { apiUrl: "url", model: "model" } }),
        processRange });
    return { service, config, store, switch: () => { key = "b"; service.chatChanged(); } };
}
test("concurrent triggers share one active run, never recursively drain history", async () => {
    let calls = 0;
    const f = fixture(async ({ config }) => { calls++; config.pending = { id: "draft" }; });
    await Promise.all([f.service.run(), f.service.run()]);
    // 非手动模式下 pending 会在下一次执行入口被强行清掉，所以第三次仍会进入 processRange
    await f.service.run();
    assert.equal(calls, 2);
});
test("cancel and chat switch invalidate in-flight work", async () => {
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    let committed = false;
    const f = fixture(async ({ assertValid }) => { await barrier; assertValid(); committed = true; });
    const running = f.service.run();
    await new Promise(resolve => setImmediate(resolve));
    f.switch(); release(); await running;
    assert.equal(committed, false);
});
test("manual mode never requests generation; non-user pause is force-released", async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; });
    // 非 manual 且非 user-paused：进来先强行解除暂停，所以这里会跑一次
    f.config.paused = true; await f.service.run();
    assert.equal(calls, 1);
    // manual 模式：直接被入口拦住
    f.config.paused = false; f.config.mode = "manual"; await f.service.run();
    assert.equal(calls, 1);
    // 用户亲手点的暂停：paused + reason 成对出现，必须拦住
    f.config.mode = "draft"; f.config.reason = "user-paused"; f.config.paused = true; await f.service.run();
    assert.equal(calls, 1);
});
