import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAutomationService } from "../src/services/automation-service.js";
import { ensureAutomation } from "../src/state/automation-store.js";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const service = await read("src/services/automation-service.js");
const ui = await read("src/ui/automation-ui.js");
const panel = await read("src/ui/panel.js");

/**
 * 手动锁的脱困行为。fixture 的 processRange 可以永远不结算，
 * 用来复现「底层请求不响应 abort、active 永远挂着」。
 */
function fixture(processRange) {
    const chat = Array.from({ length: 30 }, () => ({ mes: "source" }));
    const store = {};
    const config = ensureAutomation(store, "a");
    config.mode = "draft";
    const key = "a";
    const host = {
        identity: () => ({ key }),
        context: () => ({ chat }),
        busy: () => false,
        capable: () => true,
        assertCurrent: (t) => {
            if (t.key !== key) throw new Error("changed");
        },
        lock: async (_, action) => action(),
        read: async () => ({ store: structuredClone(store), messages: chat }),
        readFresh: async () => ({ store: structuredClone(store), messages: chat }),
    };
    const api = createAutomationService({
        host,
        getStore: () => store,
        getSettings: () => ({
            summaryGenerationMode: "independent-api",
            independentApiConfig: { apiUrl: "url", model: "model" },
        }),
        hasDraft: () => false,
        onManualSettled: () => {},
        processRange,
    });
    return { service: api, config, store };
}

test("上一批永不结算时，手动操作到 3 秒上限就继续，不会永久等下去", async () => {
    const f = fixture(() => new Promise(() => {}));
    // 让 active 挂住：processRange 返回一个永不 resolve 的 promise
    void f.service.run();
    await new Promise((resolve) => setImmediate(resolve));

    let ran = false;
    const startedAt = Date.now();
    await f.service.manual(async () => {
        ran = true;
    });
    const cost = Date.now() - startedAt;

    assert.equal(ran, true, "超时后必须继续执行本次手动操作");
    assert.ok(cost >= 2800, `应该先等满上限，实际只等了 ${cost}ms`);
    assert.ok(cost <= 6000, `等待必须有上限，实际等了 ${cost}ms`);
});

test("手动锁超时后即使 active 还挂着，也能判定为卡死", async () => {
    const f = fixture(() => new Promise(() => {}));
    void f.service.run();
    await new Promise((resolve) => setImmediate(resolve));

    // 手动操作卡在自己的 action 里，manualBusy 会一直保持
    void f.service.manual(async () => {
        await new Promise(() => {});
    });
    // 越过 3 秒等待，等 manualBusy 就位
    await new Promise((resolve) => setTimeout(resolve, 3400));

    const realNow = Date.now;
    Date.now = () => realNow() + 60000;
    try {
        const info = f.service.stuck({ forAutoRelease: true });
        assert.ok(info, "manualBusy 卡住且 active 未结算时也要报卡死");
        assert.ok(info.seconds >= 45, "报告的时长要按手动锁起点算");
    } finally {
        Date.now = realNow;
    }
});

test("待对账记录先校验，再写暂停态，不会留下假暂停", () => {
    // 只看 manual() 的 invoke 块，别被别处同样的赋值干扰
    const from = service.indexOf("const invoke = async () => {");
    const to = service.indexOf("const previousJournal", from);
    assert.ok(from > 0 && to > from, "找不到 manual() 的 invoke 块");
    const body = service.slice(from, to);
    const guardAt = body.indexOf('throw automationError("recovery-required")');
    assert.ok(guardAt > 0, "找不到 recovery-required 校验");
    const pausedAt = body.indexOf('config.reason = "manual-operation"');
    assert.ok(pausedAt > 0, "找不到暂停态写入");
    assert.ok(
        guardAt < pausedAt,
        "recovery-required 必须在写 paused 之前，否则抛错会留下假暂停态",
    );
});

test("恢复按钮不再被忙硬禁用，只在锁没超时时压住", () => {
    assert.ok(ui.includes("function syncRecoverState()"), "应有独立的恢复按钮状态函数");
    assert.ok(
        !ui.includes('byId("recover").disabled = runtime.busy;'),
        "不能再无条件跟着 busy 禁用",
    );
    assert.ok(
        ui.includes("runtime.stuck?.({ forAutoRelease: true })"),
        "要用真实超时判定，不能用 flagged",
    );
    assert.ok(
        ui.includes("recoverTickTimer = setTimeout(syncRecoverState, 1000)"),
        "被压住时要按秒复查，到点自己亮",
    );
});

test("手动操作等待上一批的上限是常量，不是裸 await", () => {
    assert.ok(
        service.includes("const MANUAL_ACTIVE_WAIT_MS = 3000;"),
        "等待上限要写成具名常量",
    );
    assert.ok(
        !/cancel\(\);\s*\n\s*if \(active\) await active;/.test(service),
        "不能再裸等 active",
    );
});

test("取消之后迟到的失败不再写面板，也不弹失败", async () => {
    let rejectRange;
    const f = fixture(
        () =>
            new Promise((_, reject) => {
                rejectRange = reject;
            }),
    );
    const running = f.service.run();
    await new Promise((resolve) => setImmediate(resolve));
    // 换聊天/手动操作这类取消之后，上一批 240 秒的超时迟早会回来
    f.service.cancel();
    rejectRange(Object.assign(new Error("late timeout"), { code: "timeout" }));
    await running;
    assert.equal(f.config.lastError, undefined, "被放弃的执行不能把失败写进面板");
    assert.notEqual(f.config.reason, "timeout", "被放弃的执行不能把状态改成超时暂停");
});

test("没被取消的失败照常报出来，不许一起吞掉", async () => {
    const f = fixture(async () => {
        throw Object.assign(new Error("boom"), { code: "generation-failed" });
    });
    await f.service.run();
    assert.ok(f.config.lastError, "正常失败的记录必须保留");
    // 接口类失败第一次只留痕、回等待（2.15.10），第二次才停
    assert.equal(f.config.paused, false, "第一次先不停");
    assert.equal(f.config.status, "waiting");
    await f.service.run();
    assert.equal(f.config.paused, true, "连续第二次才停，等用户处理");
});

test("进度条满格时不再画右侧白线", () => {
    const at = panel.indexOf('.cc-dash-bar>i[data-state="ready"]::after');
    assert.equal(at, -1, "ready 态的右端白线会被读成「还差一节」，应删除");
});