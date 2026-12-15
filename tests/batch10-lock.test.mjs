import { test } from "node:test";
import assert from "node:assert/strict";
import { createAutomationService } from "../src/services/automation-service.js";
import { ensureAutomation } from "../src/state/automation-store.js";

/**
 * 锁的判定分三档：
 * - 普通手动操作 45 秒
 * - 长跑操作（融合）5 分钟
 * - 融合出结果后的收尾 20 秒
 * 融合正常跑 2 分钟，落在长跑档里，不能报"上一次操作没有正常结束"。
 */

function fixture() {
    const chat = Array.from({ length: 30 }, (_, i) => ({ mes: "m" + i, is_user: i % 2 === 1 }));
    const store = {};
    const config = ensureAutomation(store, "a");
    config.mode = "manual";
    const host = {
        identity: () => ({ key: "a" }),
        context: () => ({ chat }),
        busy: () => false,
        saving: () => false,
        capable: () => true,
        assertCurrent: () => {},
        lock: async (_t, action) => action(),
        read: async () => ({ store: structuredClone(store), messages: chat }),
        readFresh: async () => ({ store: structuredClone(store), messages: chat }),
    };
    const service = createAutomationService({
        host,
        getStore: () => store,
        getSettings: () => ({
            summaryGenerationMode: "independent-api",
            independentApiConfig: { apiUrl: "u", model: "m" },
        }),
        processRange: async () => {},
    });
    return { service };
}

function withClock(run) {
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    return Promise.resolve(run({ advance: (ms) => { now += ms; } }))
        .finally(() => {
            Date.now = real;
        });
}

test("普通手动操作 45 秒内不报、超过就报", async () => {
    const f = fixture();
    await withClock(async ({ advance }) => {
        await f.service.manual(async () => {
            advance(44000);
            assert.equal(f.service.stuck(), null);
            advance(2000);
            assert.notEqual(f.service.stuck(), null);
        });
    });
});

test("长跑操作 2 分钟内不报（正常融合耗时）", async () => {
    const f = fixture();
    await withClock(async ({ advance }) => {
        await f.service.manual(
            async () => {
                advance(46000);
                assert.equal(f.service.stuck(), null);
                advance(200000);
                assert.equal(f.service.stuck(), null, "246 秒仍在正常范围内");
                advance(60000);
                assert.notEqual(f.service.stuck(), null, "306 秒才判挂死");
            },
            { longRunning: true },
        );
    });
});

test("收尾阶段 20 秒判定", async () => {
    const f = fixture();
    await withClock(async ({ advance }) => {
        await f.service.manual(
            async (_target, { markSettling } = {}) => {
                advance(120000);
                markSettling();
                advance(19000);
                assert.equal(f.service.stuck(), null);
                advance(2000);
                assert.notEqual(f.service.stuck(), null);
            },
            { longRunning: true },
        );
    });
});

test("被 busy 拦出来的提示不参与自动复位（连点也抢不走锁）", async () => {
    const f = fixture();
    await withClock(async ({ advance }) => {
        let rejected = 0;
        await f.service.manual(
            async () => {
                advance(50000);
                for (let i = 0; i < 2; i += 1) {
                    await f.service.manual(async () => {}).catch(() => {
                        rejected += 1;
                    });
                }
                assert.equal(rejected, 2, "两次都必须被拒绝");
                assert.notEqual(f.service.stuck(), null, "界面仍该给出释放按钮");
                assert.equal(f.service.stuck({ forAutoRelease: true }), null, "但不该自动复位");
            },
            { longRunning: true },
        );
        assert.equal(f.service.stuck(), null, "外层结束后提示要清掉");
    });
});

test("手动操作收尾后不留下卡死提示", async () => {
    const f = fixture();
    await withClock(async ({ advance }) => {
        await f.service.manual(async () => {
            advance(60000);
        });
        assert.equal(f.service.stuck(), null);
    });
});