import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./automation-fixture.mjs";
import { createAutomationService } from "../src/services/automation-service.js";
import { summarySnapshot } from "../src/state/automation-store.js";

// 自动化服务落地状态时会调 notifySummaryStatus 画自定义 toast；
// 这里给一个最小 DOM 桩，让集成测试能跑完整链路而不依赖浏览器。
function stubElement() {
    return {
        style: {},
        children: [],
        parentNode: null,
        className: "",
        innerHTML: "",
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        addEventListener() {},
        removeEventListener() {},
        remove() {},
    };
}
globalThis.document = {
    body: stubElement(),
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => stubElement(),
};

function service(f, extra = {}) {
    return createAutomationService({ host: f.host, getStore: () => f.store, getSettings: () => f.settings,
        processRange: f.actions.processRange, actions: f.actions, ...extra });
}
test("full automatic chain persists once; subsequent triggers do not summarize covered history", async () => {
    const f = await fixture();
    const runtime = service(f);
    await runtime.run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.state.paused, false);
    assert.equal(f.disk().store.approvedRanges.length, 1);
    await runtime.run();
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.state.reason, "");
});
test("automatic draft persists across reload without adoption or hiding", async () => {
    const f = await fixture(); f.state.mode = "draft";
    // Persist the user-selected mode before evaluating the background task.
    await f.actions.saveState({ key: "a" });
    await service(f).run();
    assert.equal(f.disk().store.automation.pending.response.archiveSummary, "The team arrived.");
    assert.equal(f.store.approvedRanges, undefined);
    assert.equal(f.chat.some(m => m.is_system), false);
});
test("local fallback requires manual review in automatic adoption mode", async () => {
    let f;
    f = await fixture({ generate: async () => ({ ...f.draft, providerInfo: { localFallbackUsed: true } }) });
    await service(f).run();
    assert.equal(f.state.reason, "result-needs-review");
    assert.equal(f.disk().store.automation.pending.providerInfo.localFallbackUsed, true);
    assert.equal(f.store.approvedRanges, undefined);
});
test("visibility changed while generating does not block adoption", async () => {
    let f;
    f = await fixture({ generate: async () => { await f.host.hide({ key: "a" }, [0], true); return f.draft; } });
    await service(f).run();
    // 隐藏楼层现在被无条件放行（automation-policy 里拦截逻辑已移除），不该再报 hidden-source
    assert.equal(f.state.reason, "");
    assert.equal(f.store.approvedRanges.length, 1);
});
test("injection failure keeps saved summary but does not hide originals", async () => {
    const f = await fixture({ canInject: () => ({ ready: false, reason: "injection-disabled" }) });
    f.state.hideAfterApprove = true; await f.actions.saveState({ key: "a" });
    await service(f).run();
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.chat.some(m => m.is_system), false);
    assert.equal(f.state.reason, "injection-disabled");
});
test("unconfirmed initial save can be reconciled back to a reviewable draft", async () => {
    const f = await fixture();
    f.failSave(true);
    await assert.rejects(f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store)));
    f.failSave(false);
    await f.actions.recover({ key: "a" });
    assert.equal(f.store.cumulativeSummary, "");
    assert.equal(f.state.pending.id, "task-1");
    assert.equal(f.state.paused, true);
});

test("two tabs cannot run the same request and stale tab cannot overwrite adoption", async () => {
    let release, entered;
    const barrier = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    let calls = 0, f;
    f = await fixture({ generate: async () => { calls++; entered(); await barrier; return f.draft; } });
    let locked = false;
    f.host.lock = async (_, action) => {
        if (locked) throw Object.assign(new Error("another-tab"), { code: "another-tab" });
        locked = true;
        try { return await action(); } finally { locked = false; }
    };
    const staleStore = structuredClone(f.store);
    const stale = createAutomationService({ host: f.host, getStore: () => staleStore, getSettings: () => f.settings,
        processRange: async () => { calls++; } });
    const first = service(f).run(); await started;
    // 锁在别处：不暂停、不报错，回等待等下次触发
    await stale.run();
    assert.equal(stale.state().paused, false);
    assert.equal(stale.state().status, "waiting");
    release(); await first;
    stale.state().paused = false; await stale.run();
    // 盘上还是旧的这一份，对不上：同样只回等待，不停自动化
    assert.equal(stale.state().paused, false);
    assert.equal(stale.state().status, "waiting");
    assert.equal(calls, 1);
    assert.equal(f.disk().store.approvedRanges.length, 1);
});

test("a failed final undo save remains recoverable and does not re-hide originals", async () => {
    const f = await fixture(); f.state.hideAfterApprove = true;
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    await f.actions.finish({ key: "a" }, journal);
    const save = f.host.save;
    f.host.save = async (...args) => {
        if (f.state.journal.phase === "undone") throw Object.assign(new Error("save-unconfirmed"), { code: "save-unconfirmed" });
        return save(...args);
    };
    await assert.rejects(f.actions.undo({ key: "a" }));
    assert.equal(journal.phase, "originals-restored");
    assert.equal(f.chat.some(m => m.is_system), false);
    f.host.save = save;
    await f.actions.recover({ key: "a" });
    assert.equal(journal.phase, "undone");
    assert.equal(f.disk().store.cumulativeSummary, "");
});

test("a failed final adoption save preserves a nonterminal recovery journal", async () => {
    const f = await fixture();
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    const save = f.host.save;
    f.host.save = async (...args) => {
        if (journal.phase === "completed") throw Object.assign(new Error("read-failed"), { code: "read-failed" });
        return save(...args);
    };
    await assert.rejects(f.actions.finish({ key: "a" }, journal));
    assert.equal(journal.phase, "saved");
    f.host.save = save;
    await f.actions.recover({ key: "a" });
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(journal.phase, "completed");
});

test("undo still works after an unconfirmed final save without a manual recover", async () => {
    const f = await fixture();
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    const save = f.host.save;
    let fail = true;
    f.host.save = async (...args) => {
        if (fail) throw Object.assign(new Error("read-failed"), { code: "read-failed" });
        return save(...args);
    };
    await assert.rejects(f.actions.finish({ key: "a" }, journal));
    assert.equal(journal.phase, "saved");
    assert.equal(journal.saveUnconfirmed, true);
    fail = false;
    f.host.save = save;
    await f.actions.undo({ key: "a" });
    assert.equal(journal.phase, "undone");
    assert.equal(journal.saveUnconfirmed, undefined);
});

test("changed archived source is checked even before the UI stale flag updates", async () => {
    let calls = 0;
    const f = await fixture({ generate: async () => { calls++; throw new Error("must not run"); } });
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    await f.actions.finish({ key: "a" }, journal);
    f.chat[0].mes = "changed historical fact";
    f.chat.push(...Array.from({ length: 20 }, () => ({ name: "A", mes: "new tail" })));
    await f.host.save({ key: "a" }, () => true);
    await service(f).run();
    assert.equal(calls, 0);
    assert.equal(f.state.reason, "source-changed");
    assert.equal(f.disk().store.automation.paused, true);
});

test("saved configuration changes during generation retain result for human review", async () => {
    let f;
    f = await fixture({ generate: async () => { f.settings.independentApiConfig.model = "different"; return f.draft; } });
    await service(f).run();
    assert.equal(f.state.reason, "settings-changed");
    assert.equal(f.state.pending.id, "task-1");
    assert.equal(f.store.approvedRanges, undefined);
});

test("an incomplete batch waits without generating", async () => {
    let f, calls = 0;
    f = await fixture({ generate: async () => { calls++; return structuredClone(f.draft); } });
    f.chat.splice(5);
    // 当前实现会先做一次盘上对账（一致才继续选区间），所以 read 必须返回与内存一致的视图
    f.host.readFresh = async () => ({ store: structuredClone(f.store), messages: structuredClone(f.chat) });
    await service(f).run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(calls, 0);
});

for (const delay of [350, 1000]) {
    test(`native save pending for ${delay}ms does not pause or duplicate generation`, async () => {
        let f, calls = 0, saving = true;
        f = await fixture({ generate: async () => { calls++; return structuredClone(f.draft); } });
        f.host.saving = () => saving;
        const readFresh = f.host.readFresh;
        f.host.readFresh = async target => {
            const saved = await readFresh(target);
            if (saving) saved.messages.pop();
            return saved;
        };
        const timer = setTimeout(() => { saving = false; }, delay);
        try {
            await service(f).run();
            assert.equal(f.state.paused, false);
            assert.equal(f.state.status, "completed");
            assert.equal(calls, 1);
            assert.equal(f.disk().store.approvedRanges.length, 1);
        } finally { clearTimeout(timer); }
    });
}

// 2.15.20 起，锁里最多只等 saveWaitMs（1.2 秒），超时就退锁交给补跑。
// 所以「存盘 3 秒」不再是一次 run() 内完成，而是先让位、再由补跑接上：
// 关键断言变成「不暂停、不重复生成、最后仍然只落一次账」。
test("native save pending for 3000ms hands off outside the lock, then finishes once", async () => {
    let f, calls = 0, saving = true;
    f = await fixture({ generate: async () => { calls++; return structuredClone(f.draft); } });
    f.host.saving = () => saving;
    const readFresh = f.host.readFresh;
    f.host.readFresh = async target => {
        const saved = await readFresh(target);
        if (saving) saved.messages.pop();
        return saved;
    };
    const timer = setTimeout(() => { saving = false; }, 3000);
    const runtime = service(f, { saveRetryStepMs: 100, saveRetryMax: 6 });
    try {
        await runtime.run();
        // 第一轮必须让位：拿「在锁里干等 3 秒」换一次成功，会堵住另一个标签页
        assert.equal(f.state.paused, false, "让位不是故障，不许暂停");
        assert.equal(f.state.status, "waiting");
        assert.equal(calls, 0);

        const startedAt = Date.now();
        while (f.state.status !== "completed" && Date.now() - startedAt < 8000) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        // 补跑接上以后，行为和以前一样：只生成一次、只落一次账
        assert.equal(f.state.status, "completed", "补跑要把这一批跑完");
        assert.equal(calls, 1, "补跑不许重复生成");
        assert.equal(f.disk().store.approvedRanges.length, 1);
    } finally { clearTimeout(timer); }
});

test("a genuine saved conflict returns to waiting without saving or generating", async () => {
    let calls = 0;
    const f = await fixture({ generate: async () => { calls++; throw new Error("must not generate"); } });
    const readFresh = f.host.readFresh;
    f.host.readFresh = async target => {
        const saved = await readFresh(target);
        saved.messages[0].mes = "a different page edited this message";
        return saved;
    };
    // 对账对不上不等于总结失败：回等待，等酒馆把内存写完，下一次触发自然会过。
    // 以前在这里暂停，而暂停之后只有 execute() 能解除、进 execute() 又要先过暂停，
    // 一次偶发的对账不一致就会把自动化永久停掉。
    await service(f).run();
    assert.equal(f.state.reason, "");
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(calls, 0);
    assert.deepEqual(f.events, []);
});

test("a native save that starts during readback is rechecked before generation", async () => {
    const f = await fixture();
    let saving = false, reads = 0;
    f.host.saving = () => saving;
    const readFresh = f.host.readFresh;
    f.host.readFresh = async target => {
        const saved = await readFresh(target);
        if (++reads === 1) {
            saved.messages.pop();
            saving = true;
            setTimeout(() => { saving = false; }, 150);
        }
        return saved;
    };
    await service(f).run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.state.paused, false);
    assert.equal(f.store.approvedRanges.length, 1);
});

test("a stalled native save returns to waiting within its budget without writes", async () => {
    const f = await fixture();
    f.host.saving = () => true;
    let reads = 0;
    f.host.readFresh = async () => { reads++; throw new Error("must not read while saving"); };
    await service(f).run();
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.paused, false);
    assert.equal(reads, 0);
    assert.deepEqual(f.events, []);
});

test("normal chat cancellation before a result allows the next complete reply", async () => {
    let f, entered, release, calls = 0;
    const started = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    f = await fixture({ generate: async ({ signal }) => {
        calls++;
        if (calls === 1) { entered(); await barrier; signal.throwIfAborted(); }
        return structuredClone(f.draft);
    } });
    const runtime = service(f);
    const running = runtime.run();
    await started;
    runtime.cancel(); // MESSAGE_SENT / GENERATION_STARTED
    release();
    await running;
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.reason, "");
    assert.equal(f.store.approvedRanges, undefined);
    await runtime.run();
    assert.equal(f.state.status, "completed");
    assert.equal(f.disk().store.approvedRanges.length, 1);
    assert.equal(calls, 2);
});

test("an explicit user pause survives cancellation of an in-flight request", async () => {
    let f, entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    f = await fixture({ generate: async ({ signal }) => { entered(); await barrier; signal.throwIfAborted(); } });
    const runtime = service(f);
    const running = runtime.run();
    await started;
    Object.assign(f.state, { paused: true, reason: "user-paused", status: "paused" });
    runtime.cancel(); release(); await running;
    assert.equal(f.state.paused, true);
    assert.equal(f.state.reason, "user-paused");
    assert.equal(f.state.status, "paused");
});

test("changing reminder preferences during generation does not interrupt adoption", async () => {
    let f;
    f = await fixture({ generate: async () => {
        f.settings.reviewReminderEnabled = false;
        f.settings.fusionReminderThreshold = 1234;
        return structuredClone(f.draft);
    } });
    await service(f).run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "completed");
    assert.equal(f.store.approvedRanges.length, 1);
});

test("cancelling during adoption leaves a recoverable transaction, never repeats adoption", async () => {
    const f = await fixture();
    f.state.hideAfterApprove = true;
    await f.actions.saveState(f.host.identity());
    const runtime = service(f);
    const save = f.host.save;
    f.host.save = async (...args) => {
        const result = await save(...args);
        if (f.state.journal?.phase === "committing") runtime.cancel();
        return result;
    };
    await runtime.run();
    assert.equal(f.state.paused, true);
    assert.equal(f.state.reason, "cancelled");
    assert.equal(f.store.approvedRanges.length, 1);
    assert.equal(f.chat.some(m => m.is_system), false);
    assert.equal(f.state.journal.phase, "saved");
    await runtime.run();
    assert.equal(f.store.approvedRanges.length, 1);
});

test("read timeout returns to waiting instead of pausing, and skips the closing re-read", async () => {
    const f = await fixture();
    const reads = [];
    const failRead = async (target) => {
        reads.push(target);
        throw Object.assign(new Error("read-timeout"), { code: "read-timeout" });
    };
    // 对账与收尾核对都要能抛，才能验证"超时之后不再二次读"。
    f.host.readFresh = failRead;
    f.host.read = failRead;
    // retryDelays 传空数组 = 不排重试，直接走"预算用完"那条路径。
    // 读盘失败不该暂停：它是"这一次没法对账"，不是总结失败。
    // 以前 paused=true 之后只有 execute() 能清，而进 execute() 又要先过 paused，
    // 等于自锁，只能由用户手点恢复。
    await service(f, { retryDelays: [] }).run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.reason, "");
    // 跳过名单缺少 read-timeout 时，收尾核对会再读整份存档、再超时一次。
    assert.equal(reads.length, 1);
});

test("a transient read failure retries quietly and never pauses", async () => {
    const f = await fixture();
    let calls = 0;
    const flaky = async (target) => {
        calls += 1;
        if (calls === 1) {
            throw Object.assign(new Error("read-failed"), { code: "read-failed" });
        }
        return { store: structuredClone(f.store), messages: structuredClone(f.chat) };
    };
    f.host.readFresh = flaky;
    f.host.read = flaky;
    const runtime = service(f, { retryDelays: [1] });
    await runtime.run();
    await new Promise((resolve) => setTimeout(resolve, 60));
    runtime.cancel();
    assert.equal(f.state.paused, false, "读盘失败一次不该把自动化停掉");
    assert.ok(calls >= 2, "应当在 1 毫秒后静默重试一次");
});

test("read failures give up after one retry without pausing", async () => {
    const f = await fixture();
    let calls = 0;
    const failRead = async () => {
        calls += 1;
        throw Object.assign(new Error("read-timeout"), { code: "read-timeout" });
    };
    f.host.readFresh = failRead;
    f.host.read = failRead;
    const runtime = service(f, { retryDelays: [1] });
    await runtime.run();
    await new Promise((resolve) => setTimeout(resolve, 80));
    runtime.cancel();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.ok(calls >= 2, "1 次首跑 + 至少 1 次重试");
    // 放弃时要留痕：手机上翻不到控制台，一句提示都不给就成了静默失效
    assert.equal(f.state.lastError?.code, "read-timeout");
    assert.ok(f.state.lastError?.message, "提示文案不应为空");
    // 读盘失败不是「连续两次接口失败」，不能带次数，否则文案会写成「连续 2 次自动总结失败」
    assert.equal(f.state.lastError?.count, undefined);
});

test("一次生成失败不暂停，连续第二次才停", async () => {
    const failing = async () => {
        throw Object.assign(new Error("Custom provider failed: 502 Bad Gateway"), {
            status: 502,
        });
    };
    const f = await fixture({ generate: failing });
    const runtime = service(f);

    await runtime.run();
    // 一次上游抽风不该把整条自动化停住：只留痕，回等待
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.lastError?.code, "502");

    await runtime.run();
    // 连续第二次才认定「接口真的不行」
    assert.equal(f.state.paused, true);
    assert.equal(f.state.status, "paused");
    // 面板要能说清「这是第几次」：文案靠这个数字决定写「上次失败」还是「连续 2 次」
    assert.equal(f.state.lastError?.count, 2);
    runtime.cancel();
});

test("点恢复会把连续失败计数一起清零", async () => {
    const failing = async () => {
        throw Object.assign(new Error("boom"), { status: 502 });
    };
    const f = await fixture({ generate: failing });
    const runtime = service(f);

    await runtime.run();
    await runtime.run();
    assert.equal(f.state.paused, true);

    // 恢复 = 再给接口一次机会，第一下失败不该立刻又停下
    runtime.resetGenerationFailures();
    f.state.paused = false;
    f.state.status = "waiting";
    f.state.reason = "";
    await runtime.run();
    assert.equal(f.state.paused, false);
    runtime.cancel();
});

test("an aborted request returns to waiting instead of pausing", async () => {
    const f = await fixture({
        generate: async () => {
            // 浏览器把中断报成 AbortError，数字码 20。
            // 以前它会落到 generation-failed，一次页面重载就被记成"总结失败"。
            throw Object.assign(new Error("signal is aborted without reason"), {
                name: "AbortError",
                code: 20,
            });
        },
    });
    const runtime = service(f);
    await runtime.run();
    assert.equal(f.state.paused, false);
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.lastError?.code, "request-aborted");
    runtime.cancel();
});

test("schedule waits out a running batch instead of dropping the resume", async () => {
    let release, entered;
    const barrier = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { entered = resolve; });
    let f;
    f = await fixture({
        generate: async () => { entered(); await barrier; return f.draft; },
    });
    const runtime = service(f);
    const first = runtime.run();
    await started;
    // 正在跑的时候排一次续跑。以前 attempt 看到 active 就 return，
    // 这次信号永久丢失，只能等用户发下一句话。
    runtime.schedule("resume-test-" + Date.now());
    // 等被挡住的那一次 attempt 跑完并排好重试，再放开第一批，
    // 这样"重试到点"的时刻一定落在第一批结束之后。
    await new Promise((resolve) => setTimeout(resolve, 700));
    const before = f.readFreshCalls.length;
    release();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 900));
    runtime.cancel();
    assert.ok(
        f.readFreshCalls.length > before,
        "忙完之后应当补跑一次对账，而不是把续跑信号丢掉",
    );
});

test("schedule does not retry when automation is paused", async () => {
    const f = await fixture();
    const runtime = service(f);
    f.state.paused = true;
    f.state.reason = "user-paused";
    const before = f.readFreshCalls.length;
    runtime.schedule("paused-test-" + Date.now());
    await new Promise((resolve) => setTimeout(resolve, 1400));
    runtime.cancel();
    assert.equal(f.readFreshCalls.length, before, "暂停是用户意图，不该自动重试");
});

test("第一次抽风后会自己再跑一次，成功即清零", async () => {
    let calls = 0;
    let f;
    f = await fixture({
        generate: async () => {
            calls += 1;
            // 第一下 502，第二下正常：这就是「上游缓过来了」
            if (calls === 1) {
                throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
            }
            return f.draft;
        },
    });
    const runtime = service(f, { generationRetryDelayMs: 40 });
    await runtime.run();
    assert.equal(f.state.paused, false, "一次抽风不该停");
    assert.equal(f.store.approvedRanges?.length ?? 0, 0, "第一次确实没成");

    // 没人发消息、没人点按钮，靠补跑闹钟自己起来
    await new Promise((resolve) => setTimeout(resolve, 220));
    runtime.cancel();
    assert.equal(calls, 2, "应当在 40ms 后自己再请求一次");
    assert.equal(f.store.approvedRanges.length, 1, "补跑成功应当落盘");
    assert.equal(f.state.paused, false);
});

test("补跑也失败才暂停，并且记成连续 2 次", async () => {
    const failing = async () => {
        throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
    };
    const f = await fixture({ generate: failing });
    const runtime = service(f, { generationRetryDelayMs: 40 });
    await runtime.run();
    assert.equal(f.state.paused, false, "第一下只留痕");
    await new Promise((resolve) => setTimeout(resolve, 240));
    runtime.cancel();
    assert.equal(f.state.paused, true, "补跑也挂才认定接口真的不行");
    assert.equal(f.state.lastError?.count, 2, "文案要能说成「连续 2 次」");
});

test("换聊天会作废还没到点的补跑", async () => {
    const failing = async () => {
        throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
    };
    const f = await fixture({ generate: failing });
    const runtime = service(f, { generationRetryDelayMs: 60 });
    await runtime.run();
    const before = f.readFreshCalls.length;
    runtime.chatChanged();
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(
        f.readFreshCalls.length,
        before,
        "换了聊天就换了运气，旧闹钟不该在新聊天上跑",
    );
});

test("忙超过快速窗口也不会丢掉续跑信号", async () => {
    let release, entered;
    const barrier = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { entered = resolve; });
    let f;
    f = await fixture({
        generate: async () => { entered(); await barrier; return f.draft; },
    });
    // 快速窗口缩短成 3×5ms，慢速 20ms×2：让整件事在 300ms 内跑完
    const runtime = service(f, {
        scheduleStartDelayMs: 5,
        scheduleFastStepMs: 5,
        scheduleFastLimit: 3,
        scheduleSlowMs: 20,
        scheduleSlowLimit: 2,
    });
    const first = runtime.run();
    await started;
    runtime.schedule("slow-defense-" + Date.now());
    // 确保快速窗口已用尽、慢速重试已经排上
    await new Promise((resolve) => setTimeout(resolve, 80));
    const before = f.readFreshCalls.length;
    release();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 120));
    runtime.cancel();
    assert.ok(
        f.readFreshCalls.length > before,
        "快速窗口用尽后，慢速重试仍要把这次信号补上",
    );
});

test("hiding confirms by reading the disk instead of writing the chat file twice", async () => {
    const f = await fixture();
    f.state.hideAfterApprove = true;
    const journal = await f.actions.commit({ key: "a" }, f.draft, summarySnapshot(f.store));
    f.events.length = 0;
    await f.actions.finish({ key: "a" }, journal);
    // 原来 hide 之后还要再 save 一次整份存档；现在只读确认。
    assert.equal(f.events.indexOf("confirm"), f.events.indexOf("hide") + 1);
    // 只剩"进隐藏前记意图"和"终态"两次写。
    assert.equal(f.events.filter((e) => e === "save").length, 2);
});

test("pre-flight reconciliation goes through the memory-aware read", async () => {
    const f = await fixture();
    await service(f).run();
    assert.ok(f.readFreshCalls.length > 0, "对账应走 readFresh，而不是每次都读盘");
});

test("超时不排补跑：只留痕回等待，第二次超时才暂停", async () => {
    let calls = 0;
    const f = await fixture({
        generate: async () => {
            calls += 1;
            throw Object.assign(new Error("总结接口超过 120 秒没有响应"), {
                code: "timeout",
            });
        },
    });
    const runtime = service(f, { generationRetryDelayMs: 40 });
    await runtime.run();
    assert.equal(f.state.paused, false, "第一次超时不暂停");
    assert.equal(f.state.status, "waiting");
    assert.equal(f.state.lastError?.code, "timeout");
    assert.equal(f.state.lastError?.level, "fail", "超时是接口没响应，算真失败");
    assert.equal(calls, 1);

    // 补跑闹钟 40ms 就该响；超时必须不排，所以这里不该再多一次请求
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(calls, 1, "超时不该排补跑：那等于再等一个 120 秒");

    await runtime.run();
    assert.equal(f.state.paused, true, "连续第二次超时才停");
    runtime.cancel();
});

test("超时之后点恢复仍然能继续跑", async () => {
    let calls = 0;
    let f;
    f = await fixture({
        generate: async () => {
            calls += 1;
            if (calls <= 2) {
                throw Object.assign(new Error("timeout"), { code: "timeout" });
            }
            return f.draft;
        },
    });
    const runtime = service(f, { generationRetryDelayMs: 40 });
    await runtime.run();
    await runtime.run(); // 第二次 → 暂停
    assert.equal(f.state.paused, true);

    // 用户点《恢复》：清计数 + 解除暂停 + 立即再跑。超时不补跑不能挡住这条路。
    // 这里照着 automation-ui 的 resume 动作走一遍（经过 manual() 的磁盘对账），
    // 单纯改内存会让盘上仍是 paused，下一次执行按 stale-tab 跳过。
    runtime.resetGenerationFailures();
    await runtime.manual(async (target) => {
        Object.assign(f.state, { paused: false, reason: "", status: "waiting" });
        await f.actions.saveState(target);
    }, {});
    await runtime.run();
    assert.equal(f.store.approvedRanges?.length, 1, "恢复后这一批要真的做出来");
    assert.equal(f.state.paused, false);
    runtime.cancel();
});

test("本机状态类失败记 skip，接口失败记 fail", async () => {
    const aborted = await fixture({
        generate: async () => {
            throw Object.assign(new Error("signal is aborted without reason"), {
                name: "AbortError",
                code: 20,
            });
        },
    });
    await service(aborted).run();
    assert.equal(aborted.state.lastError?.level, "skip", "页面重载不是总结失败");

    const failed = await fixture({
        generate: async () => {
            throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
        },
    });
    await service(failed).run();
    assert.equal(failed.state.lastError?.level, "fail");
});

test("手动操作收尾会撤掉「人工操作期间」的临时暂停", async () => {
    const f = await fixture();
    const runtime = service(f);
    await runtime.manual(async () => {
        // 动作本身什么都不做，只看收尾有没有把临时暂停留住
        return null;
    }, {});
    assert.equal(f.state.paused, false, "手动操作做完必须回到可自动运行");
    assert.equal(f.state.reason, "");
});

test("手动操作抛错也要撤掉临时暂停，不能把自动化永久按停", async () => {
    const f = await fixture();
    const runtime = service(f);
    await assert.rejects(() =>
        runtime.manual(async () => {
            throw Object.assign(new Error("stale-tab"), { code: "stale-tab" });
        }, {}),
    );
    assert.equal(f.state.paused, false);
});

test("迟到的取消结算不能把用户手动暂停改写成「任务已取消」", async () => {
    // 这里做结构护栏而不是行为断言：要真的走到「提交阶段被暂停」，
    // 得让 generate 卡在 committing 里，靠计时很容易变成 flaky 用例。
    const source = await import("node:fs").then((fs) =>
        fs.readFileSync(new URL("../src/services/automation-service.js", import.meta.url), "utf8"),
    );
    const guard = source.indexOf('config.reason === "user-paused" && aborted');
    const overwrite = source.indexOf("config.reason = failureCode;");
    assert.ok(guard > 0, "必须有「用户暂停不被改写」的守卫");
    assert.ok(
        guard < overwrite,
        "守卫要在写 reason 之前，否则用户暂停还是会被覆盖",
    );
});
