import { test } from "node:test";
import assert from "node:assert/strict";
import {
    hashMessageRange,
    isKnownHashVersion,
    resolveHashVersion,
} from "../src/services/segment-hash-service.js";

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

test("missing hashVersion reads as v1 and unknown versions are not verifiable", () => {
    // 老数据没有版本字段：那时只有 v1 算法，按 v1 读回去才对得上
    assert.equal(resolveHashVersion({}), 1);
    assert.equal(resolveHashVersion({ hashVersion: undefined }), 1);
    assert.equal(resolveHashVersion({ hashVersion: 1 }), 1);
    assert.equal(resolveHashVersion({ hashVersion: 2 }), 2);
    // 认不出来的版本号（手改过 json / 未来版本）算不出可信指纹，交给上层跳过
    assert.equal(isKnownHashVersion({}), true);
    assert.equal(isKnownHashVersion({ hashVersion: 2 }), true);
    assert.equal(isKnownHashVersion({ hashVersion: 3 }), false);
    assert.equal(isKnownHashVersion({ hashVersion: "2" }), false);
});
