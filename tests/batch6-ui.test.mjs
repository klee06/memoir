import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 第六批：扫描范围下拉、扫描结果折叠、预览单视图 + 已删除清单、
// 标签底色、间距、段跳转标记、推荐标注、批内进度条
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const serviceSource = (
    await readFile(
        new URL("../src/services/summary-draft-service.js", import.meta.url),
        "utf8",
    )
)
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export \{[^}]*\};?$/gm, "");

const service = await import(
    `data:text/javascript;base64,${Buffer.from(serviceSource).toString("base64")}`
);
const { collectRemovedSegments, applySummaryFilters } = service;

const panel = await read("src/ui/panel.js");
const filterUi = await read("src/ui/filter-rules-ui.js");
const segments = await read("src/ui/segments-panel.js");
const automationUi = await read("src/ui/automation-ui.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("扫描范围改成下拉 + 自定义输入框", () => {
    assert.ok(panel.includes('id="cc-scan-preset"'), "缺少层数下拉");
    assert.ok(
        panel.includes('id="cc-scan-count"') && panel.includes("hidden"),
        "自定义输入框应默认隐藏",
    );
    assert.ok(!panel.includes("cc-scan-quick"), "1/3/5 胶囊应删除");
    assert.ok(!filterUi.includes("syncQuickPills"), "旧胶囊同步函数应删除");
    assert.ok(
        /\.cc-scan-custom \.cc-scan-count\{width:44px!important/.test(panel),
        "自定义框宽度必须压过 .cc-modal .cc-input",
    );
});

test("下拉与自定义框互相同步，自定义才显示输入框", () => {
    assert.ok(filterUi.includes("function syncScanPreset"), "缺少同步函数");
    assert.ok(
        filterUi.includes('input.hidden = !isCustom'),
        "非自定义时要把输入框藏起来",
    );
    assert.ok(
        filterUi.includes('el("cc-scan-preset")?.addEventListener("change"'),
        "下拉变更要触发同步",
    );
});

test("扫描标签只开合结果，不再触发扫描", () => {
    assert.ok(
        filterUi.includes("function toggleScanResult"),
        "缺少只负责开合的入口",
    );
    assert.ok(
        filterUi.includes(
            'el("cc-scan-run")?.addEventListener("click", toggleScanResult)',
        ),
        "扫描标签必须绑到 toggleScanResult，不能绑 runScan",
    );
    assert.ok(
        !/\blastScan\b/.test(filterUi),
        "扫描缓存应彻底删除",
    );
    assert.ok(
        filterUi.includes("function runScan"),
        "一键扫描入口要保留",
    );
    assert.ok(
        filterUi.includes('t("workspace.scanCollapse")'),
        "展开态要换文案",
    );
    assert.ok(zh["workspace.scanCollapse"].length > 0);
    assert.ok(en["workspace.scanCollapse"].length > 0);
    assert.ok(zh["workspace.scanIdle"].length > 0, "缺未扫描空态文案");
    assert.ok(en["workspace.scanIdle"].length > 0, "缺未扫描空态文案");
});

test("预览弹窗单视图并列出已删除片段", () => {
    assert.ok(!filterUi.includes("data-cc-preview-tab"), "双 tab 应删除");
    assert.ok(!("workspace.previewTabRaw" in zh), "旧 tab 文案应删除");
    assert.ok(filterUi.includes("buildRemovedBox"), "缺少已删除清单");
    assert.ok(
        filterUi.includes("querySelectorAll(\"#cc-preview-overlay\")"),
        "每次打开前必须清掉旧弹窗",
    );
    assert.ok(
        filterUi.includes('el("cc-scan-preview")?.addEventListener("click"') &&
            filterUi.includes("openPreviewDialog();"),
        "预览按钮应直接开弹窗",
    );
});

test("collectRemovedSegments 列出配对区间，并合并重叠", () => {
    const text = "开头<thinking>内部</thinking>中间<b>短</b>结尾";
    const removed = collectRemovedSegments(text, [
        "<thinking => </thinking>",
        "<b => </b>",
    ]);
    assert.equal(removed.length, 2);
    assert.equal(removed[0].content, "<thinking>内部</thinking>");
    assert.equal(removed[1].content, "<b>短</b>");
    assert.equal(removed[0].tag, "<thinking>");

    const nested = "<a><a>内</a>外</a>";
    const merged = collectRemovedSegments(nested, ["<a => </a>"]);
    // 外层先吃到整段，内层区间被合并掉，不能重复计数
    assert.equal(merged.length, 1);
});

test("collectRemovedSegments 忽略大小写、支持注释与未闭合截断", () => {
    const readme = "<THINKING>x</Thinking>";
    assert.equal(
        collectRemovedSegments(readme, ["<thinking => </thinking>"])[0].tag,
        "<thinking>",
    );

    const comment = collectRemovedSegments("正文<!-- 备注 -->尾巴", ["comment"]);
    assert.equal(comment[0].tag, "<!-- -->");

    const unclosed = collectRemovedSegments("正文<thinking>没闭合", ["think"]);
    assert.equal(unclosed[0].content, "<thinking>没闭合");
});

test("collectRemovedSegments 非字符串入参直接返回空，不吞成空清单", () => {
    assert.deepEqual(collectRemovedSegments(undefined, ["think"]), []);
    assert.deepEqual(collectRemovedSegments(null, ["think"]), []);
    assert.deepEqual(collectRemovedSegments(123, ["think"]), []);
});

test("collectRemovedSegments 与实际过滤结果口径一致", () => {
    const text = "<status>状态</status>正文<title>标题</title>尾巴";
    const rules = ["<status => </status>", "<title => </title>"];
    const left = applySummaryFilters(text, rules);
    const removedChars = collectRemovedSegments(text, rules).reduce(
        (sum, item) => sum + item.content.length,
        0,
    );
    assert.equal(left, "正文尾巴");
    assert.equal(removedChars, text.length - left.length);
});

test("标签 chip 重置 code 的深底白字", () => {
    assert.ok(
        /\.cc-tag code\{[^}]*background:transparent/.test(panel),
        ".cc-tag code 要清掉背景",
    );
    assert.ok(
        /\.cc-tag code\{[^}]*color:inherit/.test(panel),
        "颜色要跟随胶囊状态",
    );
    assert.ok(
        /\.cc-rule-row code\{[^}]*background:transparent/.test(panel),
        "规则行同样要清背景",
    );
});

test("注入状态行与体检条拉开间距", () => {
    assert.ok(
        /\.cc-inject-status\{[^}]*margin-bottom:12px/.test(panel),
        "注入行需要下边距",
    );
    assert.ok(
        /\.cc-body-meter\{[^}]*margin:2px 0 12px/.test(panel),
        "正文计量条上下都要留白",
    );
});

test("段跳转盖一条金色标记，滚动时跟着重算而不是撤掉", () => {
    assert.ok(segments.includes("function paintSegMarker"), "缺少标记绘制");
    assert.ok(segments.includes("cc-seg-marker"), "缺少标记节点类名");
    // 手机上 focus 引起的滚动可能紧跟在绘制之后到达。
    // 那时把标记撤掉，用户看到的就是"闪一帧就没了"，所以改成跟着重算位置。
    assert.ok(
        segments.includes('textarea.addEventListener("scroll", onScroll)'),
        "滚动后要重算标记位置",
    );
    assert.ok(
        !segments.includes('textarea.addEventListener("scroll", drop)'),
        "旧的“滚动即撤”逻辑要去掉",
    );
    assert.ok(
        /\.cc-seg-marker\{[^}]*position:absolute/.test(panel),
        "标记必须绝对定位在 textarea 上",
    );
    assert.ok(
        /\.cc-seg-marker\{[^}]*border-left:3px solid/.test(panel),
        "标记要有左侧竖条",
    );
});

test("推荐落在独立 API，主 API 不再带推荐", () => {
    assert.ok(zh["settings.providerModeIndependent"].includes("推荐"));
    assert.ok(!zh["settings.providerModeShared"].includes("推荐"));
    assert.ok(!en["settings.providerModeShared"].toLowerCase().includes("recommended"));
});

test("进度条按批次内进度，右侧标总量", () => {
    assert.ok(
        automationUi.includes('byId("progress-note")'),
        "缺少总楼层小字",
    );
    assert.ok(
        automationUi.includes("predictNextRange"),
        "批内进度要复用同一套预测",
    );
    assert.ok(
        !/bar\.style\.width = totalFloors/.test(automationUi),
        "不能再用全聊天占比",
    );
    assert.ok(zh["automation.progressNote"].includes("{done}"));
    assert.ok(en["automation.progressNote"].includes("{total}"));
});