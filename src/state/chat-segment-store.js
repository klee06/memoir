import {
    ensureChatStore,
    getChatMessages,
    getCurrentChatKey,
} from "../core/context.js";
import { ensureAutomation } from "./automation-store.js";
import { stripSummaryHeaderLines } from "../utils.js";
import { saveMetadataDebounced } from "/scripts/extensions.js";
import { requestRecord } from "../services/state-snapshot-service.js";

const runtimeDrafts = [];

export function listDrafts() {
    const key = getCurrentChatKey();
    const drafts = runtimeDrafts.filter((draft) => draft.chatKey === key);
    const pending = ensureAutomation(ensureChatStore(), key).pending;
    if (pending && !drafts.some((d) => d.id === pending.id))
        drafts.push(pending);
    return drafts;
}

export function getDraft(draftId) {
    return listDrafts().find((draft) => draft.id === draftId) || null;
}

export function getLatestActiveDraft() {
    return (
        listDrafts()
            .filter((draft) => draft.status === "draft")
            .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))[0] ||
        null
    );
}

export function saveDraftSegment(draft) {
    if (!draft.chatKey || draft.chatKey !== getCurrentChatKey())
        throw new Error("chat-changed");
    const index = runtimeDrafts.findIndex((item) => item.id === draft.id);

    if (index === -1) {
        runtimeDrafts.push(draft);
    } else {
        runtimeDrafts[index] = draft;
    }

    return draft;
}

export function updateDraftStatus(draftId, status) {
    const draft = getDraft(draftId);
    if (!draft) {
        return null;
    }

    draft.status = status;
    draft.updatedAt = Date.now();
    const state = ensureAutomation(ensureChatStore(), getCurrentChatKey());
    if (state.pending?.id === draft.id) {
        state.pending = null;
        saveMetadataDebounced();
    }
    return draft;
}

export function clearInactiveDrafts() {
    for (let index = runtimeDrafts.length - 1; index >= 0; index--) {
        if (runtimeDrafts[index].status !== "draft") {
            runtimeDrafts.splice(index, 1);
        }
    }
}

/**
 * 采纳 / 拒绝之后收尾：只留「还有效」的草稿，其余清掉。
 *
 * 有效 = 同聊天 + 仍是 draft + 区间没被已采纳的段覆盖。
 * 以前只终结当前那一条，别的一直挂在数组里，下一次刷新就会被
 * getLatestActiveDraft() 当成「最新待确认草稿」重新画到预览区 ——
 * 也就是「确认成功后闪一下，又冒出更早的草稿」。顺带把 hasDraft()
 * 一直为真、挡住自动化继续跑的问题一并解决。
 */
export function pruneDrafts(approvedRanges = []) {
    const key = getCurrentChatKey();
    const ranges = Array.isArray(approvedRanges) ? approvedRanges : [];
    // 草稿的区间有两套字段名（startMes/endMes 与 startFloor/endFloor 都有），
    // 被 compact 过的草稿可能只剩其中一套，所以两边都认。
    const span = (range) => {
        if (!range) return null;
        const start = Number(range.startMes ?? range.startFloor);
        const end = Number(range.endMes ?? range.endFloor);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
        return { start, end };
    };
    const overlaps = (range) => {
        const box = span(range);
        if (!box) return false;
        return ranges.some((item) => {
            const other = span(item);
            if (!other) return false;
            return other.start <= box.end && other.end >= box.start;
        });
    };

    const alive = runtimeDrafts.filter(
        (draft) =>
            draft.chatKey === key &&
            draft.status === "draft" &&
            !overlaps(draft.range),
    );
    // 只留最新一条有效的；更早的区间要么已覆盖，要么用户也不会再看
    alive.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    const survivor = alive[0] || null;

    for (let index = runtimeDrafts.length - 1; index >= 0; index -= 1) {
        const draft = runtimeDrafts[index];
        if (draft.chatKey !== key) continue;
        if (draft === survivor) continue;
        runtimeDrafts.splice(index, 1);
    }

    const state = ensureAutomation(ensureChatStore(), key);
    if (state.pending) {
        const kept = runtimeDrafts.some((d) => d.id === state.pending.id);
        if (!kept || overlaps(state.pending.range)) {
            state.pending = null;
            saveMetadataDebounced();
        }
    }

    return survivor;
}

/** 切聊天时把别的聊天的草稿副本丢掉，别让内存跟着聊天数一起涨 */
export function dropOtherChatDrafts() {
    const key = getCurrentChatKey();
    for (let index = runtimeDrafts.length - 1; index >= 0; index -= 1) {
        if (runtimeDrafts[index].chatKey !== key) runtimeDrafts.splice(index, 1);
    }
}

export function getCumulativeSummary() {
    const store = ensureChatStore();
    store.cumulativeSummary ||= "";
    return store.cumulativeSummary;
}

export function getApprovedBaselineSummary() {
    const store = ensureChatStore();
    store.approvedBaselineSummary ||= "";
    return store.approvedBaselineSummary;
}

export function saveCumulativeSummary(text) {
    assertHistoryAvailable(text);
    const store = ensureChatStore();
    store.cumulativeSummary = String(text || "").trim();

    // 🐼 直接去掉那个丧心病狂的正则替换！
    // 因为用户拉取时，前面的代码已经正确减过 1 了，这里再减一定会出事。
    store.memoirDataVersion = 3; // 确保版本号对
    store.updatedAt = Date.now();

    // 执行存盘
    saveMetadataDebounced();
    requestRecord("保存");
    return store.cumulativeSummary;
}

export function resetCumulativeSummaryToBaseline() {
    const store = ensureChatStore();
    store.cumulativeSummary = store.approvedBaselineSummary || "";
    store.approvedRanges = structuredClone(store.approvedBaselineRanges || []);
    store.updatedAt = Date.now();
    saveMetadataDebounced();
    requestRecord("恢复原版");
    return store.cumulativeSummary;
}

export function clearAllApprovedSummaries() {
    assertHistoryAvailable("");
    const store = ensureChatStore();
    store.cumulativeSummary = "";
    store.approvedBaselineSummary = "";
    store.approvedRanges = [];
    store.approvedBaselineRanges = [];
    store.updatedAt = Date.now();
    saveMetadataDebounced();
    requestRecord("清空全部");
}

function assertHistoryAvailable(nextText) {
    if (String(nextText || "").trim()) return;
    const messages = getChatMessages();
    if (
        listApprovedRanges().some(
            (range) =>
                (range.taskId || range.sourceTaskIds?.length) &&
                messages
                    .slice(range.startMes, range.endMes + 1)
                    .some((message) => message.is_system),
        )
    ) {
        throw Object.assign(new Error("hidden-history"), {
            code: "hidden-history",
        });
    }
}

export function listApprovedRanges() {
    const store = ensureChatStore();
    store.approvedRanges ||= [];
    return store.approvedRanges;
}

export function overwriteApprovedRanges(
    ranges,
    { updateBaseline = false } = {},
) {
    const store = ensureChatStore();
    store.approvedRanges = structuredClone(ranges || []);
    if (updateBaseline) {
        store.approvedBaselineRanges = structuredClone(store.approvedRanges);
    }
    store.updatedAt = Date.now();
    saveMetadataDebounced();
    requestRecord("写入区间");
    return store.approvedRanges;
}

export function appendApprovedSummary(archiveSummary, rangeMeta) {
    const store = ensureChatStore();
    const block = stripSummaryHeaderLines(archiveSummary);
    if (!block) {
        return getCumulativeSummary();
    }
    const nextIndex = (store.approvedRanges?.length || 0) + 1;
    const title = `【第${nextIndex}次总结】(楼 ${Number(rangeMeta.startMes)}-${Number(rangeMeta.endMes)})`;
    const titledBlock = `${title}\n${block}`;
    const current = getCumulativeSummary();
    store.cumulativeSummary = current
        ? `${current}\n\n${titledBlock}`
        : titledBlock;
    store.approvedBaselineSummary = store.cumulativeSummary;
    store.approvedRanges ||= [];
    store.approvedRanges.push({
        id: `range_${Date.now()}`,
        index: nextIndex,
        title,
        startMes: rangeMeta.startMes,
        endMes: rangeMeta.endMes,
        sourceHash: rangeMeta.sourceHash,
        hashVersion: rangeMeta.hashVersion || 2,
        changed: false,
        approvedAt: Date.now(),
    });
    store.approvedBaselineRanges = structuredClone(store.approvedRanges);
    store.updatedAt = Date.now();
    saveMetadataDebounced();
    requestRecord("采纳总结");
    return store.cumulativeSummary;
}

export function markApprovedRangeChanged(rangeId) {
    const range = listApprovedRanges().find((item) => item.id === rangeId);
    if (!range) {
        return null;
    }

    range.changed = true;
    saveMetadataDebounced();
    return range;
}

export function clearApprovedRangeChanged(rangeId) {
    const range = listApprovedRanges().find((item) => item.id === rangeId);
    if (!range) {
        return null;
    }

    range.changed = false;
    saveMetadataDebounced();
    return range;
}
