import { getCurrentChatKey } from "../core/context.js";
import { t } from "../i18n.js";
import { getSettings, updateSettings } from "../state/settings-store.js";
import { notify, setToastTheme } from "../utils.js";
import {
    getRequestLog,
    clearRequestLog,
    formatRequestLog,
    hasMultipleChats,
    requestKindLabel,
    currentChatLabel,
    MAX_ENTRIES as REQUEST_LOG_MAX,
} from "../services/request-log-service.js";
import {
    getConsoleLog,
    consoleStats,
    clearConsoleLog,
    formatConsoleTime,
    formatDiagnostics,
    groupConsoleEntries,
} from "../services/console-log-service.js";
import { VERSION } from "../version.js";
import { bindFilterRulesUi } from "./filter-rules-ui.js";

const ID = {
    trigger: "cc-trigger",
    overlay: "cc-overlay",
    modal: "cc-modal",
    close: "cc-modal-close",
    style: "cc-panel-injected-style",
};

const THEMES = {
    chestnut: {
        bg: "#f5efe6",
        surface: "#ede4d8",
        fieldBg: "#faf6f0",
        border: "#cdb9a4",
        text: "#3d2e22",
        dim: "#8a7663",
        accent: "#b8814a",
        accentSoft: "rgba(184,129,74,.16)",
    },
    auto: {
        bg: "var(--SmartThemeBlurTintColor, #182028)",
        surface: "var(--SmartThemeBlurTintColor, #232d39)",
        fieldBg: "var(--SmartThemeChatTintColor, #121920)",
        border: "var(--SmartThemeBorderColor, #435366)",
        text: "var(--SmartThemeBodyColor, #eef3f7)",
        dim: "var(--SmartThemeEmColor, #9eb0c3)",
        accent: "var(--SmartThemeQuoteColor, #e4b35d)",
        accentSoft:
            "color-mix(in srgb, var(--SmartThemeQuoteColor, #e4b35d) 16%, transparent)",
    },
    ocean: {
        bg: "#0d1721",
        surface: "#152534",
        fieldBg: "#0a1219",
        border: "#3f607f",
        text: "#edf6ff",
        dim: "#86a3c0",
        accent: "#69b8ff",
        accentSoft: "rgba(105,184,255,.16)",
    },
    frost: {
        bg: "#d8e6ef",
        surface: "#e5f0f6",
        fieldBg: "#f2faff",
        border: "#a8c0cf",
        text: "#1f3341",
        dim: "#617b8d",
        accent: "#5d9fd6",
        accentSoft: "rgba(93,159,214,.16)",
    },
    // 苹果主题：果肉铺面积（bg/surface/field 三层奶白），果皮只点重点（accent）。
    // accent 同时承担填充与文字两种角色，所以取的是"既能做底也能当字"的中深档。
    candyPink: {
        labelKey: "theme.candyPink",
        bg: "#fbf0ef",
        surface: "#fffbfa",
        fieldBg: "#ffffff",
        border: "#efd3d2",
        text: "#3d2a2e",
        dim: "#96797e",
        accent: "#b85a72",
        accentSoft: "rgba(184,90,114,.12)",
    },
    candyCaramel: {
        labelKey: "theme.candyCaramel",
        bg: "#f7eee2",
        surface: "#fffcf5",
        fieldBg: "#ffffff",
        border: "#e6d2bc",
        text: "#3b2c22",
        dim: "#8f7a66",
        accent: "#b4633a",
        accentSoft: "rgba(180,99,58,.12)",
    },
    candyGreen: {
        labelKey: "theme.candyGreen",
        bg: "#eff5ea",
        surface: "#fcfefa",
        fieldBg: "#ffffff",
        border: "#d3e3c8",
        text: "#2f3a2a",
        dim: "#7c8c74",
        accent: "#6e9e5c",
        accentSoft: "rgba(110,158,92,.13)",
    },
};

let triggerVisible = true;
let currentThemeId = "auto";

/* ===== Public ===== */
export function buildAndMountPanel() {
    if (document.getElementById(ID.trigger)) return;
    currentThemeId = getSettings().themeId || "auto";
    injectStyles();
    const btn = document.createElement("div");
    btn.id = ID.trigger;
    btn.className = "cc-trigger";
    btn.innerHTML = `<div class="cc-trigger-core"><i class="fa-solid fa-box-archive"></i></div>`;
    document.body.appendChild(btn);
    positionTrigger(btn, { force: true });
    // 手机端进页面后布局/地址栏还在变，稍后再校准一次（拖动过就不动）
    setTimeout(() => positionTrigger(btn), 600);
    makeDraggable(btn, () => openPanel());
    const ov = document.createElement("dialog");
    ov.id = ID.overlay;
    ov.className = "cc-overlay";
    ov.innerHTML = modalHtml();
    document.body.appendChild(ov);
    const reposition = () => positionTrigger(btn);
    globalThis.addEventListener?.("resize", reposition);
    globalThis.addEventListener?.("orientationchange", reposition);
    // 手机浏览器地址栏收起/键盘弹出会改视口高度，这里跟着重新算
    globalThis.visualViewport?.addEventListener?.("resize", reposition);
    globalThis.visualViewport?.addEventListener?.("scroll", reposition);
    bindPanelChrome();
    applyTheme(currentThemeId);
    enhanceAllTextareas();
}
export function openPanel() {
    const o = document.getElementById(ID.overlay);
    if (!o) return;
    if (typeof o.showModal === "function") {
        if (o.open) return;
        try {
            o.showModal();
            o.classList.remove("cc-dialog-fallback");
            return;
        } catch (_) {
            // Fall through to non-modal open for older/hostile webviews.
        }
    }
    o.classList.add("cc-dialog-fallback");
    o.setAttribute("open", "");
}
export function closePanel() {
    const o = document.getElementById(ID.overlay);
    if (!o) return;
    o.classList.remove("cc-dialog-fallback");
    if (typeof o.close === "function" && o.open) {
        o.close();
        return;
    }
    o.removeAttribute("open");
}
export function togglePanel() {
    openPanel();
}
export function openPanelPage(page) {
    if (!["workspace", "summary", "settings"].includes(page)) return;
    openPanel();
    document.querySelector(`.cc-tab[data-cc-tab="${page}"]`)?.click();
}
export function setTriggerVisible(v) {
    triggerVisible = v;
    const e = document.getElementById(ID.trigger);
    if (e) e.style.display = v ? "flex" : "none";
}

/* ===== Theme ===== */

/**
 * 把 `var(--x, fallback)` 解析成实色。
 *
 * 自定义属性不接受 var 替换，`getPropertyValue("--cc-bg")` 原样返回 `var(...)`，
 * 所以只能拉一个探针元素真的让浏览器算一次。只对 auto 那套需要，其余主题是字面量。
 */
function resolveCssColor(host, value) {
    if (!value || !String(value).includes("var(")) return value;
    const probe = document.createElement("span");
    probe.style.cssText = `position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;pointer-events:none;color:${value}`;
    host.appendChild(probe);
    const resolved = globalThis.getComputedStyle?.(probe)?.color || "";
    probe.remove();
    return resolved || value;
}

function applyTheme(id) {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    // 主题被删掉（旧版本用过 slate 之类）就静默回落到 auto 并写回设置，
    // 否则每次加载都拿一个不存在的 id 空转一次。
    const wanted = THEMES[id] ? id : "auto";
    if (wanted !== id) {
        try {
            updateSettings({ themeId: wanted });
        } catch {
            /* 写不进去也只影响这一屏，不打断渲染 */
        }
    }
    const trigger = document.getElementById(ID.trigger);
    currentThemeId = wanted;
    const p = THEMES[wanted];
    if (!p) {
        modal.removeAttribute("style");
        setToastTheme(null);
        if (trigger) {
            trigger.style.removeProperty("background");
            trigger.style.removeProperty("border-color");
            trigger.style.removeProperty("color");
            trigger.style.removeProperty("box-shadow");
        }
    } else {
        const vars = {
            "--cc-bg": p.bg,
            "--cc-surface": p.surface,
            "--cc-field": p.fieldBg,
            "--cc-border": p.border,
            "--cc-text": p.text,
            "--cc-dim": p.dim,
            "--cc-accent": p.accent,
            "--cc-accent-soft": p.accentSoft,
        };
        Object.entries(vars).forEach(([k, v]) => modal.style.setProperty(k, v));
        // 提示条跟着面板走：用同一组配色，且必须是解析后的实色——
        // toast 不在 modal 里，拿不到 --cc-*，auto 那套还带着 var()。
        setToastTheme({
            bg: resolveCssColor(modal, p.bg),
            surface: resolveCssColor(modal, p.surface),
            border: resolveCssColor(modal, p.border),
            text: resolveCssColor(modal, p.text),
            // auto 跟着酒馆走：用户换酒馆主题不会触发 applyTheme，只在这里算一次
            // 的话提示条会一直停在旧配色。把原始 var() 一并交给 utils，出条时现算。
            auto: wanted === "auto",
            raw: { bg: p.bg, surface: p.surface, border: p.border, text: p.text },
        });
        if (trigger) {
            trigger.style.background = p.bg;
            trigger.style.borderColor = p.border;
            trigger.style.color = p.text;
            trigger.style.boxShadow = `0 6px 20px rgba(0,0,0,.35)`;
        }
    }
    document
        .querySelectorAll(".cc-theme-btn")
        .forEach((b) => b.classList.toggle("active", b.dataset.theme === id));
}

/* ===== HTML ===== */
function modalHtml() {
    return `<div id="${ID.modal}" class="cc-modal">
        <div class="cc-header"><div class="cc-title"><strong>${t("extensionName")}</strong><span>${t("workspace.desc")}</span></div><button id="${ID.close}" class="cc-close-btn">×</button></div>
        <nav class="cc-tabs"><button class="cc-tab active" data-cc-tab="workspace">${t("workspace.title")}</button><button class="cc-tab" data-cc-tab="summary">${t("segments.title")}</button><button class="cc-tab" data-cc-tab="settings">${t("settings.title")}</button></nav>
        <div class="cc-body">${workspacePage()}${summaryPage()}${settingsPage()}</div></div>`;
}
function workspacePage() {
    return `<section class="cc-page active" data-cc-page="workspace">
    <div class="cc-card cc-dash" id="cc-automation-status" aria-live="polite">
        <div class="cc-dash-head">
            <div class="cc-dash-title"><strong>${t("automation.workbenchTitle")}</strong><span id="cc-automation-state" class="cc-dash-badge"></span></div>
            <span id="cc-automation-chip" class="cc-dash-chip"></span>
        </div>
        <div class="cc-dash-next-row"><div id="cc-automation-next" class="cc-dash-next"></div><span id="cc-automation-progress-note" class="cc-dash-total"></span></div>
        <div class="cc-dash-meter"><div class="cc-dash-bar"><i id="cc-automation-progress"></i></div></div>
        <div id="cc-automation-reason" class="cc-hint"></div>
        <div class="cc-actions"><button id="cc-automation-pause" class="cc-btn">${t("automation.pause")}</button><button id="cc-automation-resume" class="cc-btn">${t("automation.resume")}</button><button id="cc-automation-recover" class="cc-btn">${t("automation.recover")}</button><button id="cc-automation-undo" class="cc-btn">${t("automation.undo")}</button></div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed cc-filter" id="cc-filter-card">
        <div class="cc-card-head cc-collapse-toggle">
            <strong>${t("workspace.filterFragments")}</strong>
            <span class="cc-filter-head-right"><span class="cc-dash-chip" id="cc-filter-count"></span><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></span>
        </div>
        <div class="cc-collapse-body">
            <div class="cc-hint">${t("workspace.filterOnlyTagsHint")}</div>
            <div class="cc-scan">
                <div class="cc-scan-head">
                    <div class="cc-scan-range">
                        <span>${t("workspace.scanRangePrefix")}</span>
                        <select id="cc-scan-preset" class="cc-input cc-scan-preset" aria-label="${t("workspace.scanRange")}">
                            <option value="1">1</option>
                            <option value="3">3</option>
                            <option value="5">5</option>
                            <option value="custom">${t("workspace.scanCustom")}</option>
                        </select>
                        <span class="cc-scan-custom" id="cc-scan-custom" hidden>
                            <input id="cc-scan-count" class="cc-input cc-scan-count" type="number" min="1" max="50" step="1" value="1" aria-label="${t("workspace.scanRange")}">
                            <button type="button" id="cc-scan-back" class="cc-scan-back" aria-label="${t("workspace.scanBack")}"><i class="fa-solid fa-chevron-down"></i></button>
                        </span>
                        <span>${t("workspace.scanRangeSuffix")}</span>
                    </div>
                    <div class="cc-scan-actions"><button id="cc-scan-preview" class="cc-btn cc-btn-sm" type="button">${t("workspace.scanPreview")}</button><button id="cc-scan-run" class="cc-btn cc-btn-sm" type="button">${t("workspace.scanRun")}</button></div>
                </div>
                <div id="cc-scan-preview-box" class="cc-scan-preview" role="button" tabindex="0" hidden></div>
                <div id="cc-scan-result" hidden></div>
            </div>
            <div class="cc-rule-search" id="cc-rule-search-wrap" hidden><input id="cc-rule-search" class="cc-input" type="search" placeholder="${t("workspace.ruleSearch")}"></div>
            <div class="cc-rule-list" id="cc-rule-list"></div>
            <div class="cc-hint" id="cc-rule-empty" hidden>${t("workspace.ruleEmpty")}</div>
            <details class="cc-manual"><summary>${t("workspace.ruleManual")}</summary><textarea id="cc-summary-filter-fragments" class="cc-textarea" rows="3" placeholder="${t("workspace.filterFragmentsPlaceholder")}"></textarea></details>
        </div>
    </div>
    <div class="cc-group cc-group-collapsed" data-cc-group="manual">
        <button type="button" class="cc-group-head" aria-expanded="false"><span class="cc-group-name">${t("workspace.manualGroup")}</span><i class="fa-solid fa-chevron-down cc-group-chevron"></i></button>
        <div class="cc-group-body">
    <div class="cc-card"><div class="cc-g3">
        <label class="cc-field"><span>${t("workspace.rangeStart")}</span><input id="cc-range-start" class="cc-input" type="number" min="1" step="1"></label>
        <label class="cc-field"><span>${t("workspace.rangeEnd")}</span><input id="cc-range-end" class="cc-input" type="number" min="1" step="1"></label>
        <label class="cc-field"><span>${t("workspace.defaultRangeSize")}</span><input id="cc-default-range-size" class="cc-input" type="number" min="1" max="200" step="1"></label>
    </div><div class="cc-hint">${t("workspace.rangeHint")}</div></div>
    <div class="cc-actions"><button id="cc-fill-next-range" class="cc-btn">${t("workspace.fillRange")}</button><button id="cc-generate-draft" class="cc-btn">${t("workspace.generateDraft")}</button><button id="cc-save-settings" class="cc-btn">${t("workspace.saveSettings")}</button></div>
        </div>
    </div>
    <div class="cc-actions cc-review-actions" id="cc-review-actions" hidden>
        <button id="cc-approve-draft" class="cc-btn">${t("workspace.approveDraft")}</button>
        <button id="cc-reject-draft" class="cc-btn">${t("workspace.rejectDraft")}</button>
    </div>
    <div class="cc-card cc-pre" id="cc-draft-preview">${t("workspace.noDraft")}</div>
</section>`;
}
function summaryPage() {
    return `<section class="cc-page" data-cc-page="summary">
    <div id="cc-status-box" class="cc-card"></div>
    <div id="cc-inject-status" class="cc-inject-status" hidden></div>
    <div id="cc-segment-list">${t("segments.empty")}</div>
</section>`;
}
function settingsPage() {
    const tb = Object.keys(THEMES)
        .map((id) => {
            const p = THEMES[id];
            const label =
                (p?.labelKey && t(p.labelKey)) ||
                p?.label ||
                (id === "auto" ? "Auto" : id[0].toUpperCase() + id.slice(1));
            // 三段色带：果肉面 → 底色 → 强调色。只给 surface→bg 的渐变会让
            // 三款苹果看起来一模一样（底都是奶白），必须把 accent 露出来。
            const sw = p
                ? `background:linear-gradient(180deg,${p.surface} 0 34%,${p.bg} 34% 67%,${p.accent} 67% 100%);border:1px solid ${p.border};`
                : `background:transparent;border:1px dashed currentColor;`;
            return `<button class="cc-theme-btn${currentThemeId === id ? " active" : ""}" data-theme="${id}"><span class="cc-theme-swatch" style="${sw}"></span><span class="cc-theme-label">${label}</span></button>`;
        })
        .join("");
    return `<section class="cc-page" data-cc-page="settings">
    <div class="cc-card cc-collapsible" id="cc-automation-settings">
        <div class="cc-card-head cc-automation-heading">
            <div class="cc-automation-title"><strong>${t("automation.settingsTitle")}</strong><button type="button" id="cc-automation-help" class="cc-btn cc-btn-sm" aria-haspopup="dialog">${t("automation.help.button")}</button></div>
            <button type="button" id="cc-automation-toggle" class="cc-collapse-toggle" aria-label="${t("automation.toggleLabel")}" aria-expanded="true" aria-controls="cc-automation-body"><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></button>
        </div>
        <div class="cc-collapse-body" id="cc-automation-body">
            <div class="cc-hint">${t("automation.scope")}</div>
            <label class="cc-field"><span>${t("automation.mode")}</span><select id="cc-automation-mode" class="cc-input"><option value="manual">${t("automation.mode.manual")}</option><option value="draft">${t("automation.mode.draft")}</option><option value="auto-approve">${t("automation.mode.auto-approve")}</option></select></label>
            <div id="cc-automation-options" class="cc-g2">
                <label class="cc-field"><span>${t("automation.batchSize")}</span><input id="cc-automation-batch" class="cc-input" type="number" min="1" step="1" required></label>
                <label class="cc-field"><span>${t("automation.keepRecent")}</span><input id="cc-automation-keep" class="cc-input" type="number" min="1" step="1" required></label>
            </div>
            <label class="cc-field-row" id="cc-automation-hide-row"><input id="cc-automation-hide" type="checkbox"><span>${t("automation.hide")}</span></label>
            <div id="cc-automation-profile" class="cc-hint"></div>
            <div class="cc-hint">${t("automation.hint")}</div>
                                <div class="cc-actions" style="display: flex; flex-direction: column; gap: 8px; margin-top: 10px;">
                    <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 4px 0;">
                        <input type="checkbox" id="cc-skip-zero-floor">
                        <span style="font-weight: 500;">跳过第 0 楼 (忽略开场白)</span>
                    </label>
                    <button id="cc-automation-save" class="cc-btn cc-btn-accent" style="width: 100%;">${t("automation.save")}</button>
                </div>
            </div>
        </div> <!-- 👈 这一行极其关键：它关掉外层自动化卡片，别删 -->
    <div class="cc-group cc-group-collapsed" data-cc-group="basic">
        <button type="button" class="cc-group-head" aria-expanded="false"><span class="cc-group-name">${t("settings.groupBasic")}</span><i class="fa-solid fa-chevron-down cc-group-chevron"></i></button>
        <div class="cc-group-body">
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>主题</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body"><div class="cc-theme-grid">${tb}</div></div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("reminder.settings.title")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <label class="cc-field-row"><input id="cc-review-reminder" type="checkbox"><span>${t("reminder.settings.review")}</span></label>
        <label class="cc-field"><span>${t("reminder.settings.fusion")}</span><input id="cc-fusion-reminder-threshold" class="cc-input" type="number" min="0" step="1"></label>
        <div class="cc-hint">${t("reminder.settings.hint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>API</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.providerMode")}</span><select id="cc-provider-mode" class="cc-input"><option value="shared-api">${t("settings.providerModeShared")}</option><option value="independent-api">${t("settings.providerModeIndependent")}</option></select><div class="cc-hint" id="cc-provider-mode-hint"></div></label><label class="cc-field" id="cc-api-profile-field"><span>${t("settings.apiProfile")}</span><select id="cc-api-profile-select" class="cc-input"><option value="">${t("settings.apiProfileManual")}</option></select></label></div>
        <div class="cc-st-readout" id="cc-st-api-readout" hidden></div>
        <div id="cc-api-independent-fields">
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.apiTransport")}</span><select id="cc-provider-transport" class="cc-input"><option value="relay">${t("settings.apiTransportRelay")}</option><option value="direct">${t("settings.apiTransportDirect")}</option></select><div class="cc-hint" id="cc-provider-transport-hint"></div></label><label class="cc-field"><span>${t("settings.apiStProxy")}</span><select id="cc-st-proxy-select" class="cc-input" hidden><option value="">${t("settings.apiStProxyNone")}</option></select><div class="cc-hint" id="cc-st-proxy-hint" hidden></div></label></div>
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.apiUrl")}</span><input id="cc-provider-url" class="cc-input" type="text" placeholder="https://..."></label><label class="cc-field"><span>${t("settings.apiKey")}</span><input id="cc-provider-key" class="cc-input" type="password"></label></div>
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.model")}</span><div class="cc-input-row"><input id="cc-provider-model" class="cc-input" type="text"><button id="cc-fetch-models" class="cc-btn cc-btn-sm" title="Fetch Models"><i class="fa-solid fa-rotate"></i></button></div></label><label class="cc-field"><span>&nbsp;</span><select id="cc-model-list" class="cc-input" style="display:none;"></select></label></div>
        </div>
        <div class="cc-actions"><button id="cc-api-save" class="cc-btn">${t("settings.apiSave")}</button><button id="cc-api-profile-save" class="cc-btn">${t("settings.apiProfileSave")}</button><button id="cc-api-profile-delete" class="cc-btn">${t("settings.apiProfileDelete")}</button></div>
        </div>
    </div>
    </div>
    </div>
    <div class="cc-group cc-group-collapsed" data-cc-group="summary">
        <button type="button" class="cc-group-head" aria-expanded="false"><span class="cc-group-name">${t("settings.groupSummary")}</span><i class="fa-solid fa-chevron-down cc-group-chevron"></i></button>
        <div class="cc-group-body">
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.tokenControl")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2">
            <label class="cc-field"><span>${t("settings.summaryResponseLength")}</span><input id="cc-summary-response-length" class="cc-input" type="number" min="0" step="1"></label>
            <label class="cc-field"><span>${t("settings.fusionResponseLength")}</span><input id="cc-fusion-response-length" class="cc-input" type="number" min="0" step="1"></label>
        </div>
        <div class="cc-hint">${t("settings.responseLengthHint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.promptProfile")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2"><label class="cc-field"><span>${t("settings.promptProfile")}</span><select id="cc-prompt-profile" class="cc-input"></select></label></div>
        <div class="cc-actions"><button id="cc-prompt-profile-save" class="cc-btn">${t("settings.promptProfileSave")}</button><button id="cc-prompt-profile-save-as" class="cc-btn">${t("settings.promptProfileSaveAs")}</button><button id="cc-prompt-profile-delete" class="cc-btn">${t("settings.promptProfileDelete")}</button></div>
        <div id="cc-prompt-editor-note" class="cc-prompt-note"></div><div class="cc-hint">${t("settings.promptHintNewUser")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.systemPrompt")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <label class="cc-field"><span>${t("settings.systemPrompt")}</span><textarea id="cc-prompt-system" class="cc-textarea" rows="10"></textarea></label>
        <label class="cc-field"><span>${t("settings.userTemplate")}</span><textarea id="cc-prompt-user-template" class="cc-textarea" rows="10"></textarea></label>
        <div class="cc-hint">${t("settings.promptVariableHint")}</div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.stylePatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-g2">
            <label class="cc-field"><span>当前补丁</span><select id="cc-style-patch" class="cc-input"></select></label>
        </div>
        <div class="cc-patch-desc" id="cc-style-patch-desc"></div>
        <label class="cc-field" style="margin-top:10px"><span>补丁提示词正文</span><textarea id="cc-style-patch-text" class="cc-textarea" rows="8" placeholder="留空 = 不使用风格补丁"></textarea></label>
        <div class="cc-actions">
            <button id="cc-style-patch-save" class="cc-btn">${t("settings.promptProfileSave")}</button>
            <button id="cc-style-patch-save-as" class="cc-btn">${t("settings.promptProfileSaveAs")}</button>
            <button id="cc-style-patch-delete" class="cc-btn">${t("settings.promptProfileDelete")}</button>
            <button id="cc-style-patch-reset" class="cc-btn">恢复默认</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.fanficPatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-fanfic-patch" type="checkbox"><span>启用同人二创补丁</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">当剧情与原作不同时以当前聊天为准，适用于 AU、私设、魔改世界观。</div>
        </div>
        <label class="cc-field" style="margin-top:10px"><span>补丁提示词正文</span><textarea id="cc-fanfic-patch-text" class="cc-textarea" rows="6"></textarea></label>
        <div class="cc-actions">
            <button id="cc-fanfic-patch-save" class="cc-btn">保存修改</button>
            <button id="cc-fanfic-patch-reset" class="cc-btn">恢复默认</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.contentCompatibilityPatch")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-content-compatibility-patch" type="checkbox"><span>${t("settings.contentCompatibilityEnable")}</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">${t("settings.contentCompatibilityHint")}</div>
        </div>
        <label class="cc-field" style="margin-top:10px"><span>${t("settings.contentCompatibilityText")}</span><textarea id="cc-content-compatibility-patch-text" class="cc-textarea" rows="10"></textarea></label>
        <div class="cc-actions">
            <button id="cc-content-compatibility-patch-save" class="cc-btn">${t("settings.contentCompatibilitySave")}</button>
            <button id="cc-content-compatibility-patch-reset" class="cc-btn">${t("settings.contentCompatibilityReset")}</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.fusionSystem")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("settings.fusionHint")}</div>
        <label class="cc-field"><span>${t("settings.fusionSystem")}</span><textarea id="cc-fusion-system" class="cc-textarea" rows="6"></textarea></label>
        <label class="cc-field"><span>${t("settings.fusionUserTemplate")}</span><textarea id="cc-fusion-user-template" class="cc-textarea" rows="6"></textarea></label>
        <div class="cc-actions">
            <button id="cc-fusion-save" class="cc-btn">${t("settings.fusionSave")}</button>
            <button id="cc-fusion-reset" class="cc-btn">${t("settings.fusionReset")}</button>
        </div>
        </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed" id="cc-inject-card">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("inject.title")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("inject.strategyDesc")}</div>
        <div class="cc-inject-row">
            <label class="cc-field-row"><input id="cc-auto-inject" type="checkbox"><span>${t("inject.enable")}</span></label>
            <div class="cc-hint" style="margin:0;padding-left:26px">${t("inject.enableDesc")}</div>
        </div>
        <div class="cc-g2" style="margin-top:12px">
            <label class="cc-field"><span>${t("inject.position")}</span>
                <select id="cc-inject-position" class="cc-input">
                    <option value="2">${t("inject.positionBefore")}</option>
                    <option value="0">${t("inject.positionAfter")}</option>
                    <option value="1">${t("inject.positionChat")}</option>
                </select>
                <div class="cc-hint" id="cc-inject-position-hint"></div>
                <div class="cc-hint cc-warning" id="cc-inject-position-unsupported" hidden></div>
            </label>
            <label class="cc-field"><span>${t("inject.role")}</span>
                <select id="cc-inject-role" class="cc-input">
                    <option value="0">${t("inject.roleSystem")}</option>
                    <option value="1">${t("inject.roleUser")}</option>
                    <option value="2">${t("inject.roleAssistant")}</option>
                </select>
            </label>
        </div>
        <div class="cc-g2" style="margin-top:10px">
            <label class="cc-field"><span>${t("inject.depth")}</span>
                <select id="cc-inject-depth-mode" class="cc-input">
                    <option value="manual">${t("inject.depthModeManual")}</option>
                    <option value="auto">${t("inject.depthModeAuto")}</option>
                </select>
                <input id="cc-inject-depth" class="cc-input" type="number" min="0" max="999" step="1">
                <div class="cc-hint">${t("inject.depthDesc")}</div>
                <div class="cc-hint cc-warning" id="cc-inject-depth-auto-note" hidden></div>
                <div class="cc-hint" id="cc-inject-depth-floor-hint" hidden></div>
            </label>
            <label class="cc-field"><span>${t("inject.wrapTag")}</span>
                <input id="cc-inject-wrap-tag" class="cc-input" type="text" placeholder="${t("inject.wrapTagPlaceholder")}">
                <div class="cc-hint">${t("inject.wrapTagDesc")}</div>
            </label>
        </div>
        <div class="cc-inject-note">${t("inject.attentionNote")}</div>
        </div>
    </div>
    </div>
    </div>
    <div class="cc-card cc-collapsible cc-collapsed cc-flat">
        <div class="cc-card-head cc-collapse-toggle"><strong>${t("settings.requestLog")}</strong><i class="fa-solid fa-chevron-down cc-collapse-icon"></i></div>
        <div class="cc-collapse-body">
        <div class="cc-hint">${t("settings.requestLogHint")}</div>
        <div class="cc-log-tabs">
            <button type="button" class="cc-seg-chip" id="cc-log-tab-request" data-log-view="request">${t("settings.requestLogTabRequest")}</button>
            <button type="button" class="cc-seg-chip" id="cc-log-tab-console" data-log-view="console">${t("settings.requestLogTabConsole")}</button>
        </div>
        <div id="cc-request-log" class="cc-reqlog">${t("settings.requestLogEmpty")}</div>
        <div id="cc-console-tools" class="cc-log-tools" hidden>
            <button type="button" class="cc-seg-chip cc-seg-chip-sm" id="cc-log-filter-focus" data-log-filter="focus">${t("settings.requestLogFilterFocus")}</button>
            <button type="button" class="cc-seg-chip cc-seg-chip-sm" id="cc-log-filter-all" data-log-filter="all">${t("settings.requestLogFilterAll")}</button>
            <span class="cc-log-stats" id="cc-console-stats"></span>
        </div>
        <div id="cc-console-log" class="cc-consolelog" hidden>${t("settings.requestLogEmpty")}</div>
        <div class="cc-log-privacy" id="cc-console-privacy" hidden>${t("settings.requestLogPrivacy")}</div>
        <div class="cc-actions">
            <button id="cc-request-log-copy" class="cc-btn">${t("settings.diagnosticsCopy")}</button>
            <button id="cc-request-log-clear" class="cc-btn">${t("settings.requestLogClear")}</button>
        </div>
        </div>
    </div>
</section>`;
}

/* ===== Chrome binding ===== */
function bindPanelChrome() {
    document.getElementById(ID.close)?.addEventListener("click", closePanel);
    document
        .getElementById(ID.overlay)
        ?.addEventListener("cancel", (event) => event.preventDefault());
    // Sidebar events are bound by settings-ui.js after loading settings.html
    document.querySelectorAll(".cc-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
            const tgt = tab.dataset.ccTab;
            if (!tgt) return;
            document
                .querySelectorAll(".cc-tab")
                .forEach((t) => t.classList.remove("active"));
            document
                .querySelectorAll(".cc-page")
                .forEach((p) => p.classList.remove("active"));
            tab.classList.add("active");
            document
                .querySelector(`.cc-page[data-cc-page="${tgt}"]`)
                ?.classList.add("active");
            if (tgt === "settings") renderRequestLog();
            if (tgt === "summary") renderInjectStatus();
        });
    });
    document.querySelectorAll(".cc-theme-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            applyTheme(btn.dataset.theme);
            updateSettings({ themeId: btn.dataset.theme });
        });
    });
    // Collapsible cards
    document.querySelectorAll(".cc-collapse-toggle").forEach((toggle) => {
        toggle.addEventListener("click", () => {
            const card = toggle.closest(".cc-collapsible");
            if (card) card.classList.toggle("cc-collapsed");
        });
    });
    // 设置页的两大分组（默认收起）
    document.querySelectorAll(".cc-group-head").forEach((head) => {
        head.addEventListener("click", () => {
            const group = head.closest(".cc-group");
            if (!group) return;
            const collapsed = group.classList.toggle("cc-group-collapsed");
            head.setAttribute("aria-expanded", String(!collapsed));
        });
    });
    // Style patch visual description
    document
        .getElementById("cc-style-patch")
        ?.addEventListener("change", updateStylePatchDesc);
    setTimeout(updateStylePatchDesc, 100);
    bindRequestLog();
    bindFilterRulesUi();
    document
        .getElementById("cc-inject-status")
        ?.addEventListener("click", jumpToInjectCard);
    renderInjectStatus();
    document
        .getElementById("cc-fetch-models")
        ?.addEventListener("click", async () => {
            const { fetchAvailableModels, notify } =
                await import("../utils.js");
            const url = document.getElementById("cc-provider-url")?.value,
                key = document.getElementById("cc-provider-key")?.value,
                transport =
                    document.getElementById("cc-provider-transport")?.value ||
                    "relay";
            const mi = document.getElementById("cc-provider-model"),
                ml = document.getElementById("cc-model-list");
            try {
                const models = await fetchAvailableModels(url, key, transport);
                if (!models.length) {
                    notify("warning", "未找到可用模型");
                    return;
                }
                if (ml) {
                    ml.innerHTML = models
                        .map((m) => `<option value="${m}">${m}</option>`)
                        .join("");
                    ml.style.display = "";
                    ml.value = mi?.value || models[0];
                    if (mi) {
                        mi.value = ml.value;
                        mi.dispatchEvent(
                            new Event("change", { bubbles: true }),
                        );
                    }
                    ml.onchange = () => {
                        if (mi) {
                            mi.value = ml.value;
                            mi.dispatchEvent(
                                new Event("change", { bubbles: true }),
                            );
                        }
                    };
                }
                notify("success", `获取到 ${models.length} 个模型`);
            } catch (err) {
                notify("error", `获取模型失败: ${err.message}`);
            }
        });
}

/* ===== 最近请求日志 ===== */
function formatLogTime(ms) {
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return "--:--:--";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatLogSize(n) {
    const v = Number(n) || 0;
    if (!v) return "";
    return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
}

/** 当前看的是哪一段，只存内存：每次打开都回到「请求」，位置固定才好找 */
let logView = "request";
/** 控制台默认只显示插件打点与错误，切到「全部原文」才放开 */
let logFilter = "focus";

function refreshLogTabs() {
    const requestTab = document.getElementById("cc-log-tab-request");
    const consoleTab = document.getElementById("cc-log-tab-console");
    if (requestTab)
        requestTab.textContent = t("settings.requestLogTabRequestCount", {
            n: getRequestLog().length,
        });
    if (consoleTab)
        consoleTab.textContent = t("settings.requestLogTabConsoleCount", {
            n: consoleStats().total,
        });
}

function setLogView(view) {
    logView = view === "console" ? "console" : "request";
    refreshLogTabs();
    const isConsole = logView === "console";
    document
        .getElementById("cc-log-tab-request")
        ?.classList.toggle("selected", !isConsole);
    document
        .getElementById("cc-log-tab-console")
        ?.classList.toggle("selected", isConsole);
    const requestBox = document.getElementById("cc-request-log");
    const consoleBox = document.getElementById("cc-console-log");
    const tools = document.getElementById("cc-console-tools");
    if (requestBox) requestBox.hidden = isConsole;
    if (consoleBox) consoleBox.hidden = !isConsole;
    if (tools) tools.hidden = !isConsole;
    document
        .getElementById("cc-console-privacy")
        ?.toggleAttribute("hidden", logFilter !== "all");
    if (isConsole) renderConsoleLog();
    else renderRequestLog();
}

function setLogFilter(filter) {
    logFilter = filter === "all" ? "all" : "focus";
    document
        .getElementById("cc-log-filter-focus")
        ?.classList.toggle("selected", logFilter === "focus");
    document
        .getElementById("cc-log-filter-all")
        ?.classList.toggle("selected", logFilter === "all");
    renderConsoleLog();
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        /* 手机上多半是 http 页面，clipboard 用不了，走下面的降级 */
    }
    try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "readonly");
        area.style.position = "fixed";
        area.style.left = "-9999px";
        area.style.top = "0";
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, text.length);
        const ok = document.execCommand("copy");
        area.remove();
        return ok === true;
    } catch {
        return false;
    }
}

/**
 * 复制也失败时，把文本摊在一个独立浮层里让用户长按。
 *
 * 以前是直接往 `#cc-console-log` 里塞 textarea：那个容器在「请求」tab 下是
 * hidden 的，于是屏幕上什么都没有，只有一条 toast 说「已在下面选中」；
 * 而且它把整份列表清空了，得切一次 tab 才回来。现在改成挂在 dialog 里的
 * 覆盖层：不碰列表，不受当前 tab 影响，自带「关闭」。
 */
function showManualCopy(text) {
    const dialog = document.getElementById(ID.overlay);
    if (!dialog) return;
    // 同一个 dialog 上只留一个 cancel 监听：反复打开浮层时，
    // 旧的监听如果只是 overlay.remove() 而没摘掉，会一层层堆在 dialog 上。
    dialog.__ccCopyCancel?.();
    const overlay = document.createElement("section");
    overlay.className = "cc-copyfallback";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t("settings.copyFallbackTitle"));
    overlay.innerHTML = `
        <div class="cc-copyfallback-card">
            <div class="cc-copyfallback-head">
                <strong>${t("settings.copyFallbackTitle")}</strong>
                <button type="button" class="cc-btn cc-btn-sm cc-copyfallback-close">${t("settings.copyFallbackClose")}</button>
            </div>
            <textarea class="cc-log-manual" readonly></textarea>
        </div>`;
    const area = overlay.querySelector("textarea");
    if (area) area.value = text;
    // Esc 关的应该是这一层浮层，而不是整个面板（dialog 的默认行为）。
    // <dialog> 的 cancel 事件可取消，拦下它就不会连带把面板关掉。
    const onCancel = (event) => {
        if (!overlay.isConnected) return;
        event.preventDefault();
        close();
    };
    const close = () => {
        overlay.remove();
        dialog.removeEventListener("cancel", onCancel);
        if (dialog.__ccCopyCancel === detach) dialog.__ccCopyCancel = null;
    };
    const detach = () => dialog.removeEventListener("cancel", onCancel);
    dialog.__ccCopyCancel = detach;
    dialog.addEventListener("cancel", onCancel);
    overlay.addEventListener("click", (event) => {
        // 点卡片外面才关，点文本框里是在选字
        if (event.target === overlay) close();
    });
    overlay.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
    });
    overlay
        .querySelector(".cc-copyfallback-close")
        ?.addEventListener("click", close);
    dialog.appendChild(overlay);
    try {
        area?.focus();
        area?.select();
    } catch {
        /* 忽略 */
    }
    notify("warning", t("settings.diagnosticsManual"));
}

function buildStateSnapshot() {
    // 只给结构化字段，不带任何聊天正文：诊断要能发出去不心疼。
    // 直接读 chatMetadata，不 import 自动化服务——这里只是"拍照"，不该触发任何逻辑。
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const store = ctx?.chatMetadata?.extensions?.chat_compactor || {};
        const auto = store.automation || {};
        const ranges = Array.isArray(store.approvedRanges)
            ? store.approvedRanges
            : [];
        const total = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
        const rangeText = ranges.length
            ? ranges.map((item) => `${item.startMes}-${item.endMes}`).join(" ")
            : "-";
        const journalPhase = auto.journal?.phase || "-";
        return [
            `mode=${auto.mode || "-"} batch=${
                auto.batchSize ?? "-"
            } keep=${auto.keepRecent ?? "-"} paused=${
                auto.paused === true ? "true" : "false"
            } reason=${auto.reason || "-"} status=${auto.status || "-"}`,
            `floors=${total} ranges=${ranges.length}(${rangeText}) journal=${journalPhase} pending=${
                auto.pending ? "yes" : "no"
            } lastError=${auto.lastError?.code || "-"}`,
        ].join("\n");
    } catch {
        return "";
    }
}

function buildDiagnostics() {
    const now = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const header = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
    return formatDiagnostics({
        version: VERSION,
        header,
        // 发出去时对方第一眼要知道是哪份存档
        chat: currentChatLabel(),
        stateText: buildStateSnapshot(),
        requestText: formatRequestLog(),
        requestLimit: REQUEST_LOG_MAX,
        all: logFilter === "all",
    });
}

function bindRequestLog() {
    document
        .getElementById("cc-log-tab-request")
        ?.addEventListener("click", () => setLogView("request"));
    document
        .getElementById("cc-log-tab-console")
        ?.addEventListener("click", () => setLogView("console"));
    document
        .getElementById("cc-log-filter-focus")
        ?.addEventListener("click", () => setLogFilter("focus"));
    document
        .getElementById("cc-log-filter-all")
        ?.addEventListener("click", () => setLogFilter("all"));
    document
        .getElementById("cc-request-log-copy")
        ?.addEventListener("click", async (event) => {
            const btn = event.currentTarget;
            // 连点两下时别把「已复制」当成原标签存下来
            const label = btn.dataset.label || btn.textContent;
            btn.dataset.label = label;
            const text = buildDiagnostics();
            const ok = await copyText(text);
            // 按钮自己先说结果，不再只靠一条会消失的 toast
            btn.textContent = ok
                ? t("settings.diagnosticsCopyDone")
                : t("settings.diagnosticsCopyFail");
            // 连点两下时，第一次的定时器不能在第二次反馈还在显示时把标签抹回去
            clearTimeout(Number(btn.dataset.resetTimer) || 0);
            const timer = window.setTimeout(() => {
                btn.textContent = label;
                delete btn.dataset.resetTimer;
            }, 1600);
            btn.dataset.resetTimer = String(timer);
            if (ok) notify("success", t("settings.diagnosticsCopied"));
            else showManualCopy(text);
        });
    document
        .getElementById("cc-request-log-clear")
        ?.addEventListener("click", () => {
            clearRequestLog();
            clearConsoleLog();
            renderRequestLog();
            renderConsoleLog();
            notify("success", t("settings.requestLogCleared"));
        });
    setLogView("request");
    setLogFilter("focus");
}

/* ===== Injection status line (summary page) ===== */
function renderInjectStatus() {
    const box = document.getElementById("cc-inject-status");
    if (!box) return;
    const settings = getSettings() || {};
    const enabled = settings.autoInjectApproved !== false;
    const position = String(settings.injectionPosition ?? 0);
    const role = String(settings.injectionRole ?? 0);
    const depthMode = settings.injectionDepthMode || "manual";
    const depth = settings.injectionDepth ?? 1;

    box.hidden = false;
    box.classList.toggle("is-off", !enabled);
    box.textContent = "";

    const dot = document.createElement("span");
    dot.className = "cc-inject-dot";

    const text = document.createElement("span");
    if (!enabled) {
        text.textContent = t("summary.injectStatusOff");
    } else {
        const posLabel = t(
            position === "2"
                ? "inject.positionBeforeShort"
                : position === "1"
                  ? "inject.positionChatShort"
                  : "inject.positionAfterShort",
        );
        const roleLabel = t(
            role === "1"
                ? "inject.roleUserShort"
                : role === "2"
                  ? "inject.roleAssistantShort"
                  : "inject.roleSystemShort",
        );
        // 深度只对「聊天注入层」有意义，别的层显示会误导
        if (position === "1") {
            text.textContent =
                depthMode === "auto"
                    ? t("summary.injectStatusAuto", {
                          position: posLabel,
                          role: roleLabel,
                      })
                    : t("summary.injectStatus", {
                          position: posLabel,
                          role: roleLabel,
                          depth: String(depth),
                      });
        } else {
            text.textContent = t("summary.injectStatusPlain", {
                position: posLabel,
                role: roleLabel,
            });
        }
    }

    const go = document.createElement("span");
    go.className = "cc-inject-go";
    go.textContent = `${t("summary.injectStatusGo")} ›`;

    box.append(dot, text, go);
}

function jumpToInjectCard() {
    openPanelPage("settings");
    const group = document.querySelector('.cc-group[data-cc-group="summary"]');
    if (group?.classList.contains("cc-group-collapsed")) {
        group.classList.remove("cc-group-collapsed");
        group.querySelector(".cc-group-head")?.setAttribute("aria-expanded", "true");
    }
    const card = document.getElementById("cc-inject-card");
    if (!card) return;
    card.classList.remove("cc-collapsed");
    window.setTimeout(() => {
        card.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 60);
}

function renderRequestLog() {
    const box = document.getElementById("cc-request-log");
    if (!box) return;
    const list = getRequestLog();
    box.textContent = "";
    if (!list.length) {
        box.textContent = t("settings.requestLogEmpty");
        box.classList.add("cc-reqlog-empty");
        return;
    }
    box.classList.remove("cc-reqlog-empty");
    // 混了不同聊天才在状态行尾巴标名字，同一个聊天不重复
    const withChat = hasMultipleChats(list);
    // 最新的排在最上面，一眼就能看到刚刚那次
    list.slice()
        .reverse()
        .forEach((item) => {
            const row = document.createElement("div");
            row.className = `cc-reqlog-row ${item.ok ? "cc-reqlog-ok" : "cc-reqlog-fail"}`;

            const head = document.createElement("div");
            head.className = "cc-reqlog-head";
            const meta = [
                formatLogTime(item.t),
                requestKindLabel(item.kind),
                `${((Number(item.ms) || 0) / 1000).toFixed(1)}s`,
            ];
            const inOut = [
                formatLogSize(item.promptChars)
                    ? `入 ${formatLogSize(item.promptChars)}`
                    : "",
                formatLogSize(item.replyChars)
                    ? `出 ${formatLogSize(item.replyChars)}`
                    : "",
            ].filter(Boolean);
            if (inOut.length) meta.push(inOut.join(" / "));
            if (item.model) meta.push(item.model);
            head.textContent = meta.join(" · ");
            row.appendChild(head);

            const state = document.createElement("div");
            state.className = "cc-reqlog-state";
            state.textContent = item.ok
                ? "成功"
                : `失败${item.code ? `（${item.code}）` : ""}`;
            if (withChat && item.chat) {
                const tag = document.createElement("span");
                tag.className = "cc-reqlog-chat";
                tag.textContent = `· ${item.chat}`;
                state.appendChild(tag);
            }
            row.appendChild(state);

            if (!item.ok && item.message) {
                const msg = document.createElement("div");
                msg.className = "cc-reqlog-msg";
                msg.textContent = item.message;
                row.appendChild(msg);
            }
            box.appendChild(row);
        });
}

/** 折叠后的时间跨度：同一天只写时分秒，跨天补日期，免得 23:59 → 00:03 像倒流 */
function formatConsoleSpan(first, last) {
    const a = new Date(first);
    const b = new Date(last);
    if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    const clock = (d) =>
        `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    const day = (d) => `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    const sameDay =
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();
    return sameDay
        ? `${clock(a)} → ${clock(b)}`
        : `${day(a)} ${clock(a)} → ${day(b)} ${clock(b)}`;
}

function renderConsoleLog() {
    const box = document.getElementById("cc-console-log");
    if (!box) return;
    const stats = consoleStats();
    const list = getConsoleLog({ all: logFilter === "all" });
    // 只在渲染层折叠：缓冲一条不动，复制诊断仍是逐条原文
    const groups = groupConsoleEntries(list);
    const statsEl = document.getElementById("cc-console-stats");
    if (statsEl) {
        if (!stats.total) {
            statsEl.textContent = "";
        } else if (groups.length < list.length) {
            // 折叠后行数少了，不说明一句会像丢了日志
            statsEl.textContent = t("settings.requestLogStatsFolded", {
                shown: list.length,
                rows: groups.length,
                total: stats.total,
                errors: stats.errors,
            });
        } else {
            statsEl.textContent = t("settings.requestLogStats", {
                shown: list.length,
                total: stats.total,
                errors: stats.errors,
            });
        }
    }
    box.textContent = "";
    if (!list.length) {
        box.textContent = stats.total
            ? t("settings.requestLogFiltered")
            : t("settings.requestLogEmpty");
        box.classList.add("cc-reqlog-empty");
        return;
    }
    box.classList.remove("cc-reqlog-empty");
    // 最新的在最上面，和请求那一段方向一致；分组要按时间升序做完再整体反向
    groups
        .slice()
        .reverse()
        .forEach((item) => {
            const row = document.createElement("div");
            row.className = `cc-console-row cc-console-${item.level}`;
            const time = document.createElement("span");
            time.className = "cc-console-time";
            time.textContent =
                item.count > 1
                    ? formatConsoleSpan(item.t, item.last)
                    : formatConsoleTime(item.t);
            row.appendChild(time);
            if (item.count > 1) {
                const badge = document.createElement("span");
                badge.className = "cc-console-count";
                badge.textContent = `×${item.count}`;
                row.appendChild(badge);
            }
            const text = document.createElement("span");
            text.className = "cc-console-text";
            text.textContent = item.text;
            row.appendChild(text);
            box.appendChild(row);
        });
}

const STYLE_PATCH_DESCS = {
    none: "不额外修改总结风格，使用主预设的默认输出。",
    "light-natural":
        "轻松自然 — 日常、玩笑、温馨场景保持轻松语气，不强行写得沉重冷硬。",
    "dense-archive":
        "细节存档 — 高保真详细记录，尽量多保留动作细节、对话核心和条件内容。",
    "plot-skeleton":
        "剧情骨架 — 突出推进链：情报、线索、任务、权力变化，跳过氛围和闲聊。",
    "rp-friendly":
        "续演友好 — 低存在感记录，只保留续写真正需要记住的信息，不压住角色表演。",
};

function updateStylePatchDesc() {
    const desc = document.getElementById("cc-style-patch-desc");
    if (!desc) return;
    const val = document.getElementById("cc-style-patch")?.value || "none";
    desc.textContent = STYLE_PATCH_DESCS[val] || "";
}

/* ===== Fullscreen editor (shared) ===== */

export function openFullscreenEditor(
    text,
    onApply,
    title = "全屏编辑",
    { search = false } = {},
) {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    let overlay = modal.querySelector(".cc-fs-overlay");
    if (overlay) overlay.remove();

    const searchHtml = search
        ? `
        <div class="cc-fs-search">
            <input class="cc-input" data-cc-fs="search-input" type="text" placeholder="搜索…">
            <button class="cc-btn cc-btn-sm" data-cc-fs="search-prev" title="上一个"><i class="fa-solid fa-chevron-up"></i></button>
            <button class="cc-btn cc-btn-sm" data-cc-fs="search-next" title="下一个"><i class="fa-solid fa-chevron-down"></i></button>
            <span class="cc-search-count" data-cc-fs="search-count"></span>
        </div>`
        : "";

    overlay = document.createElement("div");
    overlay.className = "cc-fs-overlay";
    overlay.innerHTML = `
        <div class="cc-fs-header">
            <strong>${title}</strong>
            <div class="cc-fs-actions">
                <button class="cc-btn" data-cc-fs="cancel">取消</button>
                <button class="cc-btn cc-btn-accent" data-cc-fs="apply">应用</button>
            </div>
        </div>
        ${searchHtml}
        <textarea class="cc-textarea cc-fs-textarea"></textarea>
    `;
    modal.appendChild(overlay);
    const fsTA = overlay.querySelector(".cc-fs-textarea");
    fsTA.value = text;
    requestAnimationFrame(() => fsTA.focus());
    overlay
        .querySelector("[data-cc-fs=cancel]")
        .addEventListener("click", () => overlay.remove());
    overlay
        .querySelector("[data-cc-fs=apply]")
        .addEventListener("click", () => {
            if (onApply(fsTA.value) !== false) overlay.remove();
        });

    if (search) {
        bindFsSearch(overlay, fsTA);
    }
}

function bindFsSearch(overlay, ta) {
    const input = overlay.querySelector("[data-cc-fs=search-input]");
    const countEl = overlay.querySelector("[data-cc-fs=search-count]");
    if (!input) return;
    let lastText = "",
        lastPos = -1;

    const doSearch = (dir) => {
        const q = input.value.trim();
        if (!q) {
            lastPos = -1;
            lastText = "";
            if (countEl) countEl.textContent = "";
            return;
        }
        const tLow = ta.value.toLowerCase(),
            qLow = q.toLowerCase();
        const matches = [];
        let p = -1;
        while ((p = tLow.indexOf(qLow, p + 1)) !== -1) matches.push(p);
        if (!matches.length) {
            if (countEl) countEl.textContent = "无匹配";
            lastPos = -1;
            return;
        }
        if (q !== lastText) {
            lastPos = -1;
            lastText = q;
        }
        let idx;
        if (dir === "next") {
            idx = matches.findIndex((m) => m > lastPos);
            if (idx === -1) idx = 0;
        } else {
            idx = -1;
            for (let i = matches.length - 1; i >= 0; i--) {
                if (matches[i] < lastPos) {
                    idx = i;
                    break;
                }
            }
            if (idx === -1) idx = matches.length - 1;
        }
        lastPos = matches[idx];
        ta.focus();
        ta.setSelectionRange(lastPos, lastPos + q.length);
        // Scroll
        const mirror = document.createElement("div");
        const st = getComputedStyle(ta);
        mirror.style.cssText =
            "position:absolute;top:-9999px;left:-9999px;visibility:hidden;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;";
        mirror.style.width = st.width;
        mirror.style.font = st.font;
        mirror.style.padding = st.padding;
        mirror.style.lineHeight = st.lineHeight;
        mirror.style.boxSizing = st.boxSizing;
        mirror.textContent = ta.value.substring(0, lastPos);
        const marker = document.createElement("span");
        marker.textContent = "|";
        mirror.appendChild(marker);
        document.body.appendChild(mirror);
        const markerTop = marker.offsetTop;
        document.body.removeChild(mirror);
        ta.scrollTop = Math.max(0, markerTop - ta.clientHeight / 3);
        if (countEl) countEl.textContent = `${idx + 1}/${matches.length}`;
    };

    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            doSearch(e.shiftKey ? "prev" : "next");
        }
    });
    overlay
        .querySelector("[data-cc-fs=search-prev]")
        ?.addEventListener("click", () => doSearch("prev"));
    overlay
        .querySelector("[data-cc-fs=search-next]")
        ?.addEventListener("click", () => doSearch("next"));
}

function enhanceAllTextareas() {
    const modal = document.getElementById(ID.modal);
    if (!modal) return;
    // Only long-text textareas get the expand button
    const longTextIds = [
        "cc-cumulative-summary",
        "cc-prompt-system",
        "cc-prompt-user-template",
        "cc-style-patch-text",
        "cc-fanfic-patch-text",
        "cc-content-compatibility-patch-text",
        "cc-fusion-system",
        "cc-fusion-user-template",
    ];
    const searchIds = new Set(["cc-cumulative-summary"]);
    for (const id of longTextIds) {
        const ta = modal.querySelector(`#${id}`);
        if (!ta || ta.dataset.ccExpand === "bound") continue;
        ta.dataset.ccExpand = "bound";
        const btn = document.createElement("button");
        btn.className = "cc-fullscreen-btn";
        btn.title = "全屏编辑";
        btn.type = "button";
        btn.innerHTML = `<i class="fa-solid fa-expand"></i>`;
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            const label =
                ta.closest(".cc-field")?.querySelector("span")?.textContent ||
                "全屏编辑";
            const useSearch = searchIds.has(id);
            const ownerChatKey = getCurrentChatKey();
            openFullscreenEditor(
                ta.value,
                (newText) => {
                    if (
                        !ta.isConnected ||
                        (useSearch && ownerChatKey !== getCurrentChatKey())
                    ) {
                        notify(
                            "error",
                            t("automation.reason.editor-target-changed"),
                        );
                        return false;
                    }
                    ta.value = newText;
                    ta.dispatchEvent(new Event("input", { bubbles: true }));
                    ta.dispatchEvent(new Event("change", { bubbles: true }));
                },
                label,
                { search: useSearch },
            );
        });
        ta.insertAdjacentElement("afterend", btn);
    }
}

// Re-export for segments-panel to call after dynamic render
export { enhanceAllTextareas };

/* ===== Drag ===== */
function makeDraggable(el, onClick) {
    let d = false,
        sx,
        sy,
        sl,
        st;
    el.addEventListener("pointerdown", (e) => {
        d = false;
        sx = e.clientX;
        sy = e.clientY;
        const r = el.getBoundingClientRect();
        sl = r.left;
        st = r.top;
        el.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - sx,
            dy = e.clientY - sy;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d = true;
        if (d) {
            el.dataset.ccDragged = "1";
            el.style.transform = "none";
            el.style.left = `${sl + dx}px`;
            el.style.top = `${st + dy}px`;
            el.style.right = "auto";
            el.style.bottom = "auto";
        }
    });
    el.addEventListener("pointerup", (e) => {
        el.releasePointerCapture(e.pointerId);
        if (!d && onClick) onClick();
    });
}


function mobileViewportHeight() {
    const vv = globalThis.visualViewport;
    const h =
        vv?.height ||
        globalThis.innerHeight ||
        document.documentElement?.clientHeight ||
        0;
    return Math.max(0, Math.round(Number(h) || 0));
}

function positionTrigger(trigger, { force = false } = {}) {
    if (!trigger) {
        return;
    }

    if (!force && trigger.dataset.ccDragged === "1") {
        return;
    }

    const isMobile =
        globalThis.matchMedia?.("(max-width: 720px)")?.matches ||
        globalThis.innerWidth <= 720;
    trigger.style.left = "auto";
    trigger.style.transform = "none";

    if (isMobile) {
        // 手机端：右侧偏下（约视口 82% 高度）。
        // 这里用像素而不是百分比/calc：F12 设备模拟、缩放、横竖屏切换时
        // 百分比在个别环境下会解析成 0，按钮就跑到屏幕顶上了。
        const vh = mobileViewportHeight();
        const top = Math.max(96, Math.round(vh * 0.82) - 22);
        const set = (k, v) => trigger.style.setProperty(k, v, "important");
        set("position", "fixed");
        set("top", `${top}px`);
        set("bottom", "auto");
        set("right", "max(10px, env(safe-area-inset-right, 0px))");
        return;
    }

    trigger.style.top = "auto";
    trigger.style.right = "18px";
    trigger.style.bottom = "84px";
}

/* ===== CSS ===== */
function injectStyles() {
    if (document.getElementById(ID.style)) return;
    const s = document.createElement("style");
    s.id = ID.style;
    s.textContent = CSS;
    document.head.appendChild(s);
}

const CSS = `
/* 提醒条：和 notify()/notifySummaryStatus 同一套外观，只是常驻 */
.cc-reminder-toast{padding-right:26px!important}
.cc-reminder-toast .cc-reminder-view{display:block;width:100%;min-height:32px;margin-top:8px;padding:6px 12px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:8px;background:color-mix(in srgb,currentColor 10%,transparent);color:inherit;font:inherit;writing-mode:horizontal-tb;cursor:pointer}
.cc-reminder-toast .cc-reminder-view:hover{background:color-mix(in srgb,currentColor 18%,transparent)}
.cc-reminder-toast .cc-reminder-view:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.cc-reminder-toast .cc-reminder-close{position:absolute;top:3px;right:5px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;border:0;background:transparent;color:inherit;opacity:.45;font-size:14px;line-height:1;cursor:pointer}
.cc-reminder-toast .cc-reminder-close:hover{opacity:.9}
/* Trigger */
.cc-trigger{position:fixed;right:18px;bottom:84px;z-index:9000;width:44px;height:44px;border-radius:999px;border:1px solid #435366;background:#182028;color:#eef3f7;cursor:grab;box-shadow:0 6px 20px rgba(0,0,0,.35);touch-action:none;user-select:none;display:flex;align-items:center;justify-content:center;transition:box-shadow .2s}
.cc-trigger:hover{box-shadow:0 8px 28px rgba(0,0,0,.45)}.cc-trigger:active{cursor:grabbing}
.cc-trigger-core{width:100%;height:100%;display:inline-flex;align-items:center;justify-content:center;border-radius:inherit;font-size:15px}

/* Overlay */
.cc-overlay{position:fixed;inset:0;width:100vw;max-width:none;height:100dvh;max-height:none;margin:0;border:none;padding:14px;background:transparent;color:inherit;display:none;align-items:center;justify-content:center;box-sizing:border-box;overflow:visible}
.cc-overlay[open]{display:flex}
.cc-overlay::backdrop{background:rgba(0,0,0,.45);backdrop-filter:blur(6px)}
.cc-overlay.cc-dialog-fallback{z-index:2147483647;background:rgba(0,0,0,.45);backdrop-filter:blur(6px)}

/* Modal — plugin-owned default vars, overridden by theme inline styles */
.cc-modal{
    --cc-bg:#182028;--cc-surface:#232d39;--cc-field:#121920;
    --cc-border:#435366;--cc-text:#eef3f7;--cc-dim:#9eb0c3;
    --cc-accent:#e4b35d;--cc-accent-soft:rgba(228,179,93,.16);
    width:min(700px,calc(100vw - 28px));max-height:min(84dvh,calc(100dvh - 28px),880px);display:flex;flex-direction:column;overflow:hidden;position:relative;box-sizing:border-box;
    border:1px solid var(--cc-border);border-radius:18px;background:linear-gradient(180deg,var(--cc-surface) 0%,var(--cc-bg) 100%);
    color:var(--cc-text);box-shadow:0 20px 56px rgba(0,0,0,.5);font-family:inherit}

/* Header */
.cc-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 16px 12px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);flex-shrink:0}
.cc-title{display:flex;flex-direction:column;gap:3px}.cc-title strong{font-size:17px;font-weight:700;letter-spacing:.02em}.cc-title span{font-size:12px;color:var(--cc-dim);line-height:1.4}
.cc-close-btn{width:34px;height:34px;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:rgba(255,255,255,.04);color:var(--cc-text);font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}.cc-close-btn:hover{opacity:.7}

/* Tabs */
.cc-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);flex-shrink:0}
.cc-tab{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:color-mix(in srgb,var(--cc-bg) 70%,transparent);color:var(--cc-text);min-height:38px;font-size:13px;font-weight:700;cursor:pointer;opacity:.6;transition:opacity .15s,background .15s}
.cc-tab:hover{opacity:.85}.cc-tab.active{border-color:color-mix(in srgb,var(--cc-accent) 45%,transparent);background:var(--cc-accent-soft);opacity:1}

/* Body */
.cc-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:14px;overscroll-behavior:contain}
.cc-page{display:none}.cc-page.active{display:block}

/* Card */
.cc-card{border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:14px;background:color-mix(in srgb,var(--cc-surface) 50%,transparent);padding:14px}
/* 设置分组：一张整卡，组头一行，展开后是行式条目（手机上一屏能看全） */
.cc-group{margin-top:12px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:14px;background:color-mix(in srgb,var(--cc-surface) 42%,transparent);overflow:hidden}
.cc-group-head{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;border:0;background:transparent;color:var(--cc-text);font:inherit;font-size:13.5px;font-weight:600;letter-spacing:.02em;cursor:pointer;text-align:left;-webkit-tap-highlight-color:transparent}
.cc-group-head:hover{background:color-mix(in srgb,var(--cc-accent) 8%,transparent)}
.cc-group-head:focus-visible{outline:2px solid var(--cc-accent);outline-offset:-2px}
.cc-group-name{display:inline-flex;align-items:center;gap:8px}
.cc-group-name::before{content:"";width:3px;height:13px;border-radius:2px;background:var(--cc-accent);opacity:.85}
.cc-group-meta{margin-left:auto;margin-right:2px;font-size:11.5px;font-weight:500;color:var(--cc-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:58%}
.cc-group-meta.is-warn{color:#c9973f}
.cc-group-chevron{font-size:11px;color:var(--cc-dim);transition:transform .2s ease}
.cc-group:not(.cc-group-collapsed) .cc-group-chevron{transform:rotate(180deg)}
.cc-group-body{display:flex;flex-direction:column;padding:0 8px 8px;border-top:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent)}
.cc-group.cc-group-collapsed .cc-group-body{display:none}
.cc-group .cc-card{border:0;border-radius:10px;background:transparent;padding:4px 6px}
.cc-group .cc-card+.cc-card{border-top:1px solid color-mix(in srgb,var(--cc-border) 20%,transparent);margin-top:0}
.cc-group .cc-card-head{margin-bottom:0;padding:10px 8px 10px 11px;border-radius:9px}
.cc-group .cc-card-head.cc-collapse-toggle:hover{background:color-mix(in srgb,var(--cc-accent) 7%,transparent)}
.cc-group .cc-collapsible:not(.cc-collapsed) .cc-card-head{margin-bottom:8px}
.cc-group .cc-card-head strong{font-size:13px;font-weight:550}
.cc-group .cc-collapse-body{padding:0 2px}
.cc-card+.cc-card{margin-top:12px}
/* 设置页四个大块（自动化 / 基本 / 总结 / 最近请求）间距统一 */
.cc-page[data-cc-page="settings"]>.cc-card+.cc-card,
.cc-page[data-cc-page="settings"]>.cc-card+.cc-group,
.cc-page[data-cc-page="settings"]>.cc-group+.cc-group,
.cc-page[data-cc-page="settings"]>.cc-group+.cc-card,
.cc-page[data-cc-page="summary"]>.cc-card+.cc-group,
.cc-page[data-cc-page="summary"]>.cc-group+.cc-group,
.cc-page[data-cc-page="summary"]>.cc-group+.cc-card,
.cc-page[data-cc-page="workspace"]>.cc-group+.cc-group,
.cc-page[data-cc-page="workspace"]>.cc-group+.cc-card{margin-top:12px}.cc-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}.cc-card-head strong{font-size:13.5px;font-weight:600;letter-spacing:.01em}
/* 块与块之间只有一种间距：12px（原先基础卡 10、组合 12、手机例外 10 三档并存） */
.cc-card+.cc-card{margin-top:12px}
#cc-automation-options{margin-top:10px}#cc-automation-hide-row{margin-top:10px}#cc-automation-profile{overflow-wrap:anywhere;margin-top:10px}#cc-automation-status{margin-bottom:10px}#cc-automation-reason:empty{display:none}#cc-automation-reason .cc-reason-hint{display:block;margin-top:2px;font-size:.9em;opacity:.72;font-weight:400;color:var(--cc-dim)}#cc-automation-reason.cc-reason-error{color:#c0392b}#cc-automation-reason.cc-reason-error{color:color-mix(in srgb,#e5534b 80%,var(--cc-text))}#cc-automation-reason.cc-reason-notice{color:#b26a12}#cc-automation-reason.cc-reason-notice{color:color-mix(in srgb,#d9932f 78%,var(--cc-text))}.cc-modal [hidden]{display:none!important}
#cc-automation-toggle{width:36px;min-height:36px;color:var(--cc-text);background:none;border:0;padding:0;flex-shrink:0}
.cc-automation-title{display:flex;align-items:center;gap:10px;min-width:0}.cc-automation-title .cc-btn{flex-shrink:0}
.cc-help-overlay{position:absolute;inset:0;z-index:12;display:flex;flex-direction:column;min-height:0;background:var(--cc-bg);color:var(--cc-text);border-radius:inherit;overflow:hidden}
.cc-help-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid var(--cc-border);flex-shrink:0}
.cc-help-header h2{font-size:16px;line-height:1.4;margin:0;color:var(--cc-text)}.cc-help-header .cc-btn{flex-shrink:0}
.cc-help-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:16px;font-size:.9em;line-height:1.65;overflow-wrap:anywhere}
.cc-help-body section+section{margin-top:20px}.cc-help-body h3{font-size:1em;line-height:1.5;margin:0 0 6px;color:var(--cc-accent)}.cc-help-body p{margin:0;white-space:pre-line;color:var(--cc-text)}

/* Collapsible cards */
.cc-collapse-toggle{cursor:pointer;user-select:none}
/* 卡片箭头跟折叠组箭头统一：收起朝下、展开朝上 */
.cc-collapse-icon{font-size:11px;color:var(--cc-dim);transition:transform .2s;transform:rotate(180deg)}
.cc-collapsible.cc-collapsed .cc-collapse-icon{transform:rotate(0deg)}
.cc-collapsible.cc-collapsed .cc-collapse-body{display:none}

/* Patch description */
.cc-patch-desc{font-size:.84em;color:var(--cc-accent);line-height:1.5;margin-top:8px;min-height:1.3em}
.cc-patch-card{margin-top:10px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 50%,transparent)}
.cc-pre{white-space:pre-wrap;font-size:.88em;line-height:1.6;min-height:50px}

/* Grid */
.cc-g2{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.cc-g2+.cc-g2,.cc-g2+.cc-actions,.cc-g2+.cc-row{margin-top:10px}
.cc-g3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.cc-grid-2col{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}

/* Fields */
.cc-field{display:flex;flex-direction:column;gap:5px}.cc-field>span{font-size:.88em;font-weight:600;color:var(--cc-dim)}
.cc-field+.cc-field{margin-top:10px}.cc-card>.cc-g2:first-child .cc-field,.cc-card>.cc-g3:first-child .cc-field,.cc-g2 .cc-field,.cc-g3 .cc-field{margin-top:0}
.cc-field-row{display:flex;align-items:center;gap:8px;cursor:pointer}.cc-field-row>span{font-size:.9em;font-weight:500;color:var(--cc-text)}
.cc-row{display:flex;flex-wrap:wrap;gap:14px;margin-top:10px}
.cc-input-row{display:flex;gap:6px;align-items:stretch}.cc-input-row .cc-input{flex:1;min-width:0}

/* ===== Inputs — use theme vars, !important to override ST globals ===== */
.cc-modal .cc-input{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent)!important;border-radius:12px!important;background:var(--cc-field)!important;color:var(--cc-text)!important;padding:9px 11px!important;min-height:38px;font-size:13px!important;font-family:inherit!important;width:100%;box-sizing:border-box}
.cc-modal .cc-textarea{border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent)!important;border-radius:12px!important;background:var(--cc-field)!important;color:var(--cc-text)!important;padding:10px 12px!important;min-height:90px;resize:vertical;font-family:"SFMono-Regular","Menlo","Consolas",monospace!important;font-size:.85em!important;line-height:1.55;width:100%;box-sizing:border-box}
.cc-modal .cc-input::placeholder,.cc-modal .cc-textarea::placeholder{color:var(--cc-dim)!important;opacity:.82!important}
.cc-modal .cc-input:focus,.cc-modal .cc-textarea:focus{outline:none!important;border-color:color-mix(in srgb,var(--cc-accent) 70%,var(--cc-border))!important;box-shadow:0 0 0 2px var(--cc-accent-soft)!important}
.cc-modal .cc-input:disabled,.cc-modal .cc-input[readonly],.cc-modal .cc-textarea:disabled,.cc-modal .cc-textarea[readonly]{opacity:.72!important;cursor:not-allowed!important}
.cc-modal select.cc-input option{background:var(--cc-field)!important;color:var(--cc-text)!important}
.cc-modal input[type="checkbox"]{width:17px;height:17px;cursor:pointer;flex-shrink:0}

/* Buttons — force horizontal text */
.cc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
/* 草稿审核条独立在折叠组外：两个按钮等分宽度，手机上更好按 */
.cc-review-actions .cc-btn{flex:1;min-height:40px}
/* 审核条属于下面那张草稿预览：跟手动操作组拉开，跟预览卡贴近 */
.cc-page[data-cc-page="workspace"]>.cc-review-actions{margin-top:14px}
.cc-page[data-cc-page="workspace"]>.cc-review-actions+.cc-card{margin-top:10px}
.cc-action-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.cc-btn{writing-mode:horizontal-tb!important;text-orientation:mixed!important;white-space:nowrap!important;word-break:keep-all!important;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;background:color-mix(in srgb,var(--cc-field) 90%,transparent);color:var(--cc-text);min-height:40px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:filter .12s}
.cc-btn:hover{filter:brightness(1.15)}.cc-btn:active{filter:brightness(.9)}.cc-btn:disabled{opacity:.4;cursor:default}
.cc-btn-accent{background:var(--cc-accent-soft);border-color:color-mix(in srgb,var(--cc-accent) 40%,transparent)}
.cc-btn-danger{background:color-mix(in srgb,#e5534b 22%,transparent);border-color:color-mix(in srgb,#e5534b 50%,transparent);color:#ffc0bb}
/* 统一确认框：替掉 native confirm()，和面板同一套皮肤 */
.cc-confirm-layer{--cc-bg:#182028;--cc-surface:#232d39;--cc-field:#121920;--cc-border:#435366;--cc-text:#eef3f7;--cc-dim:#9eb0c3;--cc-accent:#e4b35d;--cc-accent-soft:rgba(228,179,93,.16);position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-sizing:border-box}
.cc-confirm-card{width:min(92vw,360px);max-height:80dvh;overflow-y:auto;box-sizing:border-box;padding:16px 16px 14px;border:1px solid color-mix(in srgb,var(--cc-border,#435366) 55%,transparent);border-radius:16px;background:linear-gradient(180deg,var(--cc-surface,#232d39) 0%,var(--cc-bg,#182028) 100%);color:var(--cc-text,#eef3f7);box-shadow:0 20px 56px rgba(0,0,0,.5);font-family:inherit}
.cc-confirm-title{font-size:14px;font-weight:700;letter-spacing:.02em;margin-bottom:8px}
.cc-confirm-body{font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word;color:var(--cc-text,#eef3f7)}
.cc-confirm-actions{display:flex;gap:8px;margin-top:14px}
.cc-confirm-actions .cc-btn{flex:1;min-height:40px}
.cc-btn-sm{min-height:36px;padding:6px 10px;min-width:auto}

/* Hints */
.cc-hint{font-size:.84em;color:var(--cc-dim);line-height:1.5;margin-top:6px}.cc-warning{color:#f0b35a}
.cc-reqlog{margin-top:8px;max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;font-size:.8em;-webkit-overflow-scrolling:touch}
.cc-reqlog-empty{color:var(--cc-dim);padding:6px 2px}
.cc-reqlog-row{padding:7px 9px;border-radius:10px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-field) 60%,transparent)}
.cc-reqlog-row.cc-reqlog-fail{border-color:color-mix(in srgb,#e06c6c 55%,transparent)}
.cc-reqlog-head{color:var(--cc-dim);word-break:break-all}
.cc-reqlog-state{margin-top:2px;font-weight:600}
.cc-reqlog-ok .cc-reqlog-state{color:var(--cc-accent)}
.cc-reqlog-fail .cc-reqlog-state{color:#e06c6c}
.cc-reqlog-chat{margin-left:6px;font-weight:400;font-size:.92em;color:var(--cc-dim)}
.cc-reqlog-msg{margin-top:2px;color:var(--cc-text);opacity:.85;word-break:break-all}
/* 最近请求里的分段与控制台 */
.cc-log-tabs{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.cc-log-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.cc-log-tools[hidden]{display:none!important}
.cc-log-stats{font-size:.76em;color:var(--cc-dim);flex:1 1 100%}
.cc-consolelog{margin-top:8px;max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;font-size:.8em;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;-webkit-overflow-scrolling:touch}
.cc-console-row{padding:2px 0;line-height:1.45}
.cc-console-time{color:var(--cc-dim);opacity:.75;font-size:.94em;font-variant-numeric:tabular-nums;margin-right:5px;white-space:nowrap}
.cc-console-count{display:inline-block;margin-right:6px;padding:0 5px;border-radius:6px;font-size:.86em;font-weight:700;line-height:1.5;color:var(--cc-text);background:color-mix(in srgb,var(--cc-dim) 22%,transparent);vertical-align:1px}
.cc-console-text{color:var(--cc-text);opacity:.9;word-break:break-word}
.cc-console-error .cc-console-text{color:#e06c6c;opacity:1}
.cc-console-warn .cc-console-text{color:#f0b35a}
.cc-console-debug .cc-console-text{opacity:.6}
.cc-log-privacy{font-size:.76em;color:#f0b35a;margin-top:6px;line-height:1.45}
.cc-log-privacy[hidden]{display:none!important}
.cc-log-manual{width:100%;min-height:160px;box-sizing:border-box;padding:8px;border-radius:10px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:var(--cc-field);color:var(--cc-text);font-family:ui-monospace,Menlo,monospace;font-size:.8em;line-height:1.5;resize:vertical}
.cc-copyfallback{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);backdrop-filter:blur(4px)}
.cc-copyfallback-card{width:min(560px,100%);max-height:calc(100dvh - 44px);display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:14px;background:var(--cc-surface);border:1px solid color-mix(in srgb,var(--cc-border) 70%,transparent);box-shadow:0 18px 48px rgba(0,0,0,.35);box-sizing:border-box}
.cc-copyfallback-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:.92em;color:var(--cc-text)}
.cc-copyfallback .cc-log-manual{flex:1;min-height:200px;max-height:58dvh;resize:none}
.cc-prompt-note{font-size:.84em;line-height:1.5;margin-top:8px}.cc-note-warning{color:#f0b35a}.cc-note-dirty{color:#ffdf80;font-weight:600}
.cc-segment-meta{font-size:.84em;color:var(--cc-dim);line-height:1.5;margin-bottom:10px}.cc-segment-summary{min-height:160px}
.cc-inject-row{display:flex;flex-direction:column;gap:4px}
.cc-inject-note{margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--cc-accent-soft);border:1px solid color-mix(in srgb,var(--cc-accent) 25%,transparent);font-size:.82em;line-height:1.55;color:var(--cc-text)}

/* Search bar */
.cc-search-bar{display:flex;align-items:center;gap:6px;margin-top:10px;margin-bottom:6px}
.cc-search-bar .cc-input{flex:1;min-width:0;min-height:34px;font-size:12.5px}
.cc-search-bar .cc-btn-sm{min-height:34px;padding:4px 8px}
.cc-search-count{font-size:.82em;color:var(--cc-dim);white-space:nowrap;min-width:50px;text-align:center}
.cc-token-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.cc-token-item{padding:10px 12px;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 45%,transparent)}
.cc-token-item span{display:block;font-size:.82em;color:var(--cc-dim);margin-bottom:4px}
.cc-token-item strong{display:block;font-size:1em;font-weight:700;color:var(--cc-text)}
.cc-token-note{margin-top:10px;padding:10px 12px;border-radius:10px;background:color-mix(in srgb,var(--cc-field) 55%,transparent);border:1px solid color-mix(in srgb,var(--cc-border) 25%,transparent);font-size:.84em;line-height:1.55;color:var(--cc-text)}

/* Fullscreen expand button */
.cc-fullscreen-btn{position:absolute;top:8px;right:8px;width:30px;height:30px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-surface) 80%,transparent);color:var(--cc-dim);cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:12px;opacity:.5;transition:opacity .15s;z-index:1}
.cc-fullscreen-btn:hover{opacity:1}
.cc-ta-wrap{padding:0;position:relative}
.cc-seg-marker{position:absolute;z-index:2;pointer-events:none;border-radius:6px;border-left:3px solid #f0b64b;background:color-mix(in srgb,#f0b64b 20%,transparent);opacity:1;transition:opacity .4s ease}
.cc-seg-marker.is-out{opacity:0}
.cc-field{position:relative}

/* Fullscreen overlay (inside modal) */
.cc-fs-overlay{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;background:var(--cc-bg);border-radius:18px;overflow:hidden}
.cc-fs-header{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);flex-shrink:0}
.cc-fs-header strong{font-size:15px}
.cc-fs-actions{display:flex;gap:8px}
.cc-fs-search{display:flex;align-items:center;gap:6px;padding:8px 16px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);flex-shrink:0}
.cc-fs-search .cc-input{flex:1;min-width:0;min-height:32px;font-size:12.5px}
.cc-fs-search .cc-btn-sm{min-height:32px;padding:4px 8px}
.cc-fs-search .cc-search-count{font-size:.82em;color:var(--cc-dim);white-space:nowrap;min-width:50px;text-align:center}
.cc-fs-textarea{flex:1!important;min-height:0!important;border:none!important;border-radius:0!important;resize:none!important;padding:14px 16px!important;font-size:.9em!important;line-height:1.6!important}

/* Status panel */
.cc-dash{display:flex;flex-direction:column;gap:9px}
.cc-dash-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.cc-dash-title{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.cc-dash-title strong{font-size:1em}
.cc-dash-badge{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--cc-accent) 14%,transparent);color:var(--cc-accent);white-space:nowrap}
.cc-dash-badge[data-tone="warn"]{background:rgba(201,151,63,.16);color:#c9973f}
.cc-dash-badge[data-tone="ok"]{background:rgba(79,157,107,.16);color:#4f9d6b}
.cc-dash-badge:empty{display:none}
.cc-dash-chip{font-size:11px;color:var(--cc-dim);border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);border-radius:999px;padding:2px 9px;white-space:nowrap;flex-shrink:0}
.cc-filter .cc-card-head{margin-bottom:0}
/* 内容过滤已经搬出「手动操作」组，这一条原来靠 .cc-group 的规则，现在自己补 */
.cc-filter:not(.cc-collapsed) .cc-card-head{margin-bottom:8px}
/* 折叠条标题：竖条只给顶级折叠卡和折叠组头，展开后的子级一律不画条。
   画法统一成 flex 盒（竖条是 flex item，天然垂直居中），不再靠 vertical-align 跟基线 */
.cc-page[data-cc-page="workspace"]>.cc-filter>.cc-card-head strong,
.cc-page[data-cc-page="settings"]>.cc-card>.cc-card-head strong{display:inline-flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;letter-spacing:.01em}
.cc-page[data-cc-page="workspace"]>.cc-filter>.cc-card-head strong::before,
.cc-page[data-cc-page="settings"]>.cc-card>.cc-card-head strong::before{content:"";flex:0 0 3px;width:3px;height:13px;border-radius:2px;background:var(--cc-accent);opacity:.85}
/* 设置页里直接挂在 .cc-page 下的折叠卡（目前是「最近请求」）沿用组内卡的间距体系，
   否则它用基础 .cc-card 的 14px 内边距 + head 的 10px 下边距，收起时会比同页的卡厚一圈 */
.cc-page[data-cc-page="settings"]>.cc-card.cc-flat{padding:4px 6px}
.cc-page[data-cc-page="settings"]>.cc-card.cc-flat>.cc-card-head{padding:10px 8px;margin-bottom:0;border-radius:9px}
.cc-page[data-cc-page="settings"]>.cc-card.cc-flat>.cc-card-head.cc-collapse-toggle:hover{background:color-mix(in srgb,var(--cc-accent) 7%,transparent)}
.cc-page[data-cc-page="settings"]>.cc-card.cc-flat:not(.cc-collapsed)>.cc-card-head{margin-bottom:8px}
.cc-page[data-cc-page="settings"]>.cc-card.cc-flat>.cc-collapse-body{padding:0 2px}
.cc-filter-head-right{display:inline-flex;align-items:center;gap:8px;flex-shrink:0}
.cc-scan{margin-top:10px;padding:10px;border-radius:12px;border:1px dashed color-mix(in srgb,var(--cc-border) 55%,transparent);background:color-mix(in srgb,var(--cc-field) 35%,transparent)}
.cc-scan-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cc-scan-range{flex:1 1 auto;min-width:0;display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:.84em;color:var(--cc-dim);font-weight:600}
.cc-scan-range>span{white-space:nowrap;flex:0 0 auto}
.cc-scan-preset{width:auto!important;min-width:58px;flex:0 0 auto;min-height:36px!important;padding:0 4px!important;font-size:12.5px!important}
.cc-scan-custom{display:inline-flex;align-items:center;flex:0 0 auto;min-height:36px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);border-radius:12px;background:var(--cc-field);overflow:hidden}
.cc-scan-custom[hidden]{display:none!important}
.cc-scan-custom .cc-scan-count{width:44px!important;min-height:34px!important;border:none!important;border-radius:0!important;background:transparent!important;padding:0 0 0 6px!important;text-align:center;font-size:12.5px!important}
.cc-scan-back{flex:0 0 auto;width:24px;height:34px;border:none;background:transparent;color:var(--cc-dim);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:10px;padding:0}
.cc-scan-back:hover{color:var(--cc-accent)}
.cc-scan-actions{display:flex;gap:6px;margin-left:auto;flex:0 0 auto}
.cc-scan-meta{display:flex;align-items:center;justify-content:flex-end;margin:-2px 0 0}
.cc-scan-refresh{border:none;background:transparent;color:var(--cc-dim);font:inherit;font-size:.78em;font-weight:600;cursor:pointer;padding:4px 2px;transition:color .15s}
.cc-scan-refresh:hover{color:var(--cc-accent)}
.cc-pill{min-height:34px;min-width:38px;padding:0 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:transparent;color:var(--cc-dim);font-size:12px;font-weight:700;cursor:pointer;transition:all .15s}
.cc-pill[aria-pressed="true"]{border-color:var(--cc-accent);background:color-mix(in srgb,var(--cc-accent) 16%,transparent);color:var(--cc-accent)}
.cc-scan-preview{margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid transparent;background:var(--cc-field);font-size:.8em;line-height:1.5;color:var(--cc-text);cursor:pointer;display:flex;align-items:center;gap:8px;flex-wrap:wrap;transition:border-color .15s}
.cc-scan-preview:not([data-ready]){cursor:default}
.cc-scan-preview:hover{border-color:color-mix(in srgb,var(--cc-accent) 45%,transparent)}
.cc-scan-preview.is-danger .cc-preview-main{color:#d9534f}
.cc-scan-preview .cc-preview-open{margin-left:auto;color:var(--cc-accent);font-weight:700;white-space:nowrap}
.cc-scan-group{margin-top:10px}
.cc-scan-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:.8em;color:var(--cc-dim);font-weight:600}
.cc-scan-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;max-height:170px;overflow-y:auto;padding-right:2px}
.cc-tag{display:inline-flex;align-items:center;flex-wrap:wrap;row-gap:4px;gap:6px;min-height:32px;max-width:100%;padding:0 10px;border-radius:9px;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);background:color-mix(in srgb,var(--cc-field) 70%,transparent);font-size:12px;cursor:pointer;user-select:none}
.cc-tag input{margin:0;flex:0 0 auto;accent-color:var(--cc-accent)}
.cc-tag code{display:inline-flex;align-items:center;min-width:0;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:11.5px;background:transparent;color:inherit;padding:0;border:none}
.cc-tag-more{border:none;background:transparent;color:var(--cc-accent);font:inherit;font-size:12px;line-height:1;padding:0 2px;cursor:pointer}
.cc-tag-more:hover{text-decoration:underline}
.cc-tag-full{display:none;flex:1 1 100%;margin-top:2px;padding:6px 8px;border-radius:8px;background:color-mix(in srgb,var(--cc-field) 80%,transparent);font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:11.5px;line-height:1.6;color:var(--cc-dim);white-space:pre-wrap;word-break:break-word;max-height:96px;overflow:auto}
.cc-tag.is-open .cc-tag-full{display:block}
.cc-tag.is-comment{border-style:dotted}
.cc-tag-count{color:var(--cc-dim);font-size:11px}
.cc-tag.is-suggest{border-color:color-mix(in srgb,var(--cc-accent) 40%,var(--cc-border))}
.cc-tag.is-layout{border-style:dashed;opacity:.8}
.cc-tag.is-blocked{opacity:.45;cursor:not-allowed}
.cc-tag.is-risky{border-color:color-mix(in srgb,#d9534f 55%,var(--cc-border));background:color-mix(in srgb,#d9534f 8%,transparent)}
.cc-tag-pct{font-size:11px;font-weight:700;color:#d9534f}
.cc-scan-impact{margin-top:10px;font-size:.8em;color:var(--cc-dim);font-weight:600}
.cc-scan-impact.is-danger{color:#d9534f}
.cc-scan-empty{margin-top:8px;font-size:.8em;color:var(--cc-dim)}
.cc-scan-idle{display:flex;flex-direction:column;align-items:center;gap:10px;padding:14px 8px;text-align:center;line-height:1.6}
.cc-scan-idle .cc-btn{min-width:120px;justify-content:center}
.cc-rule-search{margin-top:10px}
.cc-rule-list{margin-top:10px;display:flex;flex-direction:column;gap:6px}
.cc-rule-row{display:flex;align-items:center;gap:8px;padding:6px 8px 6px 10px;border-radius:9px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-field) 45%,transparent)}
.cc-rule-row code{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:11.5px;background:transparent;color:inherit;padding:0;border:none}
.cc-rule-del{flex:0 0 auto;width:30px;height:30px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--cc-dim);cursor:pointer;font-size:13px;line-height:1;display:inline-flex;align-items:center;justify-content:center;transition:all .15s}
.cc-rule-del:hover{color:#d9534f;border-color:color-mix(in srgb,#d9534f 45%,transparent);background:color-mix(in srgb,#d9534f 12%,transparent)}
.cc-manual{margin-top:12px}
.cc-manual summary{cursor:pointer;font-size:13px;color:var(--cc-dim);font-weight:550;padding:4px 0 4px 11px}
.cc-manual textarea{margin-top:8px}
.cc-st-readout{margin-top:10px;padding:9px 12px;border-radius:11px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-field) 55%,transparent);font-size:.84em;line-height:1.5;color:var(--cc-text);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cc-st-readout b{font-weight:700}
.cc-st-readout code{font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:.95em;padding:1px 6px;border-radius:6px;background:color-mix(in srgb,var(--cc-accent) 12%,transparent);color:var(--cc-accent)}
.cc-scan-preview .cc-preview-main{font-weight:600}
.cc-inject-status{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;margin-bottom:12px;padding:10px 12px;border-radius:12px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-field) 55%,transparent);font-size:.84em;line-height:1.5;color:var(--cc-text);cursor:pointer;transition:border-color .15s}
.cc-inject-status:hover{border-color:color-mix(in srgb,var(--cc-accent) 45%,transparent)}
.cc-inject-status .cc-inject-dot{width:7px;height:7px;border-radius:50%;background:var(--cc-accent);flex:0 0 auto}
.cc-inject-status.is-off .cc-inject-dot{background:color-mix(in srgb,var(--cc-dim) 70%,transparent)}
.cc-inject-status .cc-inject-go{margin-left:auto;color:var(--cc-accent);font-weight:700;white-space:nowrap}
.cc-body-meter{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 12px;padding:8px 12px;border-radius:11px;border:1px solid color-mix(in srgb,var(--cc-border) 32%,transparent);background:color-mix(in srgb,var(--cc-field) 40%,transparent);font-size:.84em;line-height:1.4}
.cc-body-meter-label{color:var(--cc-dim);font-weight:600}
.cc-body-meter strong{font-variant-numeric:tabular-nums;font-size:.95em}
.cc-body-meter-note{color:var(--cc-dim);font-size:.92em;margin-left:auto;white-space:nowrap}
.cc-preview-removed{flex:0 0 auto;max-height:46%;display:flex;flex-direction:column;border-top:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);overflow:hidden}
.cc-preview-removed-head{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:10px 16px;background:transparent;border:none;color:var(--cc-dim);font:inherit;font-size:.82em;font-weight:600;cursor:pointer;flex:0 0 auto}
.cc-preview-removed-head:hover{color:var(--cc-text)}
.cc-preview-removed-head i{font-size:11px;transition:transform .2s}
.cc-preview-removed-head.is-open i{transform:rotate(180deg)}
.cc-preview-removed-list{padding:0 16px 10px;display:flex;flex-direction:column;gap:6px;overflow-y:auto}
.cc-preview-removed-item{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:9px;border:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);background:color-mix(in srgb,var(--cc-field) 45%,transparent);font-size:.78em}
.cc-preview-removed-item code{background:transparent;color:var(--cc-text);font-size:11.5px;padding:0;border:none}
/* 总结区的概况/楼层统计：内容块自带底色，直接顶在组头下面像被压住，留一点气 */
.cc-page[data-cc-page="summary"] .cc-group-body{padding-top:8px}
.cc-preview-removed-size{color:var(--cc-dim)}
.cc-preview-removed-toggle{margin-left:auto;background:transparent;border:none;color:var(--cc-accent);font:inherit;font-size:.95em;font-weight:700;cursor:pointer;padding:2px 4px}
.cc-preview-snippet{flex:1 1 100%;white-space:pre-wrap;word-break:break-word;font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:11.5px;line-height:1.6;color:var(--cc-dim);padding-top:6px;border-top:1px dashed color-mix(in srgb,var(--cc-border) 35%,transparent)}
.cc-preview-body{flex:1;min-height:0;overflow:auto;padding:14px 16px;white-space:pre-wrap;word-break:break-word;font-family:"SFMono-Regular","Menlo","Consolas",monospace;font-size:12.5px;line-height:1.75;color:var(--cc-text);-webkit-overflow-scrolling:touch}
.cc-preview-body.is-empty{color:var(--cc-dim);font-family:inherit;font-size:.9em}
.cc-preview-foot{padding:10px 16px;border-top:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);font-size:.8em;color:var(--cc-dim);flex-shrink:0}
@media (max-width:720px){
.cc-scan-actions{margin-left:0}
.cc-pill{min-height:36px;min-width:40px}
.cc-tag{min-height:34px;font-size:12.5px}
.cc-body-meter-note{margin-left:0}
.cc-preview-body{padding:10px 12px;font-size:12px}
.cc-preview-removed-head{padding:10px 12px}
.cc-preview-removed-list{padding:0 12px 10px}
}
.cc-dash-chip:empty{display:none}
.cc-dash-next{font-size:.88em;line-height:1.55;color:var(--cc-text)}
.cc-dash-range{font-weight:700;font-variant-numeric:tabular-nums;color:var(--cc-accent)}
.cc-dash-note{color:var(--cc-dim)}
.cc-dash-note.is-warn{color:#c9973f}
/* 「记录比聊天长」的补充说明：独立一行、比主句小一号、dim 色。
   和主句同字号会让两句话抢同一层视线，用户读不出哪句是结论。 */
.cc-dash-hint{display:block;margin-top:2px;font-size:.9em;line-height:1.5;color:var(--cc-dim)}
/* 满格那一句要比"还差几楼"更重：浅底胶囊、字重回到 500、字号不动。
   字号一直是 0.88em，显大的是字重和内距撑出来的体积。 */
.cc-dash-ready{display:inline-block;padding:0 4px;border-radius:5px;background:color-mix(in srgb,var(--cc-accent) 10%,transparent);color:color-mix(in srgb,var(--cc-accent) 84%,#000);font-weight:500}
.cc-dash-next-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px}
.cc-dash-total{font-size:.74em;color:var(--cc-dim);font-variant-numeric:tabular-nums;white-space:nowrap}
.cc-dash-meter{display:flex;align-items:center;margin-top:8px}
.cc-dash-meter .cc-dash-bar{flex:1 1 auto;min-width:0}
.cc-dash-bar{height:6px;border-radius:999px;background:color-mix(in srgb,var(--cc-border) 45%,transparent)}
.cc-dash-bar>i{display:block;position:relative;height:100%;width:0;border-radius:999px;background:var(--cc-accent);transition:width .35s ease,background .25s ease,box-shadow .25s ease}
.cc-dash-bar>i[data-state="waiting"]{background:color-mix(in srgb,var(--cc-accent) 70%,transparent)}
/* 满格要一次性「亮起来」：峰值 22px 光晕冲到近白，420ms 落到稳态。
   只播一次、不循环、不位移；data-state 的值不变时浏览器不会重启动画，
   所以每次重绘不会闪。父容器不能 overflow:hidden，否则子元素的
   box-shadow 会被整个裁掉——这就是以前"看不到光"的真正原因。 */
.cc-dash-bar>i[data-state="ready"]{background:var(--cc-accent);box-shadow:0 0 10px color-mix(in srgb,var(--cc-accent) 52%,transparent);animation:cc-ready-flash .42s ease-out 1 both}
@keyframes cc-ready-flash{0%{background:color-mix(in srgb,var(--cc-accent) 56%,#fff);box-shadow:0 0 22px color-mix(in srgb,var(--cc-accent) 82%,transparent)}100%{background:var(--cc-accent);box-shadow:0 0 10px color-mix(in srgb,var(--cc-accent) 52%,transparent)}}
.cc-dash-bar>i[data-state="complete"]{background:color-mix(in srgb,var(--cc-border) 95%,transparent);box-shadow:none}
.cc-dash .cc-actions{margin-top:2px}
.cc-dash #cc-automation-reason{margin-top:0}
.cc-status-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px}
.cc-status-section{border:1px solid color-mix(in srgb,var(--cc-border) 35%,transparent);border-radius:12px;padding:10px 12px;background:color-mix(in srgb,var(--cc-field) 60%,transparent)}
.cc-status-heading{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--cc-accent);margin-bottom:8px}
.cc-status-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;font-size:.88em}
.cc-status-row span{color:var(--cc-dim)}.cc-status-row strong{font-weight:600;font-size:.92em}
.cc-status-on{color:var(--cc-accent)}
.cc-status-floors{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}
.cc-status-floor-item{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;padding:6px 10px;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 40%,transparent);font-size:.84em}
.cc-status-floor-item span{color:var(--cc-dim);white-space:nowrap}
.cc-status-floor-value{font-family:inherit;font-weight:700;word-break:break-all;text-align:right;margin-left:auto;min-width:0}
.cc-status-floor-empty{color:color-mix(in srgb,var(--cc-dim) 70%,transparent);font-weight:600}
.cc-status-floor-range{color:var(--cc-text);padding:1px 7px;border:1px solid color-mix(in srgb,var(--cc-border) 42%,transparent);border-radius:999px;background:color-mix(in srgb,var(--cc-surface) 38%,transparent)}
.cc-status-floor-danger{color:var(--cc-accent);border-color:color-mix(in srgb,var(--cc-accent) 58%,var(--cc-border));background:var(--cc-accent-soft)}
.cc-status-floor-btn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;padding:2px 9px;min-height:24px;border-radius:999px;border:1px solid color-mix(in srgb,var(--cc-accent) 42%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 80%,transparent);color:var(--cc-accent);font:inherit;font-size:.78em;font-weight:700;line-height:1.4;white-space:nowrap;cursor:pointer;transition:filter .15s ease,opacity .15s ease}
.cc-status-floor-btn:hover{filter:brightness(1.08)}
.cc-status-floor-btn:active{filter:brightness(.94)}
.cc-status-floor-btn:disabled{opacity:.6;cursor:default;filter:none}

/* 区间胶囊列表：多了自动换行，不再挤压右侧区块 */
.cc-status-floor-label{flex:0 0 auto;color:var(--cc-dim);white-space:nowrap}
.cc-status-floor-values{display:flex;flex-wrap:wrap;align-items:center;gap:4px;justify-content:flex-end;min-width:0;flex:1 1 auto}
.cc-status-floor-values .cc-status-floor-range{max-width:9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:0;text-align:center}
.cc-status-floor-dup{border-style:dashed;border-color:color-mix(in srgb,var(--cc-accent) 70%,var(--cc-border));color:var(--cc-accent)}
.cc-status-floor-toggle{flex:0 0 auto;border:none;background:transparent;color:var(--cc-accent);font:inherit;font-size:.78em;font-weight:700;padding:1px 4px;border-radius:6px;cursor:pointer;line-height:1.5}
.cc-status-floor-toggle:hover{background:color-mix(in srgb,var(--cc-accent-soft) 70%,transparent)}

/* ===== 搜索行工具组（撤回 / 重做 / 扳手） ===== */
.cc-search-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cc-search-input{flex:1 1 180px;min-width:120px;position:relative;display:flex;align-items:center}
.cc-search-input .cc-input{flex:1 1 auto;min-width:0;width:100%}
.cc-search-nav{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto}
.cc-undo-group{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;margin-left:auto}
.cc-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border-radius:9px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:color-mix(in srgb,var(--cc-field) 70%,transparent);color:var(--cc-text);font-size:14px;line-height:1;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}
.cc-icon-btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--cc-accent) 55%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 60%,transparent)}
.cc-icon-btn:disabled{opacity:.38;cursor:default}
.cc-icon-btn.active{border-color:var(--cc-accent);color:var(--cc-accent);background:var(--cc-accent-soft)}

/* ===== 段落工具（扳手展开） ===== */
.cc-seg-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 10px;margin:6px 0 2px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);border-radius:10px;background:color-mix(in srgb,var(--cc-field) 45%,transparent)}
.cc-seg-tools[hidden]{display:none!important}
.cc-seg-tools-hint{font-size:.78em;color:var(--cc-dim)}
.cc-seg-tools-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:.82em;font-weight:700;flex:1 1 100%}
.cc-seg-tools-actions{display:flex;gap:6px;flex:1 1 100%;justify-content:flex-end}
.cc-seg-chips{display:flex;flex-wrap:wrap;gap:4px;flex:1 1 100%}
.cc-seg-tools>.cc-hint{flex:1 1 100%;margin-top:2px}
.cc-fuse-overlay{position:absolute;inset:0;z-index:12;display:flex;align-items:center;justify-content:center;padding:20px;background:color-mix(in srgb,var(--cc-bg) 72%,transparent)}
.cc-fuse-box{width:100%;max-width:340px;max-height:78%;box-sizing:border-box;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:16px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:var(--cc-bg);box-shadow:0 18px 50px rgba(0,0,0,.45)}
.cc-fuse-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.cc-fuse-head strong{font-size:.95em}
.cc-fuse-close{border:none;background:transparent;color:var(--cc-dim);font-size:18px;line-height:1;padding:4px 8px;cursor:pointer;border-radius:8px}
.cc-fuse-close:hover{color:var(--cc-text)}
.cc-fuse-desc{font-size:.8em;line-height:1.6;color:var(--cc-dim)}
.cc-fuse-note{margin-top:4px;font-size:.94em;opacity:.82}
.cc-fuse-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.cc-fuse-fields .cc-field{min-width:0;margin-top:0}
.cc-fuse-fields .cc-field>span{font-size:.78em;font-weight:600;color:var(--cc-dim)}
.cc-fuse-fields .cc-input{width:100%;min-width:0;box-sizing:border-box}
.cc-fuse-facts{font-size:.82em;line-height:1.7;color:var(--cc-text);font-variant-numeric:tabular-nums}
.cc-fuse-warn{font-size:.8em;line-height:1.55;color:#f0b35a;padding:8px 10px;border-radius:10px;border:1px solid color-mix(in srgb,#f0b35a 40%,transparent);background:color-mix(in srgb,#f0b35a 12%,transparent)}
.cc-fuse-foot{display:flex;gap:8px;justify-content:flex-end;margin-top:2px}
.cc-fuse-foot .cc-btn{min-height:40px;padding:0 14px}
.cc-seg-chip{max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-surface) 40%,transparent);color:var(--cc-text);font:inherit;font-size:.78em;cursor:pointer}
.cc-seg-chip.selected{border-color:var(--cc-accent);color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-seg-chip-no{opacity:.6;margin-right:4px}
.cc-seg-chip-range{font-weight:600}

/* ===== 顶部提示条 ===== */
.cc-notice{display:flex;align-items:center;gap:8px;padding:8px 10px;margin:0 0 8px;border-radius:10px;font-size:.82em;line-height:1.5;border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);background:color-mix(in srgb,var(--cc-field) 60%,transparent);color:var(--cc-text)}
.cc-notice-warn{border-color:color-mix(in srgb,var(--cc-accent) 50%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 55%,transparent)}
.cc-notice-danger{border-color:color-mix(in srgb,#d9534f 55%,var(--cc-border));background:color-mix(in srgb,#d9534f 14%,transparent)}
.cc-notice-text{flex:1 1 auto;min-width:0}
.cc-notice-action{flex:0 0 auto}

/* ===== 重复区间对比弹窗 ===== */
.cc-dup-overlay{position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--cc-bg) 72%,transparent);backdrop-filter:blur(3px);border-radius:inherit;overscroll-behavior:contain}
.cc-dup-overlay--fixed{position:fixed;z-index:2147483647;background:rgba(0,0,0,.45)}
.cc-dup-overlay--fixed .cc-dup-modal{background:#26221c;color:#f2ece0;border-color:#4a4436}
.cc-dup-overlay--fixed .cc-dup-modal .cc-btn,.cc-dup-overlay--fixed .cc-dup-modal .cc-dup-btn{color:#f2ece0;border-color:#4a4436}
.cc-modal.cc-dup-lock .cc-body{overflow:hidden}
.cc-dup-modal{display:flex;flex-direction:column;width:min(100%,880px);max-height:calc(100% - 32px);border-radius:16px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:var(--cc-bg,var(--cc-surface));color:var(--cc-text);box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}
.cc-dup-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);font-size:.92em}
.cc-dup-progress{margin-left:auto;font-size:.82em;font-weight:600;color:var(--cc-dim)}
.cc-dup-close{flex:0 0 auto;width:28px;height:28px;border:none;border-radius:8px;background:transparent;color:var(--cc-dim);font-size:18px;line-height:1;cursor:pointer}
.cc-dup-close:hover{background:color-mix(in srgb,var(--cc-field) 80%,transparent);color:var(--cc-text)}
.cc-dup-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:8px 14px;border-bottom:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);font-size:.8em;color:var(--cc-dim)}
.cc-dup-perpage{display:inline-flex;align-items:center;gap:6px}
.cc-dup-perpage input{width:56px;padding:3px 6px;border-radius:7px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:var(--cc-field);color:var(--cc-text);font:inherit}
.cc-dup-legend{display:inline-flex;gap:8px;margin-left:auto}
.cc-dup-mark{padding:1px 7px;border-radius:5px;font-size:.94em;background:color-mix(in srgb,#3fa45b 24%,transparent)}
.cc-dup-mark-b{background:color-mix(in srgb,#d9534f 22%,transparent)}
.cc-dup-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.cc-dup-foot{display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent)}
.cc-dup-pager{display:flex;align-items:center;justify-content:center;gap:8px;font-size:.8em;color:var(--cc-dim)}
.cc-dup-card{border:1px solid color-mix(in srgb,var(--cc-border) 45%,transparent);border-radius:12px;padding:10px;background:color-mix(in srgb,var(--cc-field) 40%,transparent)}
.cc-dup-card.is-resolved{border-color:color-mix(in srgb,var(--cc-accent) 45%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 28%,transparent)}
.cc-dup-card-head{display:flex;align-items:center;gap:8px;font-size:.82em;margin-bottom:8px;color:var(--cc-dim)}
.cc-dup-badge{padding:1px 8px;border-radius:999px;font-size:.9em;font-weight:700;border:1px solid color-mix(in srgb,var(--cc-accent) 50%,var(--cc-border));color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-dup-range{font-weight:600;color:var(--cc-text)}
.cc-dup-count{opacity:.7}
.cc-dup-done{margin-left:auto;font-weight:700;color:var(--cc-accent)}
.cc-dup-cols{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}
.cc-dup-col{display:flex;flex-direction:column;gap:6px;min-width:0;border:1px solid color-mix(in srgb,var(--cc-border) 30%,transparent);border-radius:10px;padding:8px;background:color-mix(in srgb,var(--cc-surface) 30%,transparent)}
.cc-dup-col-head{display:flex;align-items:center;gap:6px;font-size:.76em;color:var(--cc-dim);white-space:nowrap}
.cc-dup-col-head>span{overflow:hidden;text-overflow:ellipsis}
.cc-dup-text{margin:0;max-height:200px;overflow:auto;font-size:.8em;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--cc-text);cursor:text;border:1px dashed transparent;border-radius:8px;padding:4px 6px;transition:border-color .15s ease,background .15s ease}
.cc-dup-text:hover{border-color:color-mix(in srgb,var(--cc-accent) 40%,transparent);background:color-mix(in srgb,var(--cc-accent-soft) 18%,transparent)}
.cc-dup-text ins{background:color-mix(in srgb,#3fa45b 26%,transparent);text-decoration:none;border-radius:3px}
.cc-dup-text del{background:color-mix(in srgb,#d9534f 24%,transparent);text-decoration:none;border-radius:3px;opacity:.85}
.cc-dup-editor{width:100%;min-height:170px;padding:8px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 55%,transparent);background:var(--cc-field);color:var(--cc-text);font:inherit;font-size:.8em;line-height:1.6;resize:vertical}
.cc-dup-edit-actions,.cc-dup-card-actions,.cc-dup-col-foot,.cc-dup-merge-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.cc-dup-card-actions{margin-top:8px}
.cc-dup-btn{padding:4px 11px;min-height:28px;border-radius:8px;border:1px solid color-mix(in srgb,var(--cc-border) 60%,transparent);background:color-mix(in srgb,var(--cc-field) 75%,transparent);color:var(--cc-text);font:inherit;font-size:.78em;font-weight:600;cursor:pointer;transition:filter .15s ease}
.cc-dup-btn:hover{filter:brightness(1.07)}
.cc-dup-btn-primary{border-color:color-mix(in srgb,var(--cc-accent) 55%,var(--cc-border));color:var(--cc-accent);background:var(--cc-accent-soft)}
.cc-dup-link{border:none;background:transparent;color:var(--cc-accent);font:inherit;font-size:.94em;font-weight:600;cursor:pointer;padding:0 2px;margin-left:auto}
.cc-dup-kept{margin-top:6px;padding:8px;border-radius:8px;font-size:.8em;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto;background:color-mix(in srgb,var(--cc-surface) 45%,transparent);border:1px solid color-mix(in srgb,var(--cc-border) 25%,transparent)}
.cc-dup-merge{margin-top:8px;padding:8px;border-radius:10px;border:1px dashed color-mix(in srgb,var(--cc-accent) 45%,var(--cc-border));background:color-mix(in srgb,var(--cc-accent-soft) 30%,transparent);display:flex;flex-direction:column;gap:6px}
.cc-dup-merge-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;font-size:.8em;font-weight:700}
.cc-dup-merge-view{min-height:120px;background:var(--cc-field);border-color:color-mix(in srgb,var(--cc-border) 40%,transparent);border-style:solid}

/* ===== 体检面板 ===== */
.cc-health{margin-bottom:12px;padding:10px 12px;border-radius:12px;border:1px solid color-mix(in srgb,var(--cc-border) 40%,transparent);background:color-mix(in srgb,var(--cc-field) 55%,transparent)}
.cc-health-head{display:flex;align-items:center;gap:8px;font-size:.84em;font-weight:600;color:var(--cc-text)}
.cc-health-dot{flex:0 0 auto;width:8px;height:8px;border-radius:999px;background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 18%,transparent)}
.cc-health-dot.ok{color:#4f9d6b}
.cc-health-dot.warn{color:#c9973f}
.cc-health-dot.danger{color:#c0503f}
.cc-health-title{flex:1 1 auto;min-width:0;line-height:1.5}
.cc-health-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed color-mix(in srgb,var(--cc-border) 35%,transparent)}
.cc-health-icon{flex:0 0 auto;width:3px;align-self:stretch;min-height:16px;border-radius:999px;background:color-mix(in srgb,var(--cc-dim) 45%,transparent)}
.cc-health-row[data-sev="danger"] .cc-health-icon{background:#c0503f}
.cc-health-row[data-sev="warning"] .cc-health-icon{background:#c9973f}
.cc-health-text{flex:1 1 150px;min-width:0;font-size:.8em;line-height:1.55;color:var(--cc-dim)}
.cc-health-row .cc-status-floor-btn{margin-left:auto}
.cc-health-fold{margin-top:8px;padding:2px 0;border:none;background:transparent;color:var(--cc-dim);font:inherit;font-size:.78em;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.cc-health-fold:hover{color:var(--cc-accent)}
/* 顺序软锁：第一项实心主按钮，排队项描边弱化，但都点得动 */
.cc-health-row[data-next="1"] .cc-health-icon{background:var(--cc-accent)}
.cc-health-row .cc-status-floor-btn.is-next{border-color:var(--cc-accent);background:var(--cc-accent);color:color-mix(in srgb,var(--cc-bg) 88%,#000);box-shadow:0 2px 8px color-mix(in srgb,var(--cc-accent) 26%,transparent)}
.cc-health-row[data-next="0"] .cc-status-floor-btn{background:transparent;opacity:.76}
.cc-health-row[data-next="0"] .cc-status-floor-btn:hover{opacity:1}
.cc-health-info[hidden]{display:none!important}

/* 选中色改用主题黄，替换浏览器默认蓝 */
#cc-cumulative-summary::selection,.cc-textarea::selection{background:color-mix(in srgb,#e2b256 40%,transparent);color:inherit}
#cc-cumulative-summary::-moz-selection,.cc-textarea::-moz-selection{background:color-mix(in srgb,#e2b256 40%,transparent);color:inherit}

/* Theme grid */
.cc-theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px}
.cc-theme-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid color-mix(in srgb,var(--cc-border) 50%,transparent);border-radius:12px;padding:8px 10px;background:color-mix(in srgb,var(--cc-field) 90%,transparent);color:var(--cc-text);cursor:pointer;min-height:36px;transition:border-color .15s}
.cc-theme-btn.active{border-color:var(--cc-accent);background:var(--cc-accent-soft)}.cc-theme-btn:hover{filter:brightness(1.1)}
.cc-theme-swatch{width:16px;height:16px;border-radius:999px;flex-shrink:0}.cc-theme-label{font-size:12px;font-weight:600}

/* Sidebar */
.cc-sb-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.cc-sb-check{display:flex;flex-direction:column;gap:4px;padding:6px 0}
.cc-sb-check-label{display:flex;align-items:center;gap:8px;font-weight:600;font-size:.92em;cursor:pointer}
.cc-sb-check-desc{font-size:.82em;opacity:.55;line-height:1.45;padding-left:26px}

/* ===== Tablet / constrained viewport ===== */
@media(max-width:1180px),(max-height:820px),(pointer:coarse){
    .cc-overlay{align-items:flex-start;justify-content:center;overflow-y:auto;padding:calc(env(safe-area-inset-top,0px) + 12px) max(12px, env(safe-area-inset-right,0px)) calc(env(safe-area-inset-bottom,0px) + 12px) max(12px, env(safe-area-inset-left,0px))}
    .cc-modal{max-height:calc(100dvh - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px) - 24px)}
}

/* ===== Mobile ===== */
@media(max-width:720px){
    .cc-trigger{right:max(10px, env(safe-area-inset-right, 0px));top:calc(82vh - 22px);top:calc(82dvh - 22px);bottom:auto}
    .cc-overlay{align-items:flex-start;justify-content:center;padding:calc(env(safe-area-inset-top,0px) + 8px) 10px 12px}
    /* 手机端整块垂直居中：内容超高时自动贴顶可滚，不会顶出屏幕 */
    .cc-modal{width:min(92vw,390px);max-height:min(84dvh,760px);border-radius:16px;margin-block:auto}
    .cc-header{position:sticky;top:0;z-index:2;padding:12px 12px 8px}
    .cc-body{padding:10px 10px calc(env(safe-area-inset-bottom,0px) + 12px)}
    .cc-tabs{gap:6px;padding:8px 10px}
    .cc-tab{min-height:34px;font-size:12px}
    .cc-g2,.cc-g3,.cc-grid-2col,.cc-status-floors,.cc-token-grid{grid-template-columns:1fr}
    .cc-status-grid{grid-template-columns:1fr}
    .cc-theme-grid{grid-template-columns:repeat(2,1fr)}
    .cc-card{padding:10px}
    /* 块间距不再单独收窄，和桌面同为 12px；这里只把折叠条的文字左起点收到 23px，
       四类标题（顶级卡 / 分组头 / 请求日志 / 手写说明）仍然共用一条竖线 */
    .cc-page>.cc-card>.cc-card-head{padding-left:2px}
    .cc-page[data-cc-page="settings"]>.cc-card.cc-flat>.cc-card-head{padding:10px 8px 10px 6px}
    .cc-group-head{padding:12px}
    .cc-group .cc-card-head{padding:10px 8px 10px 9px}
    .cc-manual summary{padding-left:13px}
    .cc-actions,.cc-action-row{gap:6px}
    .cc-btn{padding:7px 12px;font-size:12px;min-height:40px}
    /* 主操作给足热区，次要按钮维持 36，避免整行被撑成两排 */
    .cc-btn.cc-btn-accent,.cc-page[data-cc-page="workspace"] #cc-generate-draft{min-height:40px}
    .cc-fs-overlay{border-radius:16px}
    .cc-fs-header{padding:10px 12px}
    .cc-fs-textarea{padding:10px 12px!important;font-size:.85em!important}
    .cc-fullscreen-btn{top:6px;right:6px;width:26px;height:26px;font-size:10px}
    .cc-search-bar{flex-wrap:wrap}
    .cc-search-bar .cc-input{min-width:100%;margin-bottom:4px}
    .cc-status-floor-item{font-size:.9em;padding:8px 10px}
    .cc-status-floor-btn{min-height:30px;padding:3px 11px;font-size:.82em}
    /* 移动端：搜索独占一行，工具组落到第二行右侧 */
    .cc-search-row{row-gap:6px}
    .cc-search-input{flex:1 1 100%;min-width:0}
    .cc-search-nav{margin-right:auto}
    .cc-undo-group{margin-left:auto}
    .cc-icon-btn{width:36px;height:36px}
    .cc-status-floor-values{justify-content:flex-start}
    .cc-status-floor-item{flex-wrap:wrap}
    .cc-status-floor-label{flex:1 1 100%}
    .cc-dup-pair{grid-template-columns:1fr}
    .cc-dup-cols{grid-template-columns:1fr}
    .cc-dup-modal{width:100%;max-height:92%;border-radius:16px 16px 0 0;border-bottom:none}
    .cc-dup-overlay{align-items:flex-end;padding:0}
    .cc-dup-foot{padding-bottom:calc(env(safe-area-inset-bottom,0px) + 10px)}
    .cc-dup-text{max-height:150px}
    .cc-dup-head{font-size:.88em}
    .cc-dup-body{padding:10px}
    .cc-dup-legend{display:none}
    /* 体检行：手机上按钮换到下一行，避免挤压文字 */
    .cc-health-row{gap:6px}
    .cc-health-text{flex:1 1 100%}
    .cc-health-row .cc-status-floor-btn{margin-left:0;min-height:30px}
    .cc-health{padding:10px}
}
`;


