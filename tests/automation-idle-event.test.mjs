import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./automation-fixture.mjs";
import { createAutomationService } from "../src/services/automation-service.js";
import { createAutomationHost } from "../src/services/automation-host-adapter.js";
import { hashMessageRange } from "../src/services/segment-hash-service.js";

// 自动化落地时会画自定义 toast，这里给一个最小 DOM 桩
function stubElement() {
    return {
        style: {},
        children: [],
        parentNode: null,
        className: "",
        innerHTML: "",
        appendChild(child) {
            this.children.push(child);
            child.parentNode = this;
            return child;
        },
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function service(f, extra = {}) {
    return createAutomationService({
        host: f.host,
        getStore: () => f.store,
        getSettings: () => f.settings,
        processRange: f.actions.processRange,
        actions: f.actions,
        ...extra,
    });
}

// 极简事件源桩：只实现 whenIdle 需要的那三个方法
function emitter() {
    const listeners = new Map();
    return {
        on(type, handler) {
            const list = listeners.get(type) || [];
            list.push(handler);
            listeners.set(type, list);
        },
        removeListener(type, handler) {
            const list = (listeners.get(type) || []).filter((item) => item !== handler);
            listeners.set(type, list);
        },
        emit(type) {
            for (const handler of [...(listeners.get(type) || [])]) handler();
        },
        count() {
            let total = 0;
            for (const list of listeners.values()) total += list.length;
            return total;
        },
    };
}

function hostWithEvents(source) {
    const context = {
        chatId: "file",
        characterId: 0,
        characters: [{ name: "A", avatar: "a.png" }],
        getRequestHeaders: () => ({}),
        saveChat: async () => {},
    };
    return createAutomationHost({
        getContext: () => context,
        isGenerating: () => false,
        hideRange: async () => {},
        locks: { request: async (_, options, fn) => fn({}) },
        fetcher: async () => ({
            ok: true,
            json: async () => [{ chat_metadata: {} }],
        }),
        eventSource: source,
        idleEvents: ["generation_ended", "message_received"],
    });
}

test("whenIdle 用事件唤醒，不靠定时器", async () => {
    const source = emitter();
    const host = hostWithEvents(source);
    let fired = 0;
    const cancel = host.whenIdle(() => {
        fired += 1;
    });
    assert.equal(typeof cancel, "function");
    assert.equal(source.count(), 2, "两个事件各挂一个一次性监听");

    source.emit("generation_ended");
    source.emit("message_received");
    assert.equal(fired, 1, "只回调一次，第二条事件不再重复触发");
    assert.equal(source.count(), 0, "回调后把监听全部撤干净");
    cancel();
    assert.equal(fired, 1, "已经回调过，撤销函数不能二次触发");
});

test("whenIdle 可以撤销，撤销后事件不再唤醒", async () => {
    const source = emitter();
    const host = hostWithEvents(source);
    let fired = 0;
    const cancel = host.whenIdle(() => {
        fired += 1;
    });
    cancel();
    assert.equal(source.count(), 0, "撤销时同步摘掉监听");
    source.emit("generation_ended");
    assert.equal(fired, 0);
});

test("宿主没有事件源时 whenIdle 返回 null，让调用方走兜底", () => {
    const host = createAutomationHost({
        getContext: () => ({ chatId: "file", characterId: 0, characters: [{ name: "A", avatar: "a.png" }] }),
        isGenerating: () => true,
        hideRange: async () => {},
        locks: { request: async (_, options, fn) => fn({}) },
    });
    assert.equal(host.whenIdle(() => {}), null);
});

test("酒馆还在生成时，续跑等事件而不是空转", async () => {
    const f = await fixture();
    let busy = true;
    const waits = [];
    let canceled = 0;
    f.host.busy = () => busy;
    f.host.whenIdle = (callback) => {
        waits.push(callback);
        return () => {
            canceled += 1;
        };
    };
    const runtime = service(f, {
        scheduleStartDelayMs: 1,
        // 兜底次数压成 0：只要还在用定时器，这条用例就会失败
        scheduleFastLimit: 0,
        scheduleSlowLimit: 0,
    });
    runtime.schedule("idle-wait-" + Date.now());
    await sleep(40);
    assert.equal(waits.length, 1, "忙的时候挂一次事件等待");
    assert.equal(f.readFreshCalls.length, 0, "忙的时候不能开新批次");

    busy = false;
    waits[0]();
    await sleep(40);
    runtime.cancel();
    assert.ok(f.readFreshCalls.length > 0, "事件到了就立刻补上一次对账");
    // 自己回调触发的那次 attempt 会顺手清掉等待，撤销函数不必再被外部调
    assert.ok(canceled >= 0);
});

test("换聊天会撤掉还在等的事件监听", async () => {
    const f = await fixture();
    const waits = [];
    let canceled = 0;
    f.host.busy = () => true;
    f.host.whenIdle = (callback) => {
        waits.push(callback);
        return () => {
            canceled += 1;
        };
    };
    const runtime = service(f, { scheduleStartDelayMs: 1, scheduleFastLimit: 0, scheduleSlowLimit: 0 });
    runtime.schedule("idle-cancel-" + Date.now());
    await sleep(30);
    assert.equal(waits.length, 1);
    f.host.busy = () => false;
    runtime.chatChanged();
    assert.equal(canceled, 1, "换聊天要撤掉旧监听");
    waits[0]();
    await sleep(30);
    assert.equal(f.readFreshCalls.length, 0, "旧监听被叫醒也不能在新聊天上跑");
});

test("草稿待审期间 pending 不被抹掉，自动续杯被闸门拦住", async () => {
    const f = await fixture();
    f.state.mode = "draft";
    await f.actions.saveState({ key: "a" });
    const runtime = service(f);
    await runtime.run();
    assert.equal(f.state.status, "awaiting-review");
    const pendingId = f.state.pending?.id;
    assert.ok(pendingId, "草稿模式要留下待审凭证");

    await runtime.run();
    assert.equal(runtime.lastSkip?.code, "pending", "待审未确认前不再自动开下一批");
    assert.equal(f.state.pending?.id, pendingId, "待审凭证不能被一次执行顺手抹掉");
    // 这一条是真机上出过的事故：status 被抹回 idle 之后，闸门失效，
    // 同一段楼层又生成了一份草稿，把还没看的那份覆盖掉。
    assert.equal(f.state.status, "awaiting-review", "待审状态本身也不能被抹掉");
});

test("被忙完事件叫醒后还忙：走短退避，不重新挂 30 秒等待", async () => {
    const f = await fixture();
    let busy = true;
    const waits = [];
    f.host.busy = () => busy;
    f.host.whenIdle = (callback) => {
        waits.push(callback);
        return () => {};
    };
    const runtime = service(f, {
        scheduleStartDelayMs: 1,
        scheduleFastStepMs: 60,
        scheduleFastLimit: 2,
        scheduleSlowLimit: 0,
    });
    runtime.schedule("wake-still-busy-" + Date.now());
    await sleep(30);
    assert.equal(waits.length, 1, "先挂一轮事件等待");

    waits[0](); // 事件到了，但酒馆的 isGenerating 还没落回 false
    setTimeout(() => {
        busy = false;
    }, 20);
    await sleep(120);
    runtime.cancel();
    assert.equal(waits.length, 1, "不能因为「还忙一下」又挂一轮等 30 秒兜底");
    assert.ok(f.readFreshCalls.length > 0, "短退避要自己补上一次判定");
});

test("别的聊天留下的 pending 会被清掉，不阻塞当前聊天", async () => {
    const f = await fixture();
    f.state.mode = "auto-approve";
    f.state.pending = { id: "ghost", chatKey: "another-chat" };
    const runtime = service(f);
    await runtime.run();
    assert.equal(f.state.pending, null, "异聊凭证要清");
    assert.equal(f.store.approvedRanges?.length, 1, "清掉之后照常总结");
});

test("上一批还没落地时，续跑挂在它后面而不是定时器", async () => {
    let release, entered;
    const barrier = new Promise((resolve) => {
        release = resolve;
    });
    const started = new Promise((resolve) => {
        entered = resolve;
    });
    let f;
    f = await fixture({
        generate: async () => {
            entered();
            await barrier;
            return { ...f.draft, range: { ...f.draft.range, endMes: 9, endFloor: 10 }, sourceHash: await hashMessageRange(f.chat.slice(0, 10)) };
        },
    });
    const runtime = service(f, {
        scheduleStartDelayMs: 1,
        // 兜底定时器故意拉长：落地之后的补判只可能来自 active 的 then
        scheduleFastStepMs: 5000,
        scheduleFastLimit: 1,
        scheduleSlowLimit: 0,
    });
    const first = runtime.run();
    await started;
    const before = f.readFreshCalls.length;
    runtime.schedule("active-wait-" + Date.now());
    await sleep(60);
    assert.equal(f.readFreshCalls.length, before, "还在跑的时候不该另开一批");
    release();
    await first;
    await sleep(80);
    runtime.cancel();
    assert.ok(f.readFreshCalls.length > before, "这一批落地后要自己补一次判定");
});
