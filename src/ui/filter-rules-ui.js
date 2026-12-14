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

function readScanCount() {
    const input = el("cc-scan-count");
    const value = Number.parseInt(input?.value, 10);
    if (!Number.isFinite(value)) {
        return 1;
    }
    return Math.min(MAX_SCAN, Math.max(1, value));
}

function syncQuickPills() {
    const current = String(readScanCount());
    document
        .querySelectorAll("#cc-scan-quick [data-scan-quick]")
        .forEach((btn) => {
            btn.setAttribute(
                "aria-pressed",
                String(btn.dataset.scanQuick === current),
            );
        });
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

export function renderRules() {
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

    // 规则一改，已生成的预览摘要要同步，否则数字会和弹窗对不上
    if (el("cc-scan-preview-box")?.dataset.ready) {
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
    modal.querySelector("#cc-preview-overlay")?.remove();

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

    const tabs = document.createElement("div");
    tabs.className = "cc-preview-tabs";
    const tabFiltered = document.createElement("button");
    tabFiltered.type = "button";
    tabFiltered.className = "cc-preview-tab is-active";
    tabFiltered.dataset.ccPreviewTab = "filtered";
    tabFiltered.textContent = t("workspace.previewTabFiltered");
    const tabRaw = document.createElement("button");
    tabRaw.type = "button";
    tabRaw.className = "cc-preview-tab";
    tabRaw.dataset.ccPreviewTab = "raw";
    tabRaw.textContent = t("workspace.previewTabRaw");
    tabs.append(tabFiltered, tabRaw);

    const body = document.createElement("div");
    body.className = "cc-preview-body";

    const foot = document.createElement("div");
    foot.className = "cc-preview-foot";
    foot.textContent = data.rules.length
        ? t("workspace.previewFoot", { count: data.rules.length })
        : t("workspace.previewFootNoRules");

    const paint = (mode) => {
        const text = mode === "raw" ? data.displayRaw : data.displayFiltered;
        body.classList.toggle("is-empty", !text);
        body.textContent = text || t("workspace.previewEmpty");
        body.scrollTop = 0;
        tabFiltered.classList.toggle("is-active", mode !== "raw");
        tabRaw.classList.toggle("is-active", mode === "raw");
    };

    tabs.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-cc-preview-tab]");
        if (!btn) {
            return;
        }
        paint(btn.dataset.ccPreviewTab);
    });
    close.addEventListener("click", () => overlay.remove());

    overlay.append(header, tabs, body, foot);
    modal.appendChild(overlay);
    paint("filtered");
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
    code.textContent = `<${tag.tag}>`;

    const count = document.createElement("span");
    count.className = "cc-tag-count";
    count.textContent = `×${tag.count}`;

    label.append(input, code, count);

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

function renderScanResult(tags, floorCount) {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    box.textContent = "";
    box.hidden = false;

    if (!tags.length) {
        const empty = document.createElement("div");
        empty.className = "cc-scan-empty";
        empty.textContent = t("workspace.scanEmpty");
        box.appendChild(empty);
        return;
    }

    const hint = document.createElement("div");
    hint.className = "cc-hint";
    hint.textContent = t("workspace.scanBasedOn", { count: floorCount });
    box.appendChild(hint);

    const suggest = tags.filter((item) => item.kind === "suggest");
    const others = tags.filter((item) => item.kind === "other");
    const layouts = tags.filter((item) => item.kind === "layout");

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

function runScan() {
    const box = el("cc-scan-result");
    if (!box) {
        return;
    }
    const picked = collectAiMessages(readScanCount());
    if (!picked.length) {
        box.hidden = false;
        box.textContent = t("workspace.scanNoAi");
        return;
    }
    const text = picked
        .map(({ message }) => String(message.mes || ""))
        .join("\n");
    lastScanText = text;
    renderScanResult(scanTagsFromText(text), picked.length);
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
    syncQuickPills();
}

export function bindFilterRulesUi() {
    if (!el("cc-filter-card")) {
        return;
    }

    el("cc-scan-quick")?.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-scan-quick]");
        if (!btn) {
            return;
        }
        const input = el("cc-scan-count");
        if (input) {
            input.value = btn.dataset.scanQuick;
        }
        syncQuickPills();
    });
    el("cc-scan-count")?.addEventListener("input", syncQuickPills);
    el("cc-scan-preview")?.addEventListener("click", previewScan);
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
    el("cc-scan-run")?.addEventListener("click", runScan);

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

    el("cc-rule-search")?.addEventListener("input", renderRules);
    el(TEXTAREA_ID)?.addEventListener("change", renderRules);

    refreshFilterRules();
}