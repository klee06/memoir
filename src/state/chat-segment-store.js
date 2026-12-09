import {
    ensureChatStore,
    getChatMessages,
    getCurrentChatKey,
} from "../core/context.js";
import { hashMessageRange } from "../services/segment-hash-service.js";
import { ensureAutomation } from "./automation-store.js";
import { saveMetadataDebounced } from "/scripts/extensions.js";

const runtimeDrafts = [];
function migrateLegacyData() {
    const store = ensureChatStore();

    if (!store.approvedRanges || store.approvedRanges.length === 0) return; // 没数据，不处理

    // 🐼 智能探测：如果第一个区间从 1 开始，说明是旧数据（老师原版1索引）
    // 如果从 0 开始，说明是新数据（你的0索引版），直接跳过
    const firstRange = store.approvedRanges[0];
    if (firstRange.startMes === 0 && firstRange.startFloor === 0) {
        return; // 已经是 0 索引了，不需要处理
    }

    // 下面开始执行楼层减 1 的逻辑...

    // 1. 把总结正文里写死的 “(楼 1-210)” 改为 “(楼 0-209)”
    const fixText = (text) => {
        if (!text) return text;
        return text.replace(/\(楼\s*(\d+)-(\d+)\)/g, (match, start, end) => {
            const newStart = Math.max(0, Number(start) - 1);
            const newEnd = Math.max(0, Number(end) - 1);
            return `(楼 ${newStart}-${newEnd})`;
        });
    };

    store.cumulativeSummary = fixText(store.cumulativeSummary);
    store.approvedBaselineSummary = fixText(store.approvedBaselineSummary);

    // 2. 升级已确认楼层区间
    if (store.approvedRanges && store.approvedRanges.length > 0) {
        const messages = getChatMessages();
        for (const range of store.approvedRanges) {
            range.startMes = Math.max(0, range.startMes - 1);
            range.endMes = Math.max(0, range.endMes - 1);
            range.startFloor = range.startMes;
            range.endFloor = range.endMes;

            if (range.title) {
                range.title = range.title.replace(
                    /\(楼\s*(\d+)-(\d+)\)/g,
                    `(楼 ${range.startMes}-${range.endMes})`,
                );
            }

            const sourceMessages = messages.slice(
                range.startMes,
                range.endMes + 1,
            );
            hashMessageRange(sourceMessages, range.hashVersion || 2).then(
                (newHash) => {
                    range.sourceHash = newHash;
                },
            );
        }
    }

    // 3. 升级基线区间
    if (
        store.approvedBaselineRanges &&
        store.approvedBaselineRanges.length > 0
    ) {
        for (const range of store.approvedBaselineRanges) {
            range.startMes = Math.max(0, range.startMes - 1);
            range.endMes = Math.max(0, range.endMes - 1);
            range.startFloor = range.startMes;
            range.endFloor = range.endMes;
            if (range.title) {
                range.title = range.title.replace(
                    /\(楼\s*(\d+)-(\d+)\)/g,
                    `(楼 ${range.startMes}-${range.endMes})`,
                );
            }
        }
    }

    // 4. 升级草稿
    if (store.pending && store.pending.range) {
        store.pending.range.startMes = Math.max(
            0,
            store.pending.range.startMes - 1,
        );
        store.pending.range.endMes = Math.max(
            0,
            store.pending.range.endMes - 1,
        );
        store.pending.range.startFloor = store.pending.range.startMes;
        store.pending.range.endFloor = store.pending.range.endMes;
    }
    store.memoirDataVersion = 3; // 🐼 强行打上最新补丁
}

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
    return store.cumulativeSummary;
}

export function resetCumulativeSummaryToBaseline() {
    const store = ensureChatStore();
    store.cumulativeSummary = store.approvedBaselineSummary || "";
    store.approvedRanges = structuredClone(store.approvedBaselineRanges || []);
    store.updatedAt = Date.now();
    saveMetadataDebounced();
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
    return store.approvedRanges;
}

export function appendApprovedSummary(archiveSummary, rangeMeta) {
    const store = ensureChatStore();
    const block = String(archiveSummary || "").trim();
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
