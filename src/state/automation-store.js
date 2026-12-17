import { stripSummaryHeaderLines } from "../utils.js";
import { requestRecord } from "../services/state-snapshot-service.js";
import {
    buildSummaryText,
    checkAlignment,
    headerFor,
    pairBlocksByFloors,
} from "../services/summary-blocks.js";
import { getSafeContext } from "../core/context.js";

export const AUTOMATION_DEFAULTS = Object.freeze({
    mode: "manual", batchSize: 20, keepRecent: 10, hideAfterApprove: false, paused: false,
});

/** 当前聊天是不是「从别的聊天分支出来的」 */
function isBranchChat() {
    try {
        const context = getSafeContext();
        const parent = String(context?.chatMetadata?.main_chat || "").trim();
        const current = String(context?.chatId || "").trim();
        return Boolean(parent) && parent !== current;
    } catch {
        return false;
    }
}

export function ensureAutomation(store, chatKey) {
    const previous = store.automation;
    // chatKey 为空 = 归属未知（没选聊天、聊天还在加载、切聊天的半路上）。
    // 这时绝不能判成「不属于这份存档」：那会把手里这份真实的 mode / pending /
    // journal 整份改写出厂默认，调用方紧接着一存盘，待审草稿就凭空没了。
    // 空 key 一律当作「本聊天的，别动」，等真 key 到了再补归属。
    const key = String(chatKey ?? "");
    const ownsIt =
        previous &&
        (!previous.ownerChatKey || !key || previous.ownerChatKey === key);
    if (previous && !ownsIt && isBranchChat()) {
        // 分支聊天：酒馆会把原聊天整套元数据（含自动化设置）复制过来，
        // 但 ownerChatKey 还是原聊天的 → 以前这里会整份重置成半自动，
        // 看起来就像"建了分支自动总结就没了"。改成只换归属、清掉
        // 属于原聊天的进行中任务，设置照旧继承。
        store.automation = {
            ...AUTOMATION_DEFAULTS,
            ...previous,
            schemaVersion: 1,
            ownerChatKey: key,
            pending: null,
            journal: null,
            reason: previous.paused === true ? String(previous.reason || "") : "",
            status: previous.paused === true ? "paused" : "idle",
        };
    } else if (previous && ownsIt) {
        // 老版本自己写的 automation 往往没有 ownerChatKey：认作本聊天的，
        // 补个归属就行，绝不能当成"别人的存档"整份重置掉。
        if (!previous.ownerChatKey && key) previous.ownerChatKey = key;
        if (previous.schemaVersion === undefined) previous.schemaVersion = 1;
    } else {
        store.automation = { ...AUTOMATION_DEFAULTS, schemaVersion: 1, ownerChatKey: key,
            pending: null, journal: null, reason: "", status: "idle" };
    }
    const state = store.automation;
    if (state.schemaVersion === undefined) {
        // 老版本自己写的 automation 没有 schemaVersion：
        // 以前这里直接判成 unsupported-state 并强制暂停，
        // 结果老聊天的自动总结永远停在"自动操作失败，已暂停"。
        // 字段能认就当 1 用，认不了才真暂停。
        const usable = ["manual", "draft", "auto-approve"].includes(state.mode);
        if (usable) {
            state.schemaVersion = 1;
        } else {
            return { ...AUTOMATION_DEFAULTS, paused: true,
                reason: "unsupported-state", status: "paused", ownerChatKey: key };
        }
    }
    if (state.schemaVersion !== 1) return { ...AUTOMATION_DEFAULTS, paused: true,
        reason: "unsupported-state", status: "paused", ownerChatKey: key };
    state.mode = ["manual", "draft", "auto-approve"].includes(state.mode) ? state.mode : "manual";
    state.batchSize = positiveInteger(state.batchSize, 20);
    state.keepRecent = positiveInteger(state.keepRecent, 10);
    state.hideAfterApprove = state.hideAfterApprove === true;
    state.paused = state.paused === true;
    return state;
}

function positiveInteger(value, fallback) {
    return Number.isSafeInteger(Number(value)) && Number(value) >= 1 ? Number(value) : fallback;
}

export function summarySnapshot(store) {
    return structuredClone({ cumulativeSummary: store.cumulativeSummary || "",
        approvedRanges: store.approvedRanges || [], approvedBaselineSummary: store.approvedBaselineSummary || "",
        approvedBaselineRanges: store.approvedBaselineRanges || [] });
}

export function sameSummary(store, snapshot) {
    return JSON.stringify(summarySnapshot(store)) === JSON.stringify(snapshot);
}

export function compactDraft(draft) {
    return { id: draft.id, chatKey: draft.chatKey, origin: "automation", status: "draft",
        range: structuredClone(draft.range), sourceHash: draft.sourceHash, hashVersion: draft.hashVersion,
        visibilitySignature: draft.visibilitySignature,
        createdAt: draft.createdAt, response: { archiveSummary: String(draft.response?.archiveSummary || ""),
            parseError: draft.response?.parseError ? "needs-review" : "" },
        providerInfo: { requestedMode: draft.providerInfo?.requestedMode, resolvedMode: draft.providerInfo?.resolvedMode,
            model: draft.providerInfo?.model || "", localFallbackUsed: !!draft.providerInfo?.localFallbackUsed,
            fallbackUsed: !!draft.providerInfo?.fallbackUsed, emptyRetryUsed: !!draft.providerInfo?.emptyRetryUsed } };
}

export function appendSummaryToStore(store, draft, taskId = null, options = {}) {
    if (taskId && store.approvedRanges?.some(r => r.taskId === taskId || r.sourceTaskIds?.includes(taskId))) return false;

    const startMes = Number(draft.range.startMes);
    const endMes = Number(draft.range.endMes);
    const body = stripSummaryHeaderLines(draft.response.archiveSummary);
    store.approvedRanges ||= [];

    const index = store.approvedRanges.length + 1;
    const title = `【第${index}次总结】(楼 ${startMes}-${endMes})`;
    const block = `${title}\n${body}`;
    const nextRange = {
        id: taskId || draft.id, taskId, index, title,
        startMes, endMes, sourceHash: draft.sourceHash,
        hashVersion: draft.hashVersion || 2, changed: false, approvedAt: Date.now(),
    };

    const previousText = String(store.cumulativeSummary || "");
    const combinedText = [previousText, block].filter(Boolean).join("\n\n");

    // 顺手自愈：补更早楼层时新记录会被追加到末尾，标题楼层和排列顺序就对不上。
    // 三道闸都过了才动：旧文本与旧区间已对齐、每段都能配到正文、排完复查一次。
    // options.reorder === false 时（总结区还有未保存的编辑）完全跳过，交给体检手动处理。
    if (options.reorder !== false && store.approvedRanges.length > 0) {
        const previousAligned = checkAlignment(previousText, store.approvedRanges).ok;
        if (previousAligned) {
            const combinedRanges = [...store.approvedRanges, nextRange];
            const ordered = combinedRanges
                .slice()
                .sort(
                    (a, b) =>
                        Number(a.startMes) - Number(b.startMes) ||
                        Number(a.endMes) - Number(b.endMes),
                );
            const { paired, missing } = pairBlocksByFloors(combinedText, ordered);
            if (missing === 0) {
                const nextBlocks = paired.map((item) => ({
                    startFloor: item.startFloor,
                    endFloor: item.endFloor,
                    body: item.body,
                }));
                const nextRanges = ordered.map((range, i) => ({
                    ...range,
                    index: i + 1,
                    title: headerFor(i + 1, Number(range.startMes), Number(range.endMes)),
                }));
                const nextText = buildSummaryText(nextBlocks);
                if (checkAlignment(nextText, nextRanges).ok) {
                    store.cumulativeSummary = nextText;
                    // 原地替换，保持数组引用不变（别处可能还攥着它）
                    store.approvedRanges.length = 0;
                    store.approvedRanges.push(...nextRanges);
                    store.approvedBaselineSummary = nextText;
                    store.approvedBaselineRanges = structuredClone(nextRanges);
                    requestRecord("采纳总结");
                    return true;
                }
            }
        }
    }

    store.cumulativeSummary = combinedText;
    store.approvedRanges.push(nextRange);
    store.approvedBaselineSummary = store.cumulativeSummary;
    store.approvedBaselineRanges = structuredClone(store.approvedRanges);
    // 采纳总结也是"总结区的一次改动"，必须能被撤销（这里同样走记录收口）
    requestRecord("采纳总结");
    return true;
}
