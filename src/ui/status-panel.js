import { t } from "../i18n.js";
import { getCurrentChatId, getChatMessages } from "../core/context.js";
import { getSettings, isIndependentApiConfigured } from "../state/settings-store.js";
import {
    getLatestActiveDraft,
    listApprovedRanges,
    listDrafts,
} from "../state/chat-segment-store.js";
import {
    getChangedRanges,
    getHiddenRanges,
    getPendingRanges,
    getSummarizedRanges,
} from "../services/range-state-service.js";

// 小熊猫专门用来把 range 原样显示
function formatRangesForDisplay(ranges) {
    if (!ranges || ranges.length === 0) return "(none)";

    // 1. 如果是数组，遍历拼接
    if (Array.isArray(ranges)) {
        return ranges
            .map((r) => {
                const start = r.startMes !== undefined ? r.startMes : r.start;
                const end = r.endMes !== undefined ? r.endMes : r.end;
                if (start === undefined || end === undefined) return "?(未知)";
                return `${start}-${end}`;
            })
            .join(", ");
    }

    // 2. 如果是单个对象
    if (typeof ranges === "object") {
        const start =
            ranges.startMes !== undefined ? ranges.startMes : ranges.start;
        const end = ranges.endMes !== undefined ? ranges.endMes : ranges.end;
        if (start === undefined || end === undefined) return "?(未知)";
        return `${start}-${end}`;
    }
    return "(none)";
}

export function refreshStatusPanel() {
    const box = document.getElementById("cc-status-box");
    if (!box) {
        return;
    }

    const settings = getSettings();
    const ranges = listApprovedRanges();
    const drafts = listDrafts();
    const activeDraft = getLatestActiveDraft();
    const approved = ranges.length;
    const changed = ranges.filter((r) => r.changed).length;
    const ready = isIndependentApiConfigured(settings);

    const chatId = getCurrentChatId() || t("status.chatIdNone");
    const msgCount = getChatMessages().length - 1; // 37条消息显示为 36楼

    const summarized = formatRangesForDisplay(getSummarizedRanges());
    const hidden = formatRangesForDisplay(getHiddenRanges());
    const pending = formatRangesForDisplay(getPendingRanges());
    const changedFloors = formatRangesForDisplay(getChangedRanges());

    box.innerHTML = `
      <div class="cc-status-grid">
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.chatId")}</div>
          <div class="cc-status-row"><span>${t("status.chatId")}</span><strong>${esc(chatId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.messageCount")}</span><strong>${msgCount}</strong></div>
          <div class="cc-status-row"><span>${t("status.draftCount")}</span><strong>${drafts.length}</strong></div>
          <div class="cc-status-row"><span>${t("status.activeDraft")}</span><strong>${esc(activeDraft ? activeDraft.id.slice(-8) : t("status.activeDraftNone"))}</strong></div>
        </div>
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.approvedCount")}</div>
          <div class="cc-status-row"><span>${t("status.approvedCount")}</span><strong>${approved}</strong></div>
          <div class="cc-status-row"><span>${t("status.changedCount")}</span><strong>${changed}</strong></div>
          <div class="cc-status-row"><span>${t("status.autoInject")}</span><strong class="${settings.autoInjectApproved ? "cc-status-on" : ""}">${settings.autoInjectApproved ? t("status.on") : t("status.off")}</strong></div>
        </div>
        <div class="cc-status-section">
          <div class="cc-status-heading">${t("status.providerMode")}</div>
          <div class="cc-status-row"><span>${t("status.providerMode")}</span><strong>${settings.summaryGenerationMode}</strong></div>
          <div class="cc-status-row"><span>${t("status.independentReady")}</span><strong class="${ready ? "cc-status-on" : ""}">${ready ? t("status.yes") : t("status.no")}</strong></div>
          <div class="cc-status-row"><span>${t("status.promptProfile")}</span><strong>${esc(settings.promptProfileId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.stylePatch")}</span><strong>${esc(settings.stylePatchId)}</strong></div>
          <div class="cc-status-row"><span>${t("status.contentCompatibilityPatch")}</span><strong class="${settings.contentCompatibilityPatchEnabled ? "cc-status-on" : ""}">${settings.contentCompatibilityPatchEnabled ? t("status.on") : t("status.off")}</strong></div>
        </div>
      </div>
      <div class="cc-status-floors">
        ${floorStatusItem(t("status.summarizedFloors"), summarized)}
        ${floorStatusItem(t("status.hiddenFloors"), hidden)}
        ${floorStatusItem(t("status.pendingFloors"), pending)}
        ${floorStatusItem(t("status.changedFloors"), changedFloors, { danger: changedFloors !== "(none)" })}
      </div>`;
}

function floorStatusItem(label, value, { danger = false } = {}) {
    const empty = value === "(none)";
    const valueClass = [
        "cc-status-floor-value",
        empty ? "cc-status-floor-empty" : "cc-status-floor-range",
        danger ? "cc-status-floor-danger" : "",
    ].filter(Boolean).join(" ");
    return `<div class="cc-status-floor-item"><span>${esc(label)}</span><span class="${valueClass}">${esc(value)}</span></div>`;
}

function esc(s) {
    return String(s || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
