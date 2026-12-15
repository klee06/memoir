import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/utils.js", import.meta.url), "utf8");
const utils = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { mergeProxySources } = utils;

const proxy = (name, url, password = "", model = "") => ({
    name,
    url,
    password,
    ...(model ? { model } : {}),
});

const vault = (id, name, url, key = "", model = "") => ({
    id,
    name,
    url,
    key,
    ...(model ? { model } : {}),
});

test("酒馆预设在前，钥匙库补在后，None 占位不列", () => {
    const merged = mergeProxySources({
        proxies: [
            { name: "None", url: "", password: "" },
            proxy("甲站", "https://a.example/v1", "sk-a"),
            proxy("乙站", "https://b.example/v1", "sk-b"),
        ],
        vaultProfiles: [vault("v1", "丙站", "https://c.example/v1", "sk-c")],
    });

    assert.deepEqual(
        merged.items.map((item) => item.label),
        ["甲站", "乙站", "丙站"],
    );
    assert.deepEqual(merged.stats, { proxy: 2, vault: 1, skipped: 0 });
    assert.equal(merged.total, 3);
});

test("地址和密钥都相同才去重，同站点两把 key 保留两条", () => {
    const merged = mergeProxySources({
        proxies: [
            proxy("甲站", "https://a.example/v1", "sk-a"),
            proxy("甲站备用", "https://a.example/v1", "sk-a2"),
        ],
        vaultProfiles: [
            // 与第一条完全一样：被钥匙库写进 proxies 的那条
            vault("v1", "甲站", "https://a.example/v1", "sk-a"),
            // 地址相同、密钥不同：是另一条
            vault("v2", "甲站第三把", "https://a.example/v1", "sk-a3"),
        ],
    });

    assert.equal(merged.stats.proxy, 2);
    assert.equal(merged.stats.vault, 1);
    assert.deepEqual(
        merged.items.map((item) => item.key),
        ["sk-a", "sk-a2", "sk-a3"],
    );
});

test("地址尾部斜杠和大小写不影响判重", () => {
    const merged = mergeProxySources({
        proxies: [proxy("站", "https://A.example/v1/", "sk-1")],
        vaultProfiles: [vault("v1", "站", "https://a.example/v1", "sk-1")],
    });

    assert.equal(merged.total, 1);
    assert.equal(merged.stats.vault, 0);
});

test("没有地址的钥匙库条目跳过并计数", () => {
    const merged = mergeProxySources({
        vaultProfiles: [
            vault("v1", "只有密钥", "", "sk-1"),
            { name: "没有 id", url: "https://d.example/v1", key: "sk-2" },
            vault("v3", "正常", "https://e.example/v1", "sk-3"),
        ],
    });

    assert.equal(merged.total, 1);
    assert.equal(merged.stats.skipped, 2);
});

test("重名只给钥匙库那条加后缀，连续撞名补序号", () => {
    const merged = mergeProxySources({
        proxies: [proxy("常用", "https://a.example/v1", "sk-a")],
        vaultProfiles: [
            vault("v1", "常用", "https://b.example/v1", "sk-b"),
            vault("v2", "常用", "https://c.example/v1", "sk-c"),
        ],
        vaultSuffix: "（钥匙库）",
    });

    assert.deepEqual(
        merged.items.map((item) => item.label),
        ["常用", "常用（钥匙库）", "常用（钥匙库） (2)"],
    );
});

test("选项值带来源前缀，下标不会撞车", () => {
    const merged = mergeProxySources({
        proxies: [proxy("甲", "https://a.example/v1", "sk-a")],
        vaultProfiles: [vault("v1", "乙", "https://b.example/v1", "sk-b")],
    });

    assert.deepEqual(
        merged.items.map((item) => item.value),
        ["p:0", "v:v1"],
    );
});

test("钥匙库的 model 带出来，酒馆预设没有就是空串", () => {
    const merged = mergeProxySources({
        proxies: [proxy("甲", "https://a.example/v1", "sk-a")],
        vaultProfiles: [
            vault("v1", "乙", "https://b.example/v1", "sk-b", "gemini-3-pro"),
        ],
    });

    assert.equal(merged.items[0].model, "");
    assert.equal(merged.items[1].model, "gemini-3-pro");
});

test("两个来源都为空时返回空列表，不抛错", () => {
    assert.deepEqual(mergeProxySources().items, []);
    assert.deepEqual(mergeProxySources({ proxies: null, vaultProfiles: null }).stats, {
        proxy: 0,
        vault: 0,
        skipped: 0,
    });
});