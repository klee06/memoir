import { test } from "node:test";
import assert from "node:assert/strict";
import {
    predictNextRange,
    selectAutomaticRange,
} from "../src/services/automation-policy.js";

/**
 * 2.15.20 的对拍：面板那一行（predictNextRange）说「可以开始」，
 * 执行侧（selectAutomaticRange）就必须真的能选出同一批。
 *
 * 这两个函数是同一道算术的两份实现。历史上出过最难受的一种故障：
 * 面板写着「下一批 20–39 可以开始」，后台却判成 waiting、一声不响什么都不做。
 * 用户只看到「该总结了它不动」，两边各自的日志都正常——因为谁都没写错，
 * 是两份实现的分歧。单点用例挡不住这种漂移，这里把 total 逐个扫一遍。
 */

const CONFIG = { batchSize: 20, keepRecent: 2, skipZeroFloor: false };

function messages(total) {
    return Array.from({ length: total }, (_, i) => ({
        name: i % 2 ? "B" : "A",
        mes: `m${i}`,
    }));
}

function range(startMes, endMes) {
    return { startMes, endMes, sourceHash: "h", approvedAt: 1 };
}

// 真机上出现过的几种形态：还没开始、跑过一批、中间有断档、最后一批不满
const SHAPES = {
    空区间: () => [],
    一批: () => [range(0, 19)],
    一批加尾段: () => [range(0, 19), range(20, 25)],
    中间断档: () => [range(0, 19), range(30, 49)],
    两层一批: () => [range(0, 1), range(2, 3)],
};

for (const [name, makeRanges] of Object.entries(SHAPES)) {
    test(`对拍 · ${name} · total 0→80 面板与执行必须同结论`, () => {
        for (let total = 0; total <= 80; total += 1) {
            const msgs = messages(total);
            const ranges = makeRanges();

            const predicted = predictNextRange(msgs, ranges, CONFIG);
            const selected = selectAutomaticRange(msgs, ranges, CONFIG, null);

            const ideaSayReady = predicted.state === "ready";
            const realSayReady = Boolean(selected.range);

            assert.equal(
                ideaSayReady,
                realSayReady,
                `total=${total} 面板=${predicted.state} 后台=${
                    selected.reason || "ready"
                }`,
            );

            if (ideaSayReady) {
                assert.equal(
                    selected.range.startMes,
                    predicted.startMes,
                    `total=${total} 起点不一致`,
                );
                assert.equal(
                    selected.range.endMes,
                    predicted.endMes,
                    `total=${total} 终点不一致`,
                );
            }
        }
    });
}

test("对拍 · 差一层时两边都要等（差一层最容易错）", () => {
    const ranges = [range(0, 19)];
    // limit = 20 + 20 + 2 - 1 = 41，即第 42 层才够
    for (const total of [40, 41]) {
        assert.equal(predictNextRange(messages(total), ranges, CONFIG).state, "waiting");
        assert.equal(selectAutomaticRange(messages(total), ranges, CONFIG, null).reason, "waiting");
    }
    assert.equal(predictNextRange(messages(42), ranges, CONFIG).state, "ready");
    assert.equal(selectAutomaticRange(messages(42), ranges, CONFIG, null).range.startMes, 20);
});

test("对拍 · 区间越界时两边都不许说 ready", () => {
    // 45 层存档却记着 0–49：容忍窗口内两边都该等，不能一边 ready 一边等待
    const msgs = messages(45);
    const ranges = [range(0, 49)];
    const predicted = predictNextRange(msgs, ranges, CONFIG);
    const selected = selectAutomaticRange(msgs, ranges, CONFIG, null, {
        outOfRangeWaitedMs: 0,
    });
    assert.equal(predicted.state, "loading");
    assert.equal(selected.reason, "waiting");
    assert.equal(selected.outOfRange, true);
});

test("勾了跳过 0 楼：两边都要从 1 起，谁都不许去总结第 0 楼", () => {
    // 0 楼一直没被覆盖，且用户勾了跳过 0 楼。这条以前是最容易分叉的地方：
    // 面板说 0–19、执行侧抬到 1–19。现在两边都实现了同一个位移，谁也不许落后。
    const config = { ...CONFIG, skipZeroFloor: true };
    const msgs = messages(60);
    const predicted = predictNextRange(msgs, [], config);
    const selected = selectAutomaticRange(msgs, [], config, null);
    assert.equal(predicted.state, "ready");
    assert.equal(predicted.startMes, 1);
    assert.equal(selected.range.startMes, 1);
    assert.equal(selected.range.endMes, predicted.endMes);
});
