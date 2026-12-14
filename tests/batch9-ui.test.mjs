import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 第九批：融合入口从段落工具里搬走，改为点按钮弹层选范围；版本号改成自己的
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const panel = await read("src/ui/panel.js");
const segments = await read("src/ui/segments-panel.js");
const manifest = JSON.parse(await read("manifest.json"));

/** 从 CSS 里抠出某条选择器的声明块 */
function block(selector) {
    const at = panel.indexOf(`${selector}{`);
    if (at < 0) return "";
    const end = panel.indexOf("}", at);
    return panel.slice(at, end);
}

test("段落工具里不再有起止序号输入框", () => {
    // 段落工具只做段落管理（选段 / 删段），范围选择归融合弹层
    assert.ok(!segments.includes('id="cc-fuse-start"'), "起始序号输入框应已移除");
    assert.ok(!segments.includes('id="cc-fuse-end"'), "结束序号输入框应已移除");
    assert.ok(!segments.includes('class="cc-fuse-row"'), "旧的序号行应已移除");
    assert.ok(!panel.includes(".cc-fuse-row"), "旧序号行的样式应一并删掉");
});

test("融合范围弹层存在，且挂在 #cc-modal 上", () => {
    const at = segments.indexOf("function askFuseRange(");
    assert.ok(at > 0, "找不到 askFuseRange");
    const body = segments.slice(at, at + 6000);
    assert.ok(
        body.includes('document.getElementById("cc-modal")'),
        "弹层要挂 #cc-modal，挂 root 里会被 refreshSegmentsPanel 重建掉",
    );
    assert.ok(
        body.includes('modal.querySelectorAll("#cc-fuse-overlay")'),
        "每次打开前要清掉旧弹层",
    );
    assert.ok(body.includes('modal.appendChild(overlay)'), "弹层要真的挂上去");
});

test("弹层类名不能复用 .cc-fs-overlay", () => {
    // hasUnsavedSummaryEdits() 靠 .cc-fs-overlay 判断“有未保存编辑”，
    // 复用这个类会让弹层开着被当成脏编辑，卡死关闭面板/切聊天。
    assert.ok(
        segments.includes('overlay.className = "cc-fuse-overlay"'),
        "弹层要用独立的 cc-fuse-overlay",
    );
    assert.ok(
        !/cc-fuse-overlay[^\n]*cc-fs-overlay/.test(segments),
        "不能把两个类混用",
    );
    assert.ok(block(".cc-fuse-overlay"), "弹层样式要存在");
});

test("取消不算一次手动操作", () => {
    const at = segments.indexOf('#cc-cumulative-fuse")?.addEventListener(');
    assert.ok(at > 0, "找不到融合按钮的绑定");
    const body = segments.slice(at, at + 700);
    const pick = body.indexOf("askFuseRange");
    const manual = body.indexOf("withManualOperation");
    assert.ok(pick > 0, "融合按钮要先问范围");
    assert.ok(manual > 0, "融合按钮仍要走手动操作");
    assert.ok(
        pick < manual,
        "askFuseRange 必须在 withManualOperation 外层，否则用户点取消也会把自动化暂停",
    );
});

test("弹层的段数据来自 store，不是编辑区", () => {
    const at = segments.indexOf("function askFuseRange(");
    const body = segments.slice(at, at + 6000);
    assert.ok(
        body.includes("parseSummaryBlocks(storeText)"),
        "范围选项要按已确认的累计总结来列，跟 service 切的是同一份",
    );
    assert.ok(
        !body.includes("parseSummaryBlocks(textarea.value)"),
        "不能按编辑区内容列范围，改了没保存时会融错段",
    );
    assert.ok(
        body.includes('t("segments.fuseDirty")'),
        "编辑区有未确认改动时要拦住",
    );
});

test("弹层里两列等宽、下拉撑满整列", () => {
    const fields = block(".cc-fuse-fields");
    assert.ok(fields.includes("repeat(2,minmax(0,1fr))"), "两列要等宽");
    const input = block(".cc-fuse-fields .cc-input");
    assert.ok(input.includes("width:100%"), "下拉要撑满整列");
    assert.ok(input.includes("min-width:0"), "下拉要给 min-width:0");
    const field = block(".cc-fuse-fields .cc-field");
    assert.ok(field.includes("margin-top:0"), "字段要清掉相邻 margin，两列才齐");
});

test("版本号换成自己的，作者保持原作者不动", () => {
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "版本号要是 x.y.z");
    assert.ok(manifest.version !== "1.4.1", "版本号不能还是上游的 1.4.1");
    assert.equal(manifest.author, "Asobi-123", "作者字段不动");
});