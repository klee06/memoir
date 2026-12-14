import { test } from "node:test";
import assert from "node:assert/strict";
import { hashMessageRange } from "../src/services/segment-hash-service.js";

test("v2 separates source changes from visibility; legacy hashes remain verifiable", async () => {
    const source = [{ name: "A", mes: "text", is_system: false }];
    const hidden = [{ ...source[0], is_system: true }];
    assert.equal(await hashMessageRange(source), await hashMessageRange(hidden));
    assert.equal(await hashMessageRange(source), await hashMessageRange([{ ...source[0], swipe_id: 0 }]));
    // v1 现在也把 is_system 归一为 false：当年 v1 把可见性算进指纹，
    // 批准后自动隐藏会让老记录永久报"内容已变化"，两版都只认正文
    assert.equal(await hashMessageRange(source, 1), await hashMessageRange(hidden, 1));
    assert.notEqual(await hashMessageRange(source), await hashMessageRange([{ ...source[0], mes: "edited" }]));
    assert.notEqual(await hashMessageRange(source), await hashMessageRange([{ ...source[0], swipe_id: 1 }]));
});
