import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/utils.js", import.meta.url), "utf8");
const utils = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { colorLuminance, isTavernDarkTheme, filterStProxies } = utils;

test("亮度解析支持 hex / rgb / rgba", () => {
    const near = (actual, expected) =>
        assert.ok(
            Math.abs(actual - expected) < 1e-6,
            `${actual} != ${expected}`,
        );
    near(colorLuminance("#ffffff"), 1);
    near(colorLuminance("#000000"), 0);
    near(colorLuminance("#fff"), 1);
    near(colorLuminance("rgb(255,255,255)"), 1);
    near(colorLuminance("rgba(255, 255, 255, 0.5)"), 1);
});

test("解析不出来的颜色返回 null，交给调用方兜底", () => {
    for (const value of ["", "   ", "not-a-color", "var(--x)", null]) {
        assert.equal(colorLuminance(value), null);
    }
});

test("没有 DOM 时按酒馆默认深色处理", () => {
    assert.equal(isTavernDarkTheme(), true);
});

test("浅色正文 = 深色主题，深色正文 = 浅色主题", () => {
    const originalDocument = globalThis.document;
    const originalGetComputedStyle = globalThis.getComputedStyle;
    try {
        globalThis.document = { documentElement: {} };
        globalThis.getComputedStyle = () => ({
            getPropertyValue: (name) =>
                name === "--SmartThemeBodyColor" ? "#f2f4f8" : "",
        });
        assert.equal(isTavernDarkTheme(), true);

        globalThis.getComputedStyle = () => ({
            getPropertyValue: (name) =>
                name === "--SmartThemeBodyColor" ? "#1f2328" : "",
        });
        assert.equal(isTavernDarkTheme(), false);
    } finally {
        globalThis.document = originalDocument;
        globalThis.getComputedStyle = originalGetComputedStyle;
    }
});

test("主题变量取不到时仍然回退到深色", () => {
    const originalDocument = globalThis.document;
    const originalGetComputedStyle = globalThis.getComputedStyle;
    try {
        globalThis.document = { documentElement: {} };
        globalThis.getComputedStyle = () => ({
            getPropertyValue: () => "",
        });
        assert.equal(isTavernDarkTheme(), true);
    } finally {
        globalThis.document = originalDocument;
        globalThis.getComputedStyle = originalGetComputedStyle;
    }
});

test("反向代理列表过滤 None 占位与空项，并保留原始索引", () => {
    const proxies = [
        { name: "None", url: "", password: "" },
        { name: "悠哉", url: "https://a.example.com", password: "k1" },
        { name: "", url: "", password: "" },
        { name: "", url: "https://b.example.com", password: "" },
        null,
    ];
    assert.deepEqual(
        filterStProxies(proxies).map((item) => item.index),
        [1, 3],
    );
    assert.deepEqual(filterStProxies(null), []);
    assert.deepEqual(filterStProxies([{ name: "none" }]), []);
});