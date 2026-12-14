import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 第八批：扫描按钮只开合、一键扫描唯一入口、草稿残留清理与预览锁、间距、监听收尾
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const panel = await read("src/ui/panel.js");
const filterUi = await read("src/ui/filter-rules-ui.js");
const draftPanel = await read("src/ui/draft-panel.js");
const segmentStore = await read("src/state/chat-segment-store.js");
const segmentsPanel = await read("src/ui/segments-panel.js");
const app = await read("src/core/app.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("扫描标签只开合结果，绝不触发扫描", () => {
    assert.ok(
        filterUi.includes(
            'el("cc-scan-run")?.addEventListener("click", toggleScanResult)',
        ),
        "扫描标签必须绑 toggleScanResult",
    );
    assert.ok(
        !/addEventListener\("click", runScan\)/.test(filterUi),
        "不能把 runScan 直接当监听器（event 会被当成参数）",
    );
    const toggle = filterUi.slice(
        filterUi.indexOf("function toggleScanResult"),
        filterUi.indexOf("function runScan"),
    );
    assert.ok(toggle.length > 0, "缺少 toggleScanResult");
    assert.ok(
        !toggle.includes("collectAiMessages"),
        "开合流程里不能读楼层",
    );
    assert.ok(
        !toggle.includes("scanTagsFromText"),
        "开合流程里不能扫标签",
    );
});

test("一键扫描是唯一入口，扫完自动展开", () => {
    const run = filterUi.slice(
        filterUi.indexOf("function runScan"),
        filterUi.indexOf("function importSelected"),
    );
    assert.ok(run.includes("collectAiMessages"), "扫描入口要读楼层");
    assert.ok(run.includes("scanTagsFromText"), "扫描入口要扫标签");
    assert.ok(run.includes("box.hidden = false"), "扫完要展开");
    assert.ok(run.includes('box.dataset.scanned = "1"'), "要记住扫过没有");
    assert.ok(
        filterUi.includes('refresh.addEventListener("click", () => runScan())'),
        "顶部按钮也走同一个入口",
    );
});

test("没扫过就展开时给空态提示，并把扫描按钮摆出来", () => {
    assert.ok(filterUi.includes("function renderScanIdle"), "缺空态渲染");
    assert.ok(
        filterUi.includes('box.dataset.scanned === "1"'),
        "要按 scanned 判断有没有结果",
    );
    const idle = filterUi.slice(
        filterUi.indexOf("function renderScanIdle"),
        filterUi.indexOf("function toggleScanResult"),
    );
    assert.ok(
        idle.includes('addEventListener("click", () => runScan())'),
        "空态里必须能直接扫，不然用户找不到入口",
    );
    assert.ok(idle.includes("cc-btn"), "空态按钮要是个真按钮");
    assert.ok(zh["workspace.scanIdle"].length > 0, "缺中文空态文案");
    assert.ok(en["workspace.scanIdle"].length > 0, "缺英文空态文案");
});

test("说明文案里不出现裸尖括号，避免被当成 HTML 吃掉", () => {
    // placeholder 是属性值，留着当格式样例是安全的
    const allow = new Set(["workspace.filterFragmentsPlaceholder"]);
    for (const [dict, label] of [
        [zh, "zh"],
        [en, "en"],
    ]) {
        for (const [key, value] of Object.entries(dict)) {
            if (allow.has(key)) continue;
            if (typeof value !== "string") continue;
            assert.ok(
                !value.includes("<"),
                `${label} 的 ${key} 含裸尖括号，会被当标签解析掉`,
            );
        }
    }
});

test("收起时摘要行跟着一起收，改规则也不把它拽出来", () => {
    const toggle = filterUi.slice(
        filterUi.indexOf("function toggleScanResult"),
        filterUi.indexOf("function runScan"),
    );
    assert.ok(toggle.includes("preview.hidden = true"), "收起要连摘要一起收");
    assert.ok(
        filterUi.includes("previewBox?.dataset.ready &&") &&
            filterUi.includes("!previewBox.hidden"),
        "只有摘要可见时才重算",
    );
    assert.ok(
        filterUi.includes("options.recompute !== false"),
        "搜索不该触发重算",
    );
});

test("搜索框只筛列表，不重算预览", () => {
    assert.ok(
        filterUi.includes('renderRules({ recompute: false })'),
        "搜索要传 recompute:false",
    );
    assert.ok(
        !/cc-rule-search"\)\?\.addEventListener\("input", renderRules\)/.test(
            filterUi,
        ),
        "搜索不能直接绑 renderRules",
    );
});

test("草稿收尾：只留还有效的，其余清掉", () => {
    assert.ok(
        segmentStore.includes("export function pruneDrafts"),
        "缺少 pruneDrafts",
    );
    assert.ok(
        segmentStore.includes("export function dropOtherChatDrafts"),
        "缺少跨聊天清理",
    );
    const prune = segmentStore.slice(
        segmentStore.indexOf("export function pruneDrafts"),
        segmentStore.indexOf("export function dropOtherChatDrafts"),
    );
    assert.ok(prune.includes('draft.status === "draft"'), "只认还没处理的草稿");
    assert.ok(prune.includes("overlaps(draft.range)"), "要排除已被覆盖的区间");
    assert.ok(prune.includes("survivor"), "要保留最新一条有效的");
    assert.ok(
        prune.includes("range.startMes ?? range.startFloor"),
        "草稿区间两套字段名都要认",
    );
});

test("采纳与驳回都走统一的清理，并把预览锁上", () => {
    const approve = draftPanel.slice(
        draftPanel.indexOf('getElementById("cc-approve-draft")'),
        draftPanel.indexOf('getElementById("cc-reject-draft")'),
    );
    assert.ok(approve.includes("pruneDrafts("), "采纳后要清理残留");
    assert.ok(approve.includes("previewLocked = true"), "采纳后要锁预览");
    const reject = draftPanel.slice(
        draftPanel.indexOf('getElementById("cc-reject-draft")'),
        draftPanel.indexOf("fillSuggestedDraftRange();\n    renderCurrentDraft();"),
    );
    assert.ok(reject.includes("pruneDrafts("), "驳回后也要清理");
    assert.ok(reject.includes("previewLocked = false"), "驳回要解锁");
});

test("预览锁只在用户主动动作时解开", () => {
    assert.ok(
        /if \(previewLocked\) \{\s*return;/.test(draftPanel),
        "renderCurrentDraft 要先看锁",
    );
    assert.ok(
        draftPanel.includes("export function unlockDraftPreview"),
        "要能外部解锁",
    );
    const bind = draftPanel.slice(
        draftPanel.indexOf("export function bindDraftPanel"),
        draftPanel.indexOf('getElementById("cc-fill-next-range")'),
    );
    assert.ok(bind.includes("previewLocked = false"), "重开面板要解锁");
    assert.ok(
        /previewLocked = false;\s*preview\.textContent = t\("workspace\.generating"\)/.test(
            draftPanel,
        ),
        "点生成要解锁",
    );
});

test("换聊天时清掉上个聊天的扫描结果与草稿副本", () => {
    const changed = app.slice(
        app.indexOf("async function handleChatChanged"),
        app.indexOf("async function handleChatChanged") + 900,
    );
    assert.ok(changed.includes("dropScanResult()"), "要清扫描结果");
    assert.ok(changed.includes("dropOtherChatDrafts()"), "要清别的聊天草稿");
    assert.ok(changed.includes("unlockDraftPreview()"), "要解锁预览");
});

test("工作台的折叠组和草稿区之间要有间距", () => {
    assert.ok(
        panel.includes(
            '.cc-page[data-cc-page="workspace"]>.cc-group+.cc-card{margin-top:12px}',
        ),
        "桌面端缺相邻间距",
    );
    // 手机端不再单独收窄，跟桌面同为 12px
    const mobile = panel.slice(panel.indexOf("@media (max-width:720px)"));
    assert.ok(
        !mobile.includes(".cc-group+.cc-card{margin-top:10px}"),
        "手机端不该再有 10px 的例外间距",
    );
});

test("预览数据要带上 bodyRaw，已删除清单才渲染得出来", () => {
    assert.ok(
        filterUi.includes("bodyRaw,"),
        "buildPreviewData 的返回值里缺 bodyRaw",
    );
    assert.ok(
        filterUi.includes("collectRemovedSegments(data.bodyRaw"),
        "清单读取的字段名要和返回值一致",
    );
});

test("折叠条的竖条只给顶级卡和分组头，子级不画条", () => {
    assert.ok(panel.includes(".cc-group-name::before"), "分组头要有竖条");
    assert.ok(
        !/\.cc-group \.cc-card-head strong::before/.test(panel),
        "展开后的子级卡片不该再画竖条",
    );
    assert.ok(
        panel.includes("padding:10px 8px 10px 11px"),
        "子级标题左内边距要让文字落在竖条标题的同一列",
    );
});

test("段跳转的滚动监听在标记消失时一并摘掉", () => {
    const paint = segmentsPanel.slice(
        segmentsPanel.indexOf("function paintSegMarker"),
        segmentsPanel.indexOf("async function deleteSelectedSegment"),
    );
    const timerBlock = paint.slice(
        paint.indexOf("segMarkerTimer = setTimeout"),
        paint.indexOf("segMarkerTimer = setTimeout") + 320,
    );
    assert.ok(
        timerBlock.includes('removeEventListener("scroll", onScroll)'),
        "定时器里要移除滚动监听",
    );
});

test("新增文案中英齐全", () => {
    for (const key of [
        "workspace.scanIdle",
        "workspace.scanRefresh",
        "workspace.scanCollapse",
        "draft.stillPending",
    ]) {
        assert.ok(zh[key]?.length, `中文缺 ${key}`);
        assert.ok(en[key]?.length, `英文缺 ${key}`);
    }
    assert.equal(zh["workspace.scanRefresh"], "一键扫描");
    assert.equal(zh["workspace.scanCollapse"], "收起");
});

test("预览摘要行不可点时不留手型光标", () => {
    assert.ok(
        panel.includes(".cc-scan-preview:not([data-ready]){cursor:default}"),
        "空态不该是手型",
    );
});