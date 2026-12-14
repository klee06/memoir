import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 这一批改的全是 UI 结构与文案，纯函数不多，
// 所以主要靠源码断言守住「不被改回去」，外加 i18n 对齐检查。
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const panel = await read("src/ui/panel.js");
const filterUi = await read("src/ui/filter-rules-ui.js");
const segments = await read("src/ui/segments-panel.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("内容过滤预览不再截断，完整内容走弹窗", () => {
    assert.ok(
        !filterUi.includes("slice(0, 1500)"),
        "预览里不能再出现 1500 字截断",
    );
    assert.ok(filterUi.includes("openPreviewDialog"), "缺少预览弹窗入口");
    assert.ok(filterUi.includes("cc-preview-overlay"), "缺少预览弹窗容器");
    assert.ok(
        filterUi.includes("buildRemovedBox"),
        "弹窗底部要列出被删掉的片段",
    );
    assert.ok(
        !filterUi.includes("data-cc-preview-tab"),
        "已改单视图，不再有原始/过滤后双 tab",
    );
    assert.ok(
        filterUi.includes('el("cc-scan-preview-box")?.addEventListener("click"'),
        "摘要行必须可点击打开弹窗",
    );
});

test("预览字数按纯正文统计，不含楼层标头", () => {
    assert.ok(
        filterUi.includes("bodyRaw"),
        "字数应以不带楼层标头的正文为准",
    );
    assert.ok(
        filterUi.includes("displayRaw"),
        "展示用文本要带楼层标头",
    );
});

test("内容过滤卡默认收起，卡头带规则数", () => {
    assert.ok(
        panel.includes("cc-card cc-collapsible cc-collapsed cc-filter"),
        "内容过滤卡必须是默认收起的折叠卡",
    );
    assert.ok(
        panel.includes('id="cc-filter-count"'),
        "卡头要显示规则数",
    );
});

test("注入策略已搬到设置页，总结页只留只读状态行", () => {
    const summaryStart = panel.indexOf("function summaryPage()");
    const settingsStart = panel.indexOf("function settingsPage()");
    assert.ok(summaryStart > -1 && settingsStart > summaryStart);

    const summaryBlock = panel.slice(summaryStart, settingsStart);
    assert.ok(
        !summaryBlock.includes("cc-auto-inject"),
        "总结页不应再出现注入控件",
    );
    assert.ok(
        summaryBlock.includes("cc-inject-status"),
        "总结页要有只读状态行",
    );

    assert.ok(
        panel.indexOf("cc-inject-card") > settingsStart,
        "注入卡必须位于设置页",
    );
    assert.ok(panel.includes("jumpToInjectCard"), "缺少跳到注入设置的方法");
});

test("两处卡片改名，旧键不再被引用", () => {
    assert.ok(panel.includes("automation.workbenchTitle"));
    assert.ok(panel.includes("automation.settingsTitle"));
    assert.ok(
        !/automation\.title["']/.test(panel),
        "automation.title 必须彻底拆掉",
    );
    assert.equal(zh["automation.workbenchTitle"], "总结进度");
    assert.equal(zh["automation.settingsTitle"], "总结流程");
});

test("总结区瘦身：描述占位删除、正文计量并成一行", () => {
    assert.ok(!segments.includes('t("segments.desc")'), "占位描述应删除");
    assert.ok(segments.includes("cc-body-meter"), "正文长度要改成一行计量条");
    assert.ok(segments.includes("cc-fuse-row"), "起止序号应挪进工具区");
});

test("标签 chip 不会被长标签撑破，扫描结果区限高", () => {
    assert.ok(
        panel.includes("max-width:150px"),
        "chip 内 code 需要省略号截断",
    );
    assert.ok(
        panel.includes("max-height:170px"),
        "扫描结果列表要限高滚动，避免一拉一长串",
    );
});

test("API 模式标注推荐", () => {
    // 推荐落在「独立 API」：和聊天共用一个通道会互相抢模型
    assert.ok(zh["settings.providerModeIndependent"].includes("推荐"));
    assert.ok(!zh["settings.providerModeShared"].includes("推荐"));
    assert.ok(
        en["settings.providerModeIndependent"].toLowerCase().includes("recommended"),
    );
    assert.ok(
        !en["settings.providerModeShared"].toLowerCase().includes("recommended"),
    );
});

test("主按钮热区提到 40", () => {
    assert.ok(
        /\.cc-btn\{[^}]*min-height:40px/.test(panel),
        ".cc-btn 最小高度应为 40",
    );
});

test("预览相关文案齐全且中英对齐", () => {
    const keys = Object.keys(zh).filter((key) =>
        key.startsWith("workspace.preview"),
    );
    assert.ok(keys.length >= 8, "预览文案数量不足");
    for (const key of keys) {
        assert.ok(key in en, `en-us 缺少 ${key}`);
        assert.ok(String(zh[key]).length > 0);
    }
    for (const token of ["{range}", "{before}", "{after}", "{percent}"]) {
        assert.ok(
            zh["workspace.previewSummary"].includes(token),
            `摘要模板缺少占位 ${token}`,
        );
    }
});

test("注入状态行文案齐全且中英对齐", () => {
    const keys = [
        "summary.injectStatus",
        "summary.injectStatusAuto",
        "summary.injectStatusPlain",
        "summary.injectStatusOff",
        "summary.injectStatusGo",
        "inject.positionBeforeShort",
        "inject.positionAfterShort",
        "inject.positionChatShort",
        "inject.roleSystemShort",
        "inject.roleUserShort",
        "inject.roleAssistantShort",
    ];
    for (const key of keys) {
        assert.ok(key in zh, `zh-cn 缺少 ${key}`);
        assert.ok(key in en, `en-us 缺少 ${key}`);
    }
});

test("正文计量说明改成短文案，中英同步", () => {
    assert.ok(
        zh["token.counterReady"].length <= 10,
        "中文说明要短，避免挤占一行",
    );
    assert.ok(en["token.counterReady"].length <= 30);
});

test("中英键数量完全一致", () => {
    assert.equal(
        Object.keys(zh).length,
        Object.keys(en).length,
        "中英字典键数必须相等",
    );
});