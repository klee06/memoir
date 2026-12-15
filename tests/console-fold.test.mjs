import { test } from "node:test";
import assert from "node:assert/strict";
import { groupConsoleEntries } from "../src/services/console-log-service.js";

const e = (t, text, level = "info") => ({ t, level, text });

test("相邻且正文相同的条目合成一条，次数与首末时间对", () => {
    const groups = groupConsoleEntries([
        e(1000, "judge range=235-236"),
        e(2000, "judge range=235-236"),
        e(3000, "judge range=235-236"),
        e(4000, "别的行"),
    ]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].count, 3);
    assert.equal(groups[0].t, 1000);
    assert.equal(groups[0].last, 3000);
    assert.equal(groups[0].text, "judge range=235-236");
    assert.equal(groups[1].count, 1);
    assert.equal(groups[1].text, "别的行");
});

test("跨了别的行就不合并，交错顺序本身是信息", () => {
    const groups = groupConsoleEntries([
        e(1000, "A"),
        e(2000, "B"),
        e(3000, "A"),
    ]);
    assert.equal(groups.length, 3);
    assert.deepEqual(
        groups.map((g) => g.text),
        ["A", "B", "A"],
    );
    assert.ok(groups.every((g) => g.count === 1));
});

test("级别不同不合并，否则 warn 行会被染成 log 的颜色", () => {
    const groups = groupConsoleEntries([
        e(1000, "同一句话", "warn"),
        e(2000, "同一句话", "log"),
    ]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].level, "warn");
    assert.equal(groups[1].level, "log");
});

test("首末时间取组内最小/最大，不依赖数组顺序", () => {
    // 渲染前整份要 reverse，分组若依赖顺序，跨度会倒过来
    const groups = groupConsoleEntries([
        e(5000, "X"),
        e(1000, "X"),
        e(3000, "X"),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 3);
    assert.equal(groups[0].t, 1000);
    assert.equal(groups[0].last, 5000);
});

test("空输入与脏输入不炸", () => {
    assert.deepEqual(groupConsoleEntries(), []);
    assert.deepEqual(groupConsoleEntries([]), []);
    assert.deepEqual(groupConsoleEntries(null), []);
    const groups = groupConsoleEntries([null, e(1000, "A"), undefined, e(2000, "A")]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
});

test("缺字段的条目照样能分组，不产出 undefined 文本", () => {
    const groups = groupConsoleEntries([{ t: 1000 }, { t: 2000 }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].level, "log");
    assert.equal(groups[0].text, "");
    assert.equal(groups[0].count, 2);
});

test("不改动传进来的条目，缓冲必须保持原样", () => {
    const list = [e(1000, "A"), e(2000, "A")];
    const snapshot = JSON.parse(JSON.stringify(list));
    groupConsoleEntries(list);
    assert.deepEqual(list, snapshot);
});