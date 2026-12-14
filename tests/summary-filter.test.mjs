import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 只测纯函数，剥掉 import 后直接用 data URL 加载，避免拉起整个酒馆上下文
const source = (
    await readFile(
        new URL("../src/services/summary-draft-service.js", import.meta.url),
        "utf8",
    )
)
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export \{[^}]*\};?$/gm, "");

const filtered = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);
const { applySummaryFilters, scanTagsFromText, formatTagRule, tagKind } =
    filtered;

test("配对规则只删标签块，块外的正文完整保留", () => {
    const text = "开场白\n<thinking>内部推理</thinking>\n正文第一段";
    assert.equal(
        applySummaryFilters(text, ["<thinking => </thinking>"]),
        "开场白\n\n正文第一段",
    );
});

test("think 关键字同时覆盖 think 与 thinking，也兼容带属性写法", () => {
    const rules = ["think"];
    assert.equal(applySummaryFilters("A<thinking>x</thinking>B", rules), "AB");
    assert.equal(
        applySummaryFilters('A<think class="deep">z</think>B', rules),
        "AB",
    );
});

test("comment 与中文别名注释都按 HTML 注释处理", () => {
    assert.equal(applySummaryFilters("A<!--c-->B", ["comment"]), "AB");
    assert.equal(applySummaryFilters("A<!--c-->B", ["注释"]), "AB");
});

test("裸文本规则不再做字符串替换，正文里的同名词必须保留", () => {
    const text = "他的状态很差，状态栏也空了";
    assert.equal(applySummaryFilters(text, ["状态"]), text);
    assert.equal(applySummaryFilters(text, ["状态栏"]), text);
});

test("带属性的标签能被吃干净，不会只删掉一半", () => {
    const text = 'A<panel class="status" data-x="1">内容</panel>B';
    assert.equal(applySummaryFilters(text, ["<panel => </panel>"]), "AB");
    assert.equal(applySummaryFilters(text, ["panel"]), "AB");
});

test("前缀相同的其他标签不会被误伤", () => {
    const text = "A<divider>正文</divider>B";
    // divider 不在白名单，未闭合/不匹配时保持原样
    const out = applySummaryFilters(text, ["<div => </div>"]);
    assert.equal(out, text);
});

test("白名单标签未闭合时清理后续，普通标签未闭合时原样保留", () => {
    assert.equal(applySummaryFilters("A<thinking>被截断的输出", ["think"]), "A");
    const safe = "A<foo>没有闭合";
    assert.equal(applySummaryFilters(safe, ["<foo => </foo>"]), safe);
});

test("标签匹配不区分大小写", () => {
    assert.equal(
        applySummaryFilters("A<Thinking>x</Thinking>B", ["think"]),
        "AB",
    );
});

test("中文标签可以靠配对规则过滤", () => {
    const text = "正文\n<状态>好感度 70</状态>\n后文";
    assert.equal(
        applySummaryFilters(text, [formatTagRule("状态")]),
        "正文\n\n后文",
    );
});

test("scanTagsFromText 统计次数、属性、配对并分类排序", () => {
    const text = [
        "<thinking>a</thinking>",
        "<thinking>b</thinking>",
        '<panel class="x">c</panel>',
        "<div>d</div>",
        "<span>e</span>",
    ].join("\n");
    const tags = scanTagsFromText(text);
    assert.deepEqual(
        tags.map((item) => item.tag),
        ["thinking", "panel", "div", "span"],
    );
    const thinking = tags.find((item) => item.tag === "thinking");
    assert.equal(thinking.count, 2);
    assert.equal(thinking.paired, true);
    assert.equal(thinking.kind, "suggest");
    assert.equal(tags.find((item) => item.tag === "div").kind, "layout");
});

test("扫描空文本与无标签文本返回空数组", () => {
    assert.deepEqual(scanTagsFromText(""), []);
    assert.deepEqual(scanTagsFromText("纯正文，没有任何标签"), []);
});

test("formatTagRule 生成配对规则并做去壳", () => {
    assert.equal(formatTagRule("thinking"), "<thinking => </thinking>");
    assert.equal(formatTagRule("</Status>"), "<status => </status>");
    assert.equal(formatTagRule("  "), "");
});

test("tagKind 三分类覆盖写法变体", () => {
    assert.equal(tagKind("</thinking>"), "suggest");
    assert.equal(tagKind("<Thinking"), "suggest");
    assert.equal(tagKind("div"), "layout");
    assert.equal(tagKind("<br/>"), "layout");
    assert.equal(tagKind("<custom>"), "other");
});

test("扫描会算出标签包住的内容占比，用来提示是否会删光正文", () => {
    const whole = "<branch>abcdefghij</branch>";
    const [tag] = scanTagsFromText(whole);
    assert.equal(tag.chars, whole.length);
    assert.equal(tag.percent, 1);

    const mixed = "<branch>abc</branch>" + "正文".repeat(60);
    const [small] = scanTagsFromText(mixed);
    assert.ok(small.percent < 0.2);
});

test("未配对的标签占比为 0，且 paired 为 false", () => {
    const [tag] = scanTagsFromText("<资产账本>只有开头没有结尾");
    assert.equal(tag.paired, false);
    assert.equal(tag.chars, 0);
});
