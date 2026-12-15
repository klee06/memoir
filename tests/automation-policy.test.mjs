import { test } from "node:test";
import assert from "node:assert/strict";
import { OUT_OF_RANGE_GRACE_MS, predictNextRange, selectAutomaticRange } from "../src/services/automation-policy.js";
const messages = n => Array.from({ length: n }, () => ({ mes: "source" }));
const config = { batchSize: 20, keepRecent: 10 };
const approved = [{ startMes: 0, endMes: 19, sourceHash: "verified" }];
test("N20/K10 thresholds select oldest eligible complete batch", () => {
    assert.equal(selectAutomaticRange(messages(29), [], config).reason, "waiting");
    assert.deepEqual(selectAutomaticRange(messages(30), [], config).range, { startMes: 0, endMes: 19, startFloor: 0, endFloor: 19 });
    assert.equal(selectAutomaticRange(messages(49), approved, config).reason, "waiting");
    assert.equal(selectAutomaticRange(messages(50), approved, config).range.startMes, 20);
});
test("full coverage does not fall back to resummarizing the tail", () => {
    assert.equal(selectAutomaticRange(messages(20), approved, config).reason, "waiting");
});
test("gaps, stale ranges, invalid config fail closed and hidden source is allowed", () => {
    assert.equal(selectAutomaticRange(messages(50), [{ ...approved[0], startMes: 10 }], config).reason, "range-gap");
    assert.equal(selectAutomaticRange(messages(50), [{ ...approved[0], changed: true }], config).reason, "source-changed");
    // 隐藏楼层拦截已按设计移除，含隐藏楼层的批次照常选出
    const chat = messages(30); chat[2].is_system = true;
    assert.deepEqual(selectAutomaticRange(chat, [], config).range, { startMes: 0, endMes: 19, startFloor: 0, endFloor: 19 });
    assert.equal(selectAutomaticRange(chat, [], { ...config, keepRecent: 0 }).reason, "invalid-config");
});
test("ranges beyond the loaded chat wait for the reload window instead of reporting a change", () => {
    // 刷新页面时 context.chat 只加载了几层：区间暂时越界，应当等，而不是判「内容变了」
    const partial = messages(5);
    assert.deepEqual(
        selectAutomaticRange(partial, approved, config, undefined, { outOfRangeWaitedMs: 0 }),
        { reason: "waiting", outOfRange: true },
    );
    assert.equal(
        selectAutomaticRange(partial, approved, config, undefined, { outOfRangeWaitedMs: OUT_OF_RANGE_GRACE_MS - 1 }).reason,
        "waiting",
    );
    // 超窗还越界：这才是真的对不上（比如手改了 jsonl 删楼层）
    assert.equal(
        selectAutomaticRange(partial, approved, config, undefined, { outOfRangeWaitedMs: OUT_OF_RANGE_GRACE_MS }).reason,
        "source-changed",
    );
    // 装载回来了立刻恢复正常，不再等待
    assert.deepEqual(
        selectAutomaticRange(messages(50), approved, config, undefined, { outOfRangeWaitedMs: OUT_OF_RANGE_GRACE_MS }).reason,
        undefined,
    );
});
test("broken range fields still fail closed without waiting", () => {
    // 起止颠倒这种字段错误等多久都不会好，必须立刻拦住
    assert.equal(
        selectAutomaticRange(messages(50), [{ ...approved[0], startMes: 30, endMes: 5 }], config).reason,
        "source-changed",
    );
    assert.equal(
        selectAutomaticRange(messages(50), [{ ...approved[0], startMes: -3 }], config).reason,
        "source-changed",
    );
});
test("预测不再把越界区间钳成「已完成」，而是如实说 stale", () => {
    // 往回划 / 删楼之后，已确认区间比当前聊天还长。
    // 以前 predict 把区间钳到聊天末尾 → coverage 全真 → 面板显示「全部楼层已总结」，
    // 而 selectAutomaticRange 等 5 秒后抛 source-changed 暂停：两个函数结论相反。
    const partial = messages(5);
    assert.equal(predictNextRange(partial, approved, config).state, "stale");
    assert.equal(
        selectAutomaticRange(partial, approved, config, undefined, { outOfRangeWaitedMs: OUT_OF_RANGE_GRACE_MS }).reason,
        "source-changed",
        "两边都要说「有问题」，不能一边说做完了",
    );
    // 正常长度下不受影响
    assert.notEqual(predictNextRange(messages(50), approved, config).state, "stale");
});
