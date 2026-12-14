import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 第七批：注释块按块首过滤、扫描缓存、控件原地变身、总计挪位、进度条三态、chip 截断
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
const {
    applySummaryFilters,
    collectRemovedSegments,
    commentHeadOf,
    formatTagRule,
    scanTagsFromText,
} = service;

const panel = await read("src/ui/panel.js");
const filterUi = await read("src/ui/filter-rules-ui.js");
const automationUi = await read("src/ui/automation-ui.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

const TEXT = [
    "开场",
    "<!-- SDC-start | date=明元廿四年7月18日 | weekday=周六 | time=19:15 -->",
    "正文一段",
    "<!-- 自检：",
    "1. 人物驱力",
    "2. 避免重复",
    "-->",
    "尾巴",
].join("\n");

test("块首关键字：冒号、竖线、括号都切得开，多行只认第一行", () => {
    assert.equal(
        commentHeadOf(" SDC-start | date=明元廿四年7月18日 | time=19:15 "),
        "SDC-start",
    );
    assert.equal(commentHeadOf(" 自检：\n1. 人物驱力\n"), "自检");
    assert.equal(commentHeadOf("标签（第 3 版）"), "标签");
    assert.equal(commentHeadOf("   "), "");
});

test("<!--自检--> 只删自检块，SDC 状态块完整留下", () => {
    const left = applySummaryFilters(TEXT, ["<!--自检-->"]);
    assert.ok(left.includes("<!-- SDC-start"), "SDC 块不该被删");
    assert.ok(left.includes("明元廿四年7月18日"), "SDC 时间信息要留下");
    assert.ok(!left.includes("自检"), "自检块应删干净");
    assert.ok(left.includes("正文一段") && left.includes("尾巴"));
});

test("<!--SDC-start--> 反过来只删状态块", () => {
    const left = applySummaryFilters(TEXT, ["<!--SDC-start-->"]);
    assert.ok(!left.includes("SDC-start"));
    assert.ok(left.includes("自检") || left.includes("人物驱力"));
});

test("<!-- --> 与旧的「注释」都能全删，向后兼容", () => {
    for (const rule of ["<!-- -->", "<!---->", "注释", "comment"]) {
        const left = applySummaryFilters(TEXT, [rule]);
        assert.ok(!left.includes("SDC-start"), `${rule} 应删掉状态块`);
        assert.ok(!left.includes("自检"), `${rule} 应删掉自检块`);
    }
});

test("块首对不上时跳过继续往后找，不会卡住或误删", () => {
    const mixed = "<!-- A -->正文<!-- B -->尾巴<!-- A -->";
    const left = applySummaryFilters(mixed, ["<!--A-->"]);
    assert.equal(left, "正文<!-- B -->尾巴");

    // 只在中间提到关键字、块首不是它的不能误删
    const notHead = "<!-- 备注：A -->正文";
    assert.equal(applySummaryFilters(notHead, ["<!--A-->"]), notHead);
});

test("扫描器能扫出注释块并按块首分组，带上完整块首样例", () => {
    const tags = scanTagsFromText(TEXT);
    const comments = tags.filter((item) => item.kind === "comment");
    assert.equal(comments.length, 2, "应分出 SDC 与自检两组");
    const sdc = comments.find((item) => item.head === "SDC-start");
    assert.ok(sdc, "缺少 SDC-start 分组");
    assert.equal(sdc.tag, "<!--SDC-start-->");
    assert.equal(sdc.count, 1);
    assert.ok(sdc.sample.includes("date="), "要保留完整块首给展开用");
    assert.ok(comments.some((item) => item.head === "自检"));
});

test("扫描结果经 formatTagRule 往返仍是合法规则", () => {
    const tags = scanTagsFromText(TEXT).filter((item) => item.kind === "comment");
    for (const item of tags) {
        const rule = formatTagRule(item.tag);
        assert.ok(rule.startsWith("<!--") && rule.endsWith("-->"));
    }
    assert.equal(formatTagRule("<!--自检-->"), "<!--自检-->");
    assert.equal(formatTagRule("<!-- -->"), "<!-- -->");
});

test("已删除清单也认块首条件，与实际过滤口径一致", () => {
    const removed = collectRemovedSegments(TEXT, ["<!--自检-->"]);
    assert.equal(removed.length, 1);
    assert.equal(removed[0].tag, "<!--自检-->");
    assert.ok(removed[0].content.includes("人物驱力"));

    const left = applySummaryFilters(TEXT, ["<!--自检-->"]);
    const removedChars = removed.reduce((sum, i) => sum + i.content.length, 0);
    assert.ok(removedChars > 0);
    assert.ok(left.length < TEXT.length);
});

test("扫描不保留缓存，一切走一键扫描", () => {
    assert.ok(!/\blastScan\b/.test(filterUi), "扫描缓存应删除");
    assert.ok(!/\blastScan =/.test(filterUi), "不应再写扫描缓存");
    assert.ok(
        !filterUi.includes("if (!force && lastScan)"),
        "缓存命中分支应删除",
    );
    assert.ok(
        filterUi.includes("refresh.addEventListener(\"click\", () => runScan())"),
        "重新扫描按钮直接走 runScan",
    );
    assert.ok(
        filterUi.includes('box.dataset.scanned === "1"'),
        "用 dataset.scanned 记住扫过没有",
    );
    assert.ok(
        filterUi.includes("function renderScanIdle"),
        "未扫描要有空态",
    );
    assert.ok(
        filterUi.includes("dropScanResult"),
        "改层数要作废结果",
    );
    assert.ok(!filterUi.includes("scanBasedOn"), "层数提示行应删除");
    assert.ok(!("workspace.scanBasedOn" in zh), "旧键应删除");
});

test("扫描范围控件原地变身：自定义才出输入框和小箭头", () => {
    assert.ok(panel.includes('id="cc-scan-custom"'), "缺少自定义容器");
    assert.ok(panel.includes('id="cc-scan-back"'), "缺少切回按钮");
    assert.ok(
        filterUi.includes("preset.hidden = isCustom"),
        "选自定义时下拉要藏起来",
    );
    assert.ok(
        panel.includes('t("workspace.scanRangeSuffix")'),
        "后缀文案要能改",
    );
    assert.equal(zh["workspace.scanRangeSuffix"], "层 AI 回复");
    assert.equal(en["workspace.scanRangeSuffix"], "AI replies");
});

test("chip 按显示宽度截断，省略号能点开完整块首", () => {
    assert.ok(filterUi.includes("function clipTag"), "缺少截断函数");
    assert.ok(filterUi.includes("budget = 10"), "预算应为 10（5 汉字）");
    assert.ok(
        filterUi.includes('more.className = "cc-tag-more"'),
        "省略号要单独成按钮",
    );
    assert.ok(
        filterUi.includes("event.stopPropagation()"),
        "点省略号不能顺手切换勾选",
    );
    assert.ok(panel.includes(".cc-tag-full"), "缺少展开块样式");
    assert.ok(
        /\.cc-tag\.is-open \.cc-tag-full\{display:block\}/.test(panel),
        "展开态才显示完整块首",
    );
});

test("总计挪到「下一批」同一排右侧，进度条单独一行", () => {
    assert.ok(panel.includes("cc-dash-next-row"), "缺少同排容器");
    assert.ok(
        panel.includes('id="cc-automation-progress-note"'),
        "总计小字要挪进同排",
    );
    assert.ok(
        /\.cc-dash-next-row\{display:grid;grid-template-columns:minmax\(0,1fr\) auto/.test(
            panel,
        ),
        "同排要用 1fr auto，总计贴右",
    );
    assert.ok(
        !/\.cc-dash-meter[^{]*\{[^}]*gap:8px[^}]*\}/.test(panel),
        "进度条那行不再塞文字",
    );
});

test("进度条三态：等待半透明、凑齐点亮、已完成转灰", () => {
    assert.ok(
        automationUi.includes('bar.dataset.state = barState'),
        "要写状态给 CSS",
    );
    assert.ok(
        /\.cc-dash-bar>i\[data-state="waiting"\]/.test(panel),
        "缺少等待态",
    );
    assert.ok(
        /\.cc-dash-bar>i\[data-state="ready"\]\{[^}]*box-shadow/.test(panel),
        "凑齐态要有光晕",
    );
    assert.ok(
        /\.cc-dash-bar>i\[data-state="complete"\]/.test(panel),
        "缺少完成态",
    );
});

test("新增文案中英齐全", () => {
    for (const key of [
        "workspace.scanRefresh",
        "workspace.scanComments",
        "workspace.scanTagMore",
        "workspace.scanBack",
    ]) {
        assert.ok(zh[key], `zh 缺少 ${key}`);
        assert.ok(en[key], `en 缺少 ${key}`);
    }
    assert.equal(Object.keys(zh).length, Object.keys(en).length);
});