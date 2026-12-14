import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 第九批：融合序号行对齐、扩展版本号改成自己的
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const panel = await read("src/ui/panel.js");
const manifest = JSON.parse(await read("manifest.json"));

/** 从 CSS 里抠出某条选择器的声明块 */
function block(selector) {
    const at = panel.indexOf(`${selector}{`);
    if (at < 0) return "";
    const end = panel.indexOf("}", at);
    return panel.slice(at, end);
}

test("融合序号行在段落工具里必须整行撑开", () => {
    const row = block(".cc-fuse-row");
    assert.ok(row, "找不到 .cc-fuse-row");
    // 段落工具是 flex-wrap 容器，不给 100% 的话这一行只占输入框的内容宽
    assert.ok(
        /flex:\s*1\s+1\s+100%/.test(row),
        "融合序号行要 flex:1 1 100%，否则只占内容宽、右边留一大片空白",
    );
});

test("融合序号行两列严格等宽，输入框填满整列", () => {
    const row = block(".cc-fuse-row");
    assert.ok(
        row.includes("repeat(2,minmax(0,1fr))"),
        "两列要用 minmax(0,1fr)，避免输入框默认宽度把列撑歪",
    );
    const input = block(".cc-fuse-row .cc-input");
    assert.ok(input.includes("width:100%"), "输入框要撑满整列");
    assert.ok(input.includes("min-width:0"), "输入框要给 min-width:0");
    const field = block(".cc-fuse-row .cc-field");
    assert.ok(field.includes("min-width:0"), "列容器要给 min-width:0");
});

test("段落工具里的说明文字也整行，跟输入行对齐", () => {
    assert.ok(
        /\.cc-seg-tools>\.cc-hint\{[^}]*flex:\s*1\s+1\s+100%/.test(panel),
        "段落工具内的 .cc-hint 要独占整行",
    );
});

test("版本号换成自己的，作者保持原作者不动", () => {
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "版本号要是 x.y.z");
    assert.ok(manifest.version !== "1.4.1", "版本号不能还是上游的 1.4.1");
    assert.equal(manifest.author, "Asobi-123", "作者字段不动");
});

test("融合两列必须同高，不许被相邻字段的 margin 顶下去", () => {
    // .cc-field+.cc-field 有 margin-top:10px，只豁免了 .cc-g2/.cc-g3，
    // 漏掉 .cc-fuse-row 的话右边那一列会整体下沉 10px：标签歪、输入框也歪。
    assert.ok(
        /\.cc-field\+\.cc-field\{[^}]*margin-top:10px/.test(panel),
        "相邻字段的 10px 间距是通用规则，应该还在",
    );
    const field = block(".cc-fuse-row .cc-field");
    assert.ok(
        /margin-top:\s*0/.test(field),
        "融合行里的字段必须清零 margin-top，否则两列错开 10px",
    );
});

test("融合序号行的字段名与输入框 id 没被改动", async () => {
    const segments = await read("src/ui/segments-panel.js");
    assert.ok(segments.includes('id="cc-fuse-start"'), "起始序号 id 不能改");
    assert.ok(segments.includes('id="cc-fuse-end"'), "结束序号 id 不能改");
    assert.ok(segments.includes('class="cc-fuse-row"'), "结构类名不能改");
});