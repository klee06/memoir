/**
 * 主题表守卫：这一批把 slate / mocha / rose / snow 删了，换成三款苹果。
 * 这几条都是"配置型"改动，纯函数测不到，就断言源码与 i18n 对齐，
 * 防止哪天又被加回去或者漏掉标签。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");
const panel = await read("src/ui/panel.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("四个旧主题已经移除", () => {
    for (const id of ["slate", "mocha", "rose", "snow"]) {
        assert.ok(
            !new RegExp(`\\b${id}:\\s*\\{`).test(panel),
            `${id} 应该已经从 THEMES 里删掉`,
        );
    }
});

test("三款苹果主题在册，且都有中英标签", () => {
    const rows = [
        ["candyPink", "theme.candyPink"],
        ["candyCaramel", "theme.candyCaramel"],
        ["candyGreen", "theme.candyGreen"],
    ];
    for (const [id, key] of rows) {
        assert.ok(panel.includes(`${id}: {`), `${id} 缺失`);
        assert.ok(panel.includes(`labelKey: "${key}"`), `${id} 缺 labelKey`);
        assert.ok(zh[key], `zh 缺 ${key}`);
        assert.ok(en[key], `en 缺 ${key}`);
    }
});

test("主题小样是三段色带，三款苹果能分辨", () => {
    assert.ok(
        !panel.includes("linear-gradient(135deg,${p.surface},${p.bg})"),
        "旧的二段小样会把 accent 盖住，三款苹果看起来一样",
    );
    assert.ok(panel.includes("0 34%"), "小样要露出 accent 那一段");
});

test("已删除的主题会静默回落到 auto 并写回设置", () => {
    assert.ok(panel.includes('const wanted = THEMES[id] ? id : "auto"'));
    assert.ok(panel.includes("updateSettings({ themeId: wanted })"));
});