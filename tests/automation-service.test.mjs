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
test("concurrent triggers share one active run, and a pending credential stops the next batch", async () => {
    let calls = 0;
    const f = fixture(async ({ config }) => { calls++; config.pending = { id: "draft" }; });
    await Promise.all([f.service.run(), f.service.run()]);
    // 2.15.24 起待审只看凭证：留下 pending 就等于「有一份结果等人处理」，
    // 下一次执行入口直接拦住。以前这里靠 status 判，status 没写就顺手把
    // 凭证抹了，于是同一区间又生成一份、把还没看的那份草稿覆盖掉。
    await f.service.run();
    assert.equal(calls, 1);
    assert.equal(f.service.lastSkip?.code, "pending");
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
