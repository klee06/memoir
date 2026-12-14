/**
 * 内容过滤区：扫描最近 AI 楼层里的标签、一键导入、列表化管理。
 *
 * 数据源只有一个：#cc-summary-filter-fragments 这个 textarea。
 * 列表只是它的可视化编辑器，任何改动都回写 textarea 并触发原有的 change 保存链路，
 * 所以不新增任何设置字段，也不改存储结构。
 */
import { t } from "../i18n.js";
import { notify } from "../utils.js";
import { getChatMessages } from "../core/context.js";
import {
    applySummaryFilters,
    collectRemovedSegments,
    formatTagRule,
    scanTagsFromText,
} from "../services/summary-draft-service.js";

const TEXTAREA_ID = "cc-summary-filter-fragments";
const MAX_SCAN = 50;
const SEARCH_THRESHOLD = 15;

let lastScanText = "";

function el(id) {
    return document.getElementById(id);
}

function readRules() {
    const node = el(TEXTAREA_ID);
    if (!node) {
        return [];
    }
    return String(node.value || "")
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean);
}

function writeRules(rules) {
    const node = el(TEXTAREA_ID);
    if (!node) {
        return;
    }
    node.value = rules.join("\n");
    node.dispatchEvent(new Event("change", { bubbles: true }));
    renderRules();
}

/** 读扫描层数：下拉优先，选到「自定义」才读右边的数字框 */
function readScanCount() {
    const preset = el("cc-scan-preset");
    const input = el("cc-scan-count");
    const raw =
        preset && preset.value === "custom"
            ? input?.value
            : preset?.value ?? input?.value;
    const value = Number.parseInt(raw, 10);
    if (!Number.isFinite(value)) {
        return 1;
    }
    return Math.min(MAX_SCAN, Math.max(1, value));
}

/** 下拉与自定义框互相同步：选 1/3/5 就藏框并写入，选自定义就原地变成输入框 */
let lastPresetValue = "1";

function syncScanPreset(options = {}) {
    const preset = el("cc-scan-preset");
    const input = el("cc-scan-count");
    const custom = el("cc-scan-custom");
    if (!preset || !input) {
        return;
    }
    const isCustom = preset.value === "custom";
    preset.hidden = isCustom;
    input.hidden = !isCustom;
    if (custom) {
        custom.hidden = !isCustom;
    }

    if (isCustom) {
        if (!String(input.value || "").trim()) {
            input.value = "1";
        }
        if (options.focus) {
            try {
                input.focus({ preventScroll: true });
            } catch {
                input.focus();
            }
            input.select?.();
        }
    } else {
        lastPresetValue = preset.value;
        input.value = preset.value;
    }
}

/** 层数一改，已有的扫描结果就作废：不然改成 5 层还给你 1 层的结果 */
export function dropScanResult() {
    lastScanText = "";
    const box = el("cc-scan-result");
    if (box) {
        box.hidden = true;
        box.textContent = "";
        delete box.dataset.scanned;
    }
    const preview = el("cc-scan-preview-box");
    if (preview) {
        preview.hidden = true;
        preview.textContent = "";
        preview.classList.remove("is-danger");
        delete preview.dataset.ready;
    }
    setScanButtonState(false);
}

/** 从聊天末尾往前取最近 N 条 AI 楼层（跳过用户楼层和系统楼层） */
function collectAiMessages(count) {
    const messages = getChatMessages();
    const picked = [];
    for (let i = messages.length - 1; i >= 0 && picked.length < count; i -= 1) {
        const message = messages[i];
        if (!message || message.is_user) {
            continue;
        }
        if (message.is_system) {
            continue;
        }
        picked.push({ index: i, message });
    }
    return picked.reverse();
}

export function renderRules(options = {}) {
    const list = el("cc-rule-list");
    if (!list) {
        return;
    }
    const rules = readRules();

    const countEl = el("cc-filter-count");
    if (countEl) {
        countEl.textContent = rules.length
            ? t("workspace.ruleCount", { count: rules.length })
            : t("workspace.ruleNone");
    }
    const emptyEl = el("cc-rule-empty");
    if (emptyEl) {
        emptyEl.hidden = rules.length > 0;
    }
    const searchWrap = el("cc-rule-search-wrap");
    if (searchWrap) {
        searchWrap.hidden = rules.length <= SEARCH_THRESHOLD;
    }

    const keyword = String(el("cc-rule-search")?.value || "")
        .trim()
        .toLowerCase();
    const rows = rules.map((rule, index) => ({ rule, index }));
    const shown = keyword
        ? rows.filter((row) => row.rule.toLowerCase().includes(keyword))
        : rows;

    list.textContent = "";
    for (const row of shown) {
        const wrap = document.createElement("div");
        wrap.className = "cc-rule-row";

        const code = document.createElement("code");
        code.textContent = row.rule;

        const del = document.createElement("button");
        del.type = "button";
        del.className = "cc-rule-del";
        del.dataset.ruleIndex = String(row.index);
        del.title = t("workspace.ruleRemove");
        del.textContent = "×";

        wrap.append(code, del);
        list.appendChild(wrap);
    }

    // 规则一改，已显示的预览摘要要同步，否则数字会和弹窗对不上。
    // 已经收起来的不动它（不然收起后又自己冒出来），搜索也不重算。
    const previewBox = el("cc-scan-preview-box");
    if (
        options.recompute !== false &&
        previewBox?.dataset.ready &&
        !previewBox.hidden
    ) {
        previewScan();
    }
}

function formatNum(value) {
    return new Intl.NumberFormat().format(value);
}

function rangeLabel(picked) {
    const first = picked[0].index;
    const last = picked[picked.length - 1].index;
    return first === last ? `#${first}` : `#${first}–#${last}`;
}

/**
 * 预览用的两份文本：
 * - display* 带楼层标头，给人看
 * - body* 只拼正文，字数统计以它为准（和生成时读到的内容一致）
 */
function buildPreviewData() {
    const picked = collectAiMessages(readScanCount());
    if (!picked.length) {
        return null;
    }
    const bodyRaw = picked
        .map(({ message }) => String(message.mes || "").trim())
        .join("\n\n");
    const displayRaw = picked
        .map(
            ({ index, message }) =>
                `#${index} ${message.name || ""}\n${String(message.mes || "").trim()}`,
        )
        .join("\n\n");
    const rules = readRules();
    const bodyFiltered = applySummaryFilters(bodyRaw, rules);
    const displayFiltered = applySummaryFilters(displayRaw, rules);
    const before = bodyRaw.length;
    const after = bodyFiltered.length;
    return {
        picked,
        bodyRaw,
        displayRaw,
        displayFiltered,
        before,
        after,
        percent: before ? Math.max(0, Math.round((1 - after / before) * 100)) : 0,
        rules,
        range: rangeLabel(picked),
    };
}

/** 原地只留一行摘要，完整内容点开看 —— 不再截断 */
function previewScan() {
    const box = el("cc-scan-preview-box");
    if (!box) {
        return;
    }
    const data = buildPreviewData();
    box.hidden = false;
    box.textContent = "";
    box.classList.remove("is-danger");
    delete box.dataset.ready;

    if (!data) {
        box.textContent = t("workspace.scanNoAi");
        return;
    }

    const main = document.createElement("span");
    main.className = "cc-preview-main";
    main.textContent = data.rules.length
        ? t("workspace.previewSummary", {
              range: data.range,
              before: formatNum(data.before),
              after: formatNum(data.after),
              percent: data.percent,
          })
        : t("workspace.previewSummaryNoRules", {
              range: data.range,
              before: formatNum(data.before),
          });
    if (data.picked.length > 1) {
        main.title = t("workspace.previewSummaryFloors", {
            count: data.picked.length,
        });
    }

    const open = document.createElement("span");
    open.className = "cc-preview-open";
    open.textContent = `${t("workspace.previewOpen")} ›`;

    box.append(main, open);
    box.dataset.ready = "1";
    if (data.rules.length && data.percent >= 70) {
        box.classList.add("is-danger");
    }
}

function openPreviewDialog() {
    const data = buildPreviewData();
    if (!data) {
        notify("warning", t("workspace.scanNoAi"));
        return;
    }
    const modal = document.getElementById("cc-modal");
    if (!modal) {
        return;
    }
    // 每次打开都先清干净，避免旧弹窗残留把新的挡住
    modal
        .querySelectorAll("#cc-preview-overlay")
        .forEach((node) => node.remove());

    const overlay = document.createElement("div");
    overlay.className = "cc-fs-overlay";
    overlay.id = "cc-preview-overlay";

    const header = document.createElement("div");
    header.className = "cc-fs-header";
    const title = document.createElement("strong");
    title.textContent = t("workspace.previewTitle", { range: data.range });
    const actions = document.createElement("div");
    actions.className = "cc-fs-actions";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cc-btn cc-btn-sm";
    close.textContent = t("workspace.previewClose");
    actions.appendChild(close);
    header.append(title, actions);

    const body = document.createElement("div");
    body.className = "cc-preview-body";
    body.classList.toggle("is-empty", !data.displayFiltered);
    body.textContent = data.displayFiltered || t("workspace.previewEmpty");

    const removedBox = buildRemovedBox(data);

    const foot = document.createElement("div");
    foot.className = "cc-preview-foot";
    foot.textContent = data.rules.length
        ? t("workspace.previewFoot", { count: data.rules.length })
        : t("workspace.previewFootNoRules");

    close.addEventListener("click", () => overlay.remove());

    overlay.append(header, body);
    if (removedBox) {
        overlay.appendChild(removedBox);
    }
    overlay.appendChild(foot);
    modal.appendChild(overlay);
    body.scrollTop = 0;
}

/** 底部「已删除」清单：列标签、字数，点开看片段开头，不做全文 diff */
function buildRemovedBox(data) {
    if (!data.rules.length) {
        return null;
    }
    const removed = collectRemovedSegments(data.bodyRaw, data.rules);
    if (!removed.length) {
        return null;
    }

    const box = document.createElement("div");
    box.className = "cc-preview-removed";

    const totalChars = removed.reduce((sum, item) => sum + item.content.length, 0);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "cc-preview-removed-head";
    const headLabel = document.createElement("span");
    headLabel.textContent = t("workspace.previewRemovedHead", {
        count: removed.length,
        chars: formatNum(totalChars),
    });
    const chevron = document.createElement("i");
    chevron.className = "fa-solid fa-chevron-down";
    head.append(headLabel, chevron);

    const list = document.createElement("div");
    list.className = "cc-preview-removed-list";
    list.hidden = true;

    for (const item of removed) {
        const row = document.createElement("div");
        row.className = "cc-preview-removed-item";

        const tag = document.createElement("code");
        tag.textContent = item.tag;

        const size = document.createElement("span");
        size.className = "cc-preview-removed-size";
        size.textContent = t("workspace.previewRemovedChars", {
            chars: formatNum(item.content.length),
        });

        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "cc-preview-removed-toggle";
        toggle.textContent = t("workspace.previewRemovedShow");

        const snippet = document.createElement("div");
        snippet.className = "cc-preview-snippet";
        snippet.hidden = true;
        snippet.textContent =
            item.content.length > 240
                ? `${item.content.slice(0, 240)}…`
                : item.content;

        toggle.addEventListener("click", () => {
            snippet.hidden = !snippet.hidden;
            toggle.textContent = snippet.hidden
                ? t("workspace.previewRemovedShow")
                : t("workspace.previewRemovedHide");
        });

        row.append(tag, size, toggle, snippet);
        list.appendChild(row);
    }

    head.addEventListener("click", () => {
        list.hidden = !list.hidden;
        head.classList.toggle("is-open", !list.hidden);
    });

    box.append(head, list);
    return box;
}

/**
 * 按显示宽度截断：汉字算 2、其余算 1。
 * budget=10 就是「5 个汉字」或「10 个字符」，两边都不憋屈。
 */
function clipTag(text, budget = 10) {
    const raw = String(text || "");
    let used = 0;
    let out = "";
    for (const ch of raw) {
        const wide = /[\u2e80-\u9fff\uff00-\uffef\u3000-\u303f]/.test(ch);
        const width = wide ? 2 : 1;
        if (used + width > budget) {
            return { short: out, clipped: true };
        }
        used += width;
        out += ch;
    }
    return { short: out, clipped: false };
}

function tagChip(tag, checked, kind) {
    const label = document.createElement("label");
    label.className = `cc-tag is-${kind}`;

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.dataset.scanTag = tag.tag;

    // 没有闭合标签就按配对删不掉，直接禁掉，别让人白勾
    if (!tag.paired) {
        input.disabled = true;
        input.checked = false;
        label.classList.add("is-blocked");
        label.title = t("workspace.scanUnpaired");
    }

    // 包住的内容超过一半，说明它可能就是正文外壳，标红提醒但不禁用
    const risky = tag.paired && tag.percent >= 0.5;
    if (risky) {
        label.classList.add("is-risky");
        label.title = t("workspace.scanRisky", {
            percent: Math.round(tag.percent * 100),
        });
    }

    const code = document.createElement("code");
    if (kind === "comment") {
        const head = String(tag.head || "");
        if (!head) {
            code.textContent = "<!-- -->";
        } else {
            const { short, clipped } = clipTag(head, 10);
            code.appendChild(document.createTextNode("<!--"));
            code.appendChild(document.createTextNode(short));
            if (clipped) {
                // 省略号单独做成按钮：点开看完整块首，再点收起
                const more = document.createElement("button");
                more.type = "button";
                more.className = "cc-tag-more";
                more.textContent = "⋯";
                more.setAttribute("aria-expanded", "false");
                more.setAttribute("aria-label", t("workspace.scanTagMore"));
                more.addEventListener("click", (event) => {
                    // 点在 label 里，不拦住就会顺手把勾选切了
                    event.preventDefault();
                    event.stopPropagation();
                    const open = label.classList.toggle("is-open");
                    more.setAttribute("aria-expanded", String(open));
                });
                code.appendChild(more);
            }
            code.appendChild(document.createTextNode("-->"));
        }
    } else {
        code.textContent = `<${tag.tag}>`;
    }

    const count = document.createElement("span");
    count.className = "cc-tag-count";
    count.textContent = `×${tag.count}`;

    label.append(input, code, count);

    if (kind === "comment") {
        const full = document.createElement("div");
        full.className = "cc-tag-full";
        const sample = String(tag.sample || tag.head || "").trim();
        full.textContent = sample ? `<!--${sample}-->` : tag.tag;
        label.appendChild(full);
    }

    if (risky) {
        const percent = document.createElement("span");
        percent.className = "cc-tag-pct";
        percent.textContent = `${Math.round(tag.percent * 100)}%`;
        label.appendChild(percent);
    }

    return label;
}

function groupBlock(title, items, checked, kind, options = {}) {
    const group = document.createElement("div");
    group.className = "cc-scan-group";

    const head = document.createElement("div");
    head.className = "cc-scan-group-head";

    const name = document.createElement("span");
    name.textContent = `${title} · ${items.length}`;
    head.appendChild(name);

    if (options.showCheckAll) {
        const all = document.createElement("button");
        all.type = "button";
        all.className = "cc-pill";
        all.dataset.scanCheckAll = kind;
        all.setAttribute("aria-pressed", "false");
        all.textContent = t("workspace.scanCheckAll");
        head.appendChild(all);
    }

    const list = document.createElement("div");
    list.className = "cc-scan-list";
    if (!options.collapsed) {
        for (const item of items) {
            list.appendChild(tagChip(item, checked, kind));
        }
    }

    group.append(head, list);
    return group;
}

function renderScanResult(tags) {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    box.textContent = "";
    box.hidden = false;

    // 顶部只留一个重新扫描入口：读了几层在上面控件里已经写着，不重复
    const meta = document.createElement("div");
    meta.className = "cc-scan-meta";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "cc-scan-refresh";
    refresh.id = "cc-scan-refresh";
    refresh.textContent = t("workspace.scanRefresh");
    refresh.addEventListener("click", () => runScan());
    meta.appendChild(refresh);
    box.appendChild(meta);

    if (!tags.length) {
        const empty = document.createElement("div");
        empty.className = "cc-scan-empty";
        empty.textContent = t("workspace.scanEmpty");
        box.appendChild(empty);
        return;
    }

    const comments = tags.filter((item) => item.kind === "comment");
    const suggest = tags.filter((item) => item.kind === "suggest");
    const others = tags.filter((item) => item.kind === "other");
    const layouts = tags.filter((item) => item.kind === "layout");

    // 注释块默认一个都不勾：状态/时间那类提示留下来对总结有用
    if (comments.length) {
        box.appendChild(
            groupBlock(
                t("workspace.scanComments"),
                comments,
                false,
                "comment",
                { showCheckAll: true },
            ),
        );
    }
    if (suggest.length) {
        box.appendChild(
            groupBlock(
                t("workspace.scanSuggest"),
                suggest,
                true,
                "suggest",
                { showCheckAll: true },
            ),
        );
    }
    if (others.length) {
        box.appendChild(
            groupBlock(t("workspace.scanOthers"), others, false, "other", {
                showCheckAll: true,
            }),
        );
    }
    if (layouts.length) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "cc-pill";
        toggle.style.marginTop = "10px";
        toggle.textContent = t("workspace.scanLayoutShow", {
            count: layouts.length,
        });
        toggle.addEventListener("click", () => {
            const block = groupBlock(
                t("workspace.scanLayout"),
                layouts,
                false,
                "layout",
                {},
            );
            toggle.replaceWith(block);
        });
        box.appendChild(toggle);
    }

    const actions = document.createElement("div");
    actions.className = "cc-actions";

    const impact = document.createElement("div");
    impact.className = "cc-scan-impact";
    impact.id = "cc-scan-impact";
    box.appendChild(impact);

    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.className = "cc-btn cc-btn-sm";
    importBtn.id = "cc-scan-import-btn";
    importBtn.textContent = t("workspace.scanImport");
    actions.appendChild(importBtn);
    box.appendChild(actions);

    updateScanImpact();
}

/** 勾选变化时实时估算：这样过滤下来会删掉多少、还能剩下多少 */
function updateScanImpact() {
    const box = el("cc-scan-result");
    const impact = el("cc-scan-impact");
    if (!box || !impact) {
        return;
    }
    impact.classList.remove("is-danger");
    const rules = Array.from(
        box.querySelectorAll("input[data-scan-tag]:checked"),
    )
        .map((input) => formatTagRule(input.dataset.scanTag))
        .filter(Boolean);

    if (!rules.length) {
        impact.textContent = t("workspace.scanImpactNone");
        return;
    }

    const before = lastScanText.length;
    const after = applySummaryFilters(lastScanText, rules).length;
    const removed = before
        ? Math.max(0, Math.round((1 - after / before) * 100))
        : 0;
    impact.textContent = t("workspace.scanImpact", {
        removed,
        left: after,
    });
    if (removed >= 70) {
        impact.classList.add("is-danger");
    }
}

/** 按钮文案跟着结果区的开合走：收起时是「扫描标签」，展开时是「收起」 */
function setScanButtonState(open) {
    const btn = el("cc-scan-run");
    if (btn) {
        btn.textContent = open
            ? t("workspace.scanCollapse")
            : t("workspace.scanRun");
    }
}

/** 还没扫过就展开时的占位：把「一键扫描」直接摆在眼前，别让人找不到入口 */
function renderScanIdle() {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    box.textContent = "";
    box.hidden = false;

    const empty = document.createElement("div");
    empty.className = "cc-scan-empty cc-scan-idle";

    const text = document.createElement("div");
    text.textContent = t("workspace.scanIdle");

    const run = document.createElement("button");
    run.type = "button";
    run.className = "cc-btn cc-btn-sm cc-btn-accent";
    run.textContent = t("workspace.scanRefresh");
    run.addEventListener("click", () => runScan());

    empty.append(text, run);
    box.appendChild(empty);
}

/**
 * 「扫描标签」只负责开合结果，永远不扫描。
 * 真扫描只在「一键扫描」里发生，所以这里不会产生任何计算。
 */
function toggleScanResult() {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    const preview = el("cc-scan-preview-box");

    if (!box.hidden) {
        box.hidden = true;
        // 摘要行是扫描产物，跟着一起收
        if (preview) {
            preview.hidden = true;
        }
        setScanButtonState(false);
        return;
    }

    box.hidden = false;
    setScanButtonState(true);
    if (box.dataset.scanned === "1") {
        if (preview && preview.dataset.ready) {
            preview.hidden = false;
        }
        return;
    }
    renderScanIdle();
    if (preview) {
        preview.hidden = true;
    }
}

/** 唯一的扫描入口：扫完自动展开结果，并同步刷新预览摘要 */
function runScan() {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }

    const picked = collectAiMessages(readScanCount());
    box.hidden = false;
    setScanButtonState(true);

    if (!picked.length) {
        lastScanText = "";
        box.dataset.scanned = "1";
        box.textContent = "";
        const empty = document.createElement("div");
        empty.className = "cc-scan-empty";
        empty.textContent = t("workspace.scanNoAi");
        box.appendChild(empty);
        const preview = el("cc-scan-preview-box");
        if (preview) {
            preview.hidden = true;
        }
        return;
    }

    const text = picked
        .map(({ message }) => String(message.mes || ""))
        .join("\n");
    lastScanText = text;
    box.dataset.scanned = "1";
    renderScanResult(scanTagsFromText(text));
    previewScan();
}

function importSelected() {
    const box = el("cc-scan-result");
    const inputs = box
        ? Array.from(box.querySelectorAll("input[data-scan-tag]")).filter(
              (input) => input.checked,
          )
        : [];
    if (!inputs.length) {
        notify("warning", t("workspace.scanNothingSelected"));
        return;
    }

    const rules = readRules();
    const seen = new Set(rules.map((rule) => rule.toLowerCase()));
    let added = 0;
    let existed = 0;
    for (const input of inputs) {
        const rule = formatTagRule(input.dataset.scanTag);
        if (!rule) {
            continue;
        }
        if (seen.has(rule.toLowerCase())) {
            existed += 1;
            continue;
        }
        seen.add(rule.toLowerCase());
        rules.push(rule);
        added += 1;
    }

    if (!added) {
        notify("warning", t("workspace.scanAllExisted"));
        return;
    }
    writeRules(rules);
    const suffix = existed
        ? ` ${t("workspace.scanExisted", { count: existed })}`
        : "";
    notify("success", `${t("workspace.scanImported", { count: added })}${suffix}`);
}

function toggleCheckAll(kind) {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    const items = Array.from(
        box.querySelectorAll(
            `.cc-tag.is-${kind} input[data-scan-tag]:not(:disabled)`,
        ),
    );
    if (!items.length) {
        return;
    }
    const next = !items.every((input) => input.checked);
    items.forEach((input) => {
        input.checked = next;
    });
    box.querySelectorAll(`[data-scan-check-all="${kind}"]`).forEach((btn) => {
        btn.setAttribute("aria-pressed", String(next));
    });
}

export function refreshFilterRules() {
    renderRules();
    syncScanPreset();
}

export function bindFilterRulesUi() {
    if (!el("cc-filter-card")) {
        return;
    }

    el("cc-scan-preset")?.addEventListener("change", () => {
        syncScanPreset({ focus: true });
        dropScanResult();
    });
    el("cc-scan-back")?.addEventListener("click", () => {
        const preset = el("cc-scan-preset");
        if (!preset) {
            return;
        }
        preset.value = lastPresetValue;
        syncScanPreset();
        dropScanResult();
    });
    el("cc-scan-count")?.addEventListener("change", () => {
        dropScanResult();
    });
    el("cc-scan-preview")?.addEventListener("click", () => {
        // 按钮直接开弹窗：只出摘要不开窗会让「再点一次」看起来失灵
        previewScan();
        if (el("cc-scan-preview-box")?.dataset.ready) {
            openPreviewDialog();
        }
    });
    el("cc-scan-preview-box")?.addEventListener("click", () => {
        if (el("cc-scan-preview-box")?.dataset.ready) {
            openPreviewDialog();
        }
    });
    el("cc-scan-preview-box")?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") {
            return;
        }
        if (!el("cc-scan-preview-box")?.dataset.ready) {
            return;
        }
        event.preventDefault();
        openPreviewDialog();
    });
    el("cc-scan-run")?.addEventListener("click", toggleScanResult);

    el("cc-scan-result")?.addEventListener("click", (event) => {
        const checkAll = event.target.closest("[data-scan-check-all]");
        if (checkAll) {
            toggleCheckAll(checkAll.dataset.scanCheckAll);
            updateScanImpact();
            return;
        }
        if (event.target.closest("#cc-scan-import-btn")) {
            importSelected();
        }
    });
    el("cc-scan-result")?.addEventListener("change", (event) => {
        if (event.target.closest("input[data-scan-tag]")) {
            updateScanImpact();
        }
    });

    el("cc-rule-list")?.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-rule-index]");
        if (!btn) {
            return;
        }
        const index = Number(btn.dataset.ruleIndex);
        const rules = readRules();
        if (!Number.isInteger(index) || index < 0 || index >= rules.length) {
            return;
        }
        rules.splice(index, 1);
        writeRules(rules);
        notify("success", t("workspace.ruleRemoved"));
    });

    el("cc-rule-search")?.addEventListener("input", () =>
        renderRules({ recompute: false }),
    );
    el(TEXTAREA_ID)?.addEventListener("change", () => renderRules());

    refreshFilterRules();
}