import {
    ensureChatStore,
    getChatMessages,
    getCurrentChatKey,
    getSafeContext,
} from "../core/context.js";
import { t, translateOperationError } from "../i18n.js";
import {
    getAutomationRuntime,
    withManualOperation,
} from "../services/automation-service.js";
import { runFusionCompression } from "../services/fusion-service.js";
import { syncInjectionPrompt } from "../services/injection-service.js";
import { getApprovedSummaryTokenStats } from "../services/summary-token-service.js";
import {
    clearAllApprovedSummaries,
    getApprovedBaselineSummary,
    getCumulativeSummary,
    listApprovedRanges,
    overwriteApprovedRanges,
    saveCumulativeSummary,
} from "../state/chat-segment-store.js";
import { debounce, notify } from "../utils.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";
import { enhanceAllTextareas } from "./panel.js";
import { refreshStatusPanel } from "./status-panel.js";
import { describeTokenStats, formatTokenValue } from "./token-stats-ui.js";
import { analyzeSummaryHealth, detectLegacyFloors } from "../services/health-check-service.js";
import {
    planRepair,
    planReorder,
    repairSummaryRecords,
    reorderSummaryBlocks,
    revealFloors,
} from "../services/summary-repair-service.js";
import { confirmAction } from "./confirm-dialog.js";
import { revalidateChangedRanges } from "../services/range-revalidate-service.js";
import { syncSegmentStaleState } from "../services/stale-detection-service.js";
import {
    inheritBranchMemory,
    markBranchNoticeSeen,
    previewParentMemory,
    sameParentContent,
} from "../services/branch-memory-service.js";
import { openDuplicatePanel } from "./duplicate-panel.js";
import {
    buildSummaryText,
    checkAlignment,
    headerFor,
    parseSummaryBlocks,
} from "../services/summary-blocks.js";
import {
    shiftFloorsInText,
    shiftedFloorRanges,
} from "../services/floor-shift-service.js";
import {
    beginEdit,
    commitStructuralChange,
    ensureHistory,
    historyState,
    markChanged,
    markFusionSnapshot,
    markResumePoint,
    redo,
    resetHistory,
    sealFusionSnapshot,
    undo,
} from "../services/state-snapshot-service.js";
import { onRefresh, onHealthRefresh } from "./refresh-bus.js";

let isFusing = false;
let isRepairing = false;
let lastSearchText = "";
let lastSearchPos = -1;
let tokenRenderVersion = 0;
let renderedChatKey = "";
let renderedFusing = false;
// 上一屏有没有画「操作锁卡死」提示。用来判断这次刷新要不要重画：
// 只比布尔值，不比秒数——秒数每次都变，比了就永远不会走早退。
let renderedLockVisible = false;
const unsavedEditors = new Map();

/**
 * 当前该不该显示「操作锁卡死」。
 * 融合执行中一律不显示：那是正常长跑，不是卡死。
 */
function currentLockState() {
    if (isFusing) return null;
    return getAutomationRuntime()?.stuck?.() || null;
}

export function hasUnsavedSummaryEdits() {
    const textarea = document.getElementById("cc-cumulative-summary");
    // 只看"内容真的不一样"，不把"输入框有焦点"当成未保存：
    // 点胶囊高亮会 focus 输入框，那种情况下不该弹"未保存"确认。
    return Boolean(
        document.querySelector(".cc-fs-overlay") ||
        (renderedChatKey === getCurrentChatKey() &&
            textarea &&
            textarea.value !== getCumulativeSummary()),
    );
}

export function refreshSegmentsPanel(force = false) {
    const root = document.getElementById("cc-segment-list");
    if (!root) return;
    // 这一屏马上要重建，旧标记和它的定时器一起收掉
    clearSegMarker(root.querySelector(".cc-ta-wrap"));
    const activeTextarea = root.querySelector("#cc-cumulative-summary");
    const chatKey = getCurrentChatKey();
    if (!force && activeTextarea && activeTextarea.value !== activeTextarea.dataset.savedValue) {
        unsavedEditors.set(renderedChatKey, activeTextarea.value);
        if (renderedChatKey === chatKey) {
            updateHistoryButtons(root);
            return;
        }
    }
    if (
        !force &&
        renderedChatKey === chatKey &&
        (document.querySelector(".cc-fs-overlay") ||
            (activeTextarea && document.activeElement === activeTextarea))
    ) {
        updateHistoryButtons(root);
        return;
    }
    const activeSearch = root.querySelector("#cc-summary-search");
    if (
        !force &&
        renderedChatKey === chatKey &&
        activeSearch &&
        document.activeElement === activeSearch
    ) {
        updateHistoryButtons(root);
        return;
    }

    const summary = getCumulativeSummary();
    const lockVisible = Boolean(currentLockState());
    if (
        !force &&
        activeTextarea &&
        renderedChatKey === chatKey &&
        activeTextarea.dataset.savedValue === summary &&
        renderedFusing === isFusing &&
        renderedLockVisible === lockVisible
    ) {
        // 界面不用重画，但"能不能撤/撤什么"必须跟着库里状态走
        ensureHistory();
        updateHistoryButtons(root);
        return;
    }
    renderedFusing = isFusing;
    renderedLockVisible = lockVisible;
    // 换聊天就重建历史：绝不能拿上一个聊天的快照去撤当前聊天。
    // 只清旧聊天的栈，别把新聊天已经持久化的历史一起删掉。
    if (renderedChatKey && renderedChatKey !== chatKey) resetHistory(renderedChatKey);
    renderedChatKey = chatKey;
    ensureHistory();

    root.innerHTML = `
      <style>
        @keyframes shake {
            0%, 100% { transform: translateX(0); }
            25% { transform: translateX(-3px) rotate(-5deg); }
            75% { transform: translateX(3px) rotate(5deg); }
        }
        @keyframes unlock {
            0% { transform: scale(1); }
            50% { transform: scale(1.2); }
            100% { transform: scale(1); }
        }
        .cc-lock-active { color: #e74c3c !important; animation: shake 0.3s ease-in-out; }
        .cc-unlock-anim { animation: unlock 0.3s ease-in-out; color: #2ecc71 !important; }
      </style>

      ${renderHealth()}
      <button id="cc-auto-migrate-btn" hidden></button>

      <div class="cc-body-meter">
        <span class="cc-body-meter-label">${esc(t("segments.tokenStats"))}</span>
        <strong id="cc-summary-body-tokens">...</strong>
        <span id="cc-summary-token-note" class="cc-body-meter-note">${esc(t("segments.tokenLoading"))}</span>
      </div>

      <div class="cc-search-bar">
        <div class="cc-search-input">
            <input id="cc-summary-search" class="cc-input" type="text" placeholder="${esc(t("segments.searchPlaceholder"))}" style="padding-right: 24px;">
            <i id="cc-clear-search" class="fa-solid fa-circle-xmark" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);cursor:pointer;opacity:0;transition:opacity .2s;font-size:14px;"></i>
        </div>
        <div class="cc-search-nav">
          <button id="cc-summary-search-prev" class="cc-icon-btn" title="${esc(t("segments.prevMatch"))}"><i class="fa-solid fa-chevron-up"></i></button>
          <button id="cc-summary-search-next" class="cc-icon-btn" title="${esc(t("segments.nextMatch"))}"><i class="fa-solid fa-chevron-down"></i></button>
          <span id="cc-summary-search-count" class="cc-search-count"></span>
        </div>
        <div class="cc-undo-group">
          <button id="cc-undo" class="cc-icon-btn" title="${esc(t("segments.undoHint"))}" disabled><i class="fa-solid fa-rotate-left"></i></button>
          <button id="cc-redo" class="cc-icon-btn" title="${esc(t("segments.redoHint"))}" disabled><i class="fa-solid fa-rotate-right"></i></button>
          <button id="cc-segment-tools-toggle" class="cc-icon-btn" title="${esc(t("segments.toolsHint"))}"><i class="fa-solid fa-screwdriver-wrench"></i></button>
        </div>
      </div>

      <div class="cc-seg-tools" id="cc-segment-tools" hidden>
        <div class="cc-seg-tools-head">
          <span>${esc(t("segments.segmentTools"))}</span>
          <span class="cc-hint">${esc(t("segments.segmentToolsHint"))}</span>
        </div>
        <div class="cc-seg-chips" id="cc-seg-chips"></div>
        <div class="cc-seg-tools-actions">
          <button class="cc-btn cc-btn-sm" id="cc-seg-delete" disabled>${esc(t("segments.deleteSegment"))}</button>
        </div>
      </div>

      <div class="cc-card cc-ta-wrap">
        <textarea id="cc-cumulative-summary" class="cc-textarea" style="min-height:320px;border:none;border-radius:14px;width:100%;box-sizing:border-box;">${esc(summary || "")}</textarea>
      </div>

      <div class="cc-actions">
        <button class="cc-btn" id="cc-cumulative-save">${esc(t("segments.save"))}</button>
        <button class="cc-btn" id="cc-cumulative-reset">${esc(t("segments.reset"))}</button>
        <button class="cc-btn cc-btn-accent" id="cc-cumulative-fuse" ${isFusing ? "disabled" : ""}>${esc(isFusing ? t("segments.fusing") : t("segments.fuse"))}</button>
        <button class="cc-btn" id="cc-cumulative-clear">${esc(t("segments.clear"))}</button>
      </div>`;

    const textarea = root.querySelector("#cc-cumulative-summary");
    textarea.dataset.savedValue = summary;
    if (unsavedEditors.has(chatKey))
        textarea.value = unsavedEditors.get(chatKey);

    bindActions(root);
    bindSearch(root);
    bindUndoRedo(root);
    bindSegmentTools(root);
    bindHealth(root);
    enhanceAllTextareas();

    // 🚨 一键继承：① 适配分支（清掉绑在旧聊天上的草稿与事务）② 适配旧版数据（楼层 1→0）
    root.querySelector("#cc-auto-migrate-btn")?.addEventListener(
        "click",
        async () => {
            const runtime = getAutomationRuntime();
            // 没有自动化运行时也不能拦：这只影响"先让在跑的任务退出"，不影响改楼层号
            if (!runtime) {
                console.warn("【Memoir】自动化未就绪，只做楼层迁移");
            }

            const ctx = getSafeContext();
            const oldData = ctx?.chatMetadata?.extensions?.chat_compactor;
            const currentSummary = getCumulativeSummary();
            const store = ensureChatStore();
            const chatKey = getCurrentChatKey();

            // 先让在跑的自动化任务退出，否则它会拿旧快照写回来
            runtime?.cancel();

            // ① 适配分支：pending / journal 里记的是旧聊天的 chatKey，
            //    不清掉的话采纳和自动检查会一直报 source-changed / stale-tab
            const config = runtime?.state?.();
            if (config) {
                config.ownerChatKey = chatKey;
                config.paused = false;
                config.reason = "";
                config.status = "idle";
                config.pending = null;
                config.journal = null;
            }

            // ② 适配旧版数据：分支里没有任何记忆时，才从旧档拉
            const pullFromOld =
                !currentSummary.trim() && Boolean(oldData?.cumulativeSummary);
            const sourceText = pullFromOld
                ? oldData.cumulativeSummary
                : currentSummary;
            const sourceRanges = pullFromOld
                ? oldData.approvedRanges || []
                : store.approvedRanges || [];
            const rangesNeedShift =
                !pullFromOld && Number(sourceRanges[0]?.startMes) > 0;

            // 开头已经是 0 的，下面两个函数一个字都不会改
            const migratedText = shiftFloorsInText(sourceText);
            const migratedRanges =
                pullFromOld || rangesNeedShift
                    ? shiftedFloorRanges(structuredClone(sourceRanges))
                    : null;
            const floorsChanged =
                migratedText !== sourceText || rangesNeedShift;

            if (!migratedText || !migratedText.trim()) {
                return notify("warning", "没有找到任何旧记忆数据。");
            }

            try {
                if (floorsChanged) beginEdit();
                if (floorsChanged) {
                    saveCumulativeSummary(migratedText);
                    if (migratedRanges) {
                        store.approvedRanges = migratedRanges;
                    }
                    store.approvedBaselineSummary = migratedText;
                    store.approvedBaselineRanges = structuredClone(
                        store.approvedRanges || [],
                    );
                    const mainTextarea = document.getElementById(
                        "cc-cumulative-summary",
                    );
                    if (mainTextarea) {
                        mainTextarea.value = migratedText;
                        mainTextarea.dataset.savedValue = migratedText;
                    }
                }
                store.memoirFloorOffsetApplied = true;

                // 立刻落盘：自动检查读的是聊天文件，晚一步就会读到旧 pending 而报 stale-tab
                await persistChatMetadata();
                if (floorsChanged) {
                    // 迁移是"换基准"（1 基准 → 0 基准）。跨基准撤销会把正文和区间拆散，
                    // 所以迁移完成后直接重置历史：迁移后的状态就是新的起点。
                    resetHistory(chatKey);
                }

                refreshHealthSection();
                refreshSegmentsPanel(true);
                // 修完必须再验一次：不验就报"清洗完毕"，行还挂着才是最坑的
                const still = detectLegacyFloors();
                if (still === "legacy") {
                    const { blocks } = parseSummaryBlocks(
                        getCumulativeSummary(),
                    );
                    notify(
                        "warning",
                        `正文首段还是 (楼 ${blocks[0]?.startFloor ?? "?"}-${blocks[0]?.endFloor ?? "?"})，和记录对不上，先点「修复记录」。`,
                    );
                } else if (floorsChanged) {
                    notify("success", "🎉 记忆清洗完毕！所有段落楼层已完美对齐！");
                } else {
                    notify("info", "已经是 0 基准，没有需要改的楼层号。");
                }
            } catch (e) {
                console.error("【Memoir】强行保存失败", e);
                notify("error", "强行保存失败: " + e.message);
            }
        },
    );
}

async function persistChatMetadata() {
    const ctx = getSafeContext();
    if (typeof ctx?.saveMetadata !== "function") return;
    try {
        await ctx.saveMetadata();
    } catch (error) {
        console.warn("【Memoir】立即保存聊天元数据失败", error);
    }
}

// ---- 体检面板：一行小结 + 按依赖顺序排列的问题 + 直达修复 ----
let healthInfoOpen = false;
// "第 N 步还没做完，先做第 M 步？"——同一聊天同一步骤只问一次，别每次点都弹
const confirmedSteps = new Set();

const FIX_LABEL = {
    migrate: "health.fixMigrate",
    normalize: "health.fixNormalize",
    reorder: "health.fixReorder",
    dedupe: "health.fixDedupe",
    overlap: "health.fixOverlap",
    revalidate: "health.fixRevalidate",
    inherit: "health.fixInherit",
    releaseLock: "health.fixReleaseLock",
};

function renderHealthRow(issue, step, isNext) {
    // 分支那条是"点一下对比"，不是"覆盖式同步"，文案分开
    const label =
        issue.code === "branchOk" ? "health.checkInherit" : FIX_LABEL[issue.fix];
    const button = label
        ? `<button type="button" class="cc-status-floor-btn${isNext ? " is-next" : ""}" data-fix="${issue.fix}">${esc(t(label))}</button>`
        : "";
    return `<div class="cc-health-row" data-sev="${issue.severity}" data-next="${isNext ? "1" : "0"}" data-step="${step}">
        <span class="cc-health-icon"></span>
        <span class="cc-health-text">${esc(t(`health.${issue.code}`, issue.params))}</span>
        ${button}
    </div>`;
}

function renderHealth() {
    const report = analyzeSummaryHealth();
    const issues = report.issues.slice();

    // 操作锁卡死：只有检测到（或刚被 busy 拦过）才出现，释放后自动消失
    const lockState = currentLockState();
    if (lockState) {
        const stageKey = `health.stage.${lockState.stage}`;
        const stageText = t(stageKey);
        issues.unshift({
            code: "lockStuck",
            severity: "warning",
            fix: "releaseLock",
            params: {
                stage: stageText === stageKey ? lockState.stage : stageText,
                seconds: lockState.seconds,
            },
        });
    }
    const isBranchRow = (issue) => String(issue.code).startsWith("branch");

    const severe = issues.filter(
        (issue) => issue.severity === "danger" || issue.severity === "warning",
    );
    // 分支提示单独一栏：不折叠、不计入"还有 N 项提示"，点一次就消失
    const branchInfo = issues.filter(
        (issue) => issue.severity === "info" && isBranchRow(issue),
    );
    const info = issues.filter(
        (issue) => issue.severity === "info" && !isBranchRow(issue),
    );
    const ranges = report.ranges.length;
    const blocks = report.blocks.length;

    const dotClass = issues.some((issue) => issue.severity === "danger")
        ? "danger"
        : severe.length
          ? "warn"
          : "ok";

    const title = severe.length
        ? t("health.summaryIssues", {
              count: severe.length,
              blocks,
              ranges,
          })
        : info.length
          ? t("health.summaryOkInfo", {
                blocks,
                ranges,
                count: info.length,
            })
          : t("health.summaryOk", { blocks, ranges });

    // 顺序软锁：只有第一个待修项是主按钮，其余排队（点了会先提醒，不硬禁用）
    const firstFix = severe.findIndex((issue) => Boolean(issue.fix));
    const rows = severe
        .map((issue, index) => renderHealthRow(issue, index + 1, index === firstFix))
        .join("");
    const branchRows = branchInfo
        .map((issue, index) =>
            renderHealthRow(issue, severe.length + index + 1, false),
        )
        .join("");
    const infoRows = info
        .map((issue, index) =>
            renderHealthRow(
                issue,
                severe.length + branchInfo.length + index + 1,
                false,
            ),
        )
        .join("");
    const fold = info.length
        ? `<button type="button" class="cc-health-fold" data-fold="1" data-count="${info.length}">
              ${esc(healthInfoOpen ? t("health.foldHide") : t("health.foldShow", { count: info.length }))}
           </button>
           <div class="cc-health-info" ${healthInfoOpen ? "" : "hidden"}>${infoRows}</div>`
        : "";

    return `<section class="cc-health" data-state="${dotClass}">
        <div class="cc-health-head">
            <span class="cc-health-dot ${dotClass}"></span>
            <span class="cc-health-title">${esc(title)}</span>
        </div>
        ${rows}${branchRows}${fold}
    </section>`;
}

/**
 * 只重绘体检这一块，不碰正文框。
 * refreshSegmentsPanel() 在"输入框有焦点 / 有未保存改动 / 开了全屏编辑"时会直接 return，
 * 用在修复之后就会出现"数据改了、那行还在、下一步还弹窗"。
 */
function refreshHealthSection() {
    const root = document.getElementById("cc-segment-list");
    const section = root?.querySelector("section.cc-health");
    if (!root || !section) return false;
    const holder = document.createElement("div");
    holder.innerHTML = renderHealth();
    const next = holder.firstElementChild;
    if (!next) return false;
    section.replaceWith(next);
    bindHealth(root);
    return true;
}

/**
 * 只重画体检区。手动操作收尾后用它：
 * 不重建整块面板，输入框内容和焦点都不受影响，
 * 也就不会因为「输入框有焦点」被早退逻辑整段跳过。
 */
export function refreshHealthOnly() {
    if (!refreshHealthSection()) refreshSegmentsPanel();
}

function bindHealth(root) {
    // 折叠只在本地切 hidden：不重绘面板，就不会因为"输入框有焦点"被整段跳过
    root.querySelector(".cc-health-fold")?.addEventListener("click", (event) => {
        const button = event.currentTarget;
        const count = Number(button.dataset.count) || 0;
        healthInfoOpen = !healthInfoOpen;
        const box = root.querySelector(".cc-health-info");
        if (box) box.hidden = !healthInfoOpen;
        button.textContent = healthInfoOpen
            ? t("health.foldHide")
            : t("health.foldShow", { count });
    });

    root.querySelectorAll("[data-fix]").forEach((button) => {
        button.addEventListener("click", async () => {
            // 释放操作锁：只清内存状态，不动数据，也就不走修复流程
            if (button.dataset.fix === "releaseLock") {
                getAutomationRuntime()?.release?.();
                refreshHealthSection();
                return;
            }
            const row = button.closest(".cc-health-row");
            const nextRow = root.querySelector('.cc-health-row[data-next="1"]');
            const nextFix = nextRow?.querySelector("[data-fix]")?.dataset.fix;
            // 和“下一步”是同一个动作时不必拦；只有跨步骤才提醒，且同一步只提醒一次
            if (
                row &&
                nextRow &&
                row !== nextRow &&
                nextRow.dataset.step &&
                nextFix !== button.dataset.fix
            ) {
                const stamp = `${getCurrentChatKey()}:${nextRow.dataset.step}`;
                if (!confirmedSteps.has(stamp)) {
                    const ok = await confirmAction({
                        message: t("health.lockedConfirm", {
                            step: nextRow.dataset.step,
                        }),
                    });
                    if (!ok) return;
                    confirmedSteps.add(stamp);
                }
            }
            void runHealthFix(root, button.dataset.fix, button);
        });
    });
}

async function runHealthFix(root, fix, button) {
    if (button.dataset.busy === "1") return;
    button.dataset.busy = "1";
    button.disabled = true;
    // 修复过程中禁止撤销：否则修复会把刚写回的内容又盖掉
    isRepairing = true;
    updateHistoryButtons(root);
    try {
        if (fix === "migrate") {
            root.querySelector("#cc-auto-migrate-btn")?.click();
            return;
        }

        if (fix === "inherit") {
            // 先读原聊天，拿到段数再问；不凭感觉覆盖
            const preview = await previewParentMemory();
            if (!preview.ok) {
                notify(
                    "warning",
                    preview.reason === "not-branch"
                        ? t("health.inheritNotBranch")
                        : preview.reason === "inconsistent"
                          ? t("health.inheritBroken", {
                                parent: preview.parent || "",
                            })
                          : t("health.inheritMissing", {
                                parent: preview.parent || "",
                            }),
                );
                return;
            }
            // 一致就只是"确认一下"：记下已确认，再只重绘体检，行立刻消失
            if (sameParentContent(preview.store)) {
                markBranchNoticeSeen();
                refreshHealthSection();
                refreshStatusPanel();
                notify("info", t("health.inheritSame"));
                return;
            }
            const ok = await confirmAction({
                message: t("health.inheritConfirm", {
                    parent: preview.parent,
                    theirs: preview.store.approvedRanges.length,
                    mine: ensureChatStore().approvedRanges.length,
                }),
            });
            if (!ok) return;
            const result = await inheritBranchMemory(preview.store);
            if (!result.ok) {
                notify(
                    "warning",
                    result.reason === "not-branch"
                        ? t("health.inheritNotBranch")
                        : t("health.inheritMissing", {
                              parent: preview.parent,
                          }),
                );
                return;
            }
            await syncInjectionPrompt();
            refreshInjectionDepthControl();
            refreshStatusPanel();
            refreshHealthSection();
            refreshSegmentsPanel(true);
            notify("success", t("health.inheritDone", { count: result.ranges }));
            return;
        }

        if (fix === "normalize") {
            if (hasUnsavedSummaryEdits()) {
                notify("warning", t("segments.saveBeforeDelete"));
                return;
            }
            // 旧格式先迁移：此时正文是 1 基准、记录是 0 基准，
            // 按记录重建会把每一段正文都配错楼层（正文变占位）。这是硬拦，不是建议。
            if (detectLegacyFloors() === "legacy") {
                notify("warning", t("health.legacyFirst"));
                refreshSegmentsPanel();
                return;
            }
            const plan = planRepair();
            if (!plan.changed) {
                notify("info", t("health.fixNothing"));
                refreshSegmentsPanel();
                return;
            }
            const ok = await confirmAction({
                message: t("health.fixNormalizeConfirm", {
                    ranges: plan.nextRanges.length,
                    dropped: plan.dropped.length,
                    missing: plan.missing,
                    orphans: plan.orphans,
                }),
            });
            if (!ok) return;
            const result = await repairSummaryRecords();
            await syncInjectionPrompt();
            refreshInjectionDepthControl();
            notify("success", t("health.fixNormalizeDone", { ranges: result.nextRanges.length }));
        }

        if (fix === "dedupe") {
            openDuplicatePanel();
            return;
        }

        if (fix === "overlap") {
            openDuplicatePanel({ mode: "overlap" });
            return;
        }

        if (fix === "reorder") {
            // 有未保存的编辑时结构一动，用户按位置改的那段就错位了
            if (hasUnsavedSummaryEdits()) {
                notify("warning", t("segments.saveFirst"));
                return;
            }
            const plan = planReorder();
            if (!plan.changed) {
                notify("info", t("health.fixNothing"));
                refreshHealthSection();
                return;
            }
            const ok = await confirmAction({
                message: t("health.fixReorderConfirm", {
                    ranges: plan.nextRanges.length,
                }),
            });
            if (!ok) return;
            const result = await reorderSummaryBlocks();
            await syncInjectionPrompt();
            refreshInjectionDepthControl();
            notify(
                "success",
                t("health.fixReorderDone", { ranges: result.nextRanges.length }),
            );
        }

        if (fix === "revalidate") {
            const result = await revalidateChangedRanges();
            if (result.failed > 0) {
                notify("warning", t("status.revalidatePartial", {
                    count: result.updated,
                    failed: result.failed,
                }));
            } else {
                notify("success", t("status.revalidateDone", { count: result.updated }));
            }
        }

        // 先独立重绘体检（不受焦点/未保存守卫影响），再尝试整体刷新胶囊
        refreshHealthSection();
        refreshStatusPanel();
        refreshSegmentsPanel();
    } catch (error) {
        notify("error", String(error?.message || error));
    } finally {
        button.dataset.busy = "";
        button.disabled = false;
        isRepairing = false;
        const host = document.getElementById("cc-segment-list");
        if (host) updateHistoryButtons(host);
    }
}

// ---- 撤回 / 重做 ----
function updateHistoryButtons(root) {
    const undoBtn = root.querySelector("#cc-undo");
    const redoBtn = root.querySelector("#cc-redo");
    if (!undoBtn || !redoBtn) return;
    const state = historyState();
    const blocked = isFusing || isRepairing;
    undoBtn.disabled = !state.canUndo || blocked;
    redoBtn.disabled = !state.canRedo || blocked;
    // 悬停就能看到"这一步撤的是什么"，不用点开
    const undoName = state.drifted ? t("segments.opPending") : state.undoLabel;
    undoBtn.title = state.canUndo && undoName
        ? `${t("segments.undoHint")}：${undoName}`
        : reasonHint(state.undoReason) || t("segments.undoHint");
    redoBtn.title = state.canRedo && state.redoLabel
        ? `${t("segments.redoHint")}：${state.redoLabel}`
        : reasonHint(state.redoReason) || t("segments.redoHint");
}

/** 按钮不可点时，把原因写进提示：只有一段总结和历史丢了，以前长得一模一样 */
function reasonHint(reason) {
    if (reason === "empty") return t("automation.history.undoEmpty");
    if (reason === "floor") return t("automation.history.undoFloor");
    if (reason === "end") return t("automation.history.redoEnd");
    return "";
}

function bindUndoRedo(root) {
    updateHistoryButtons(root);

    const run = async (kind) => {
        if (isFusing || isRepairing) {
            notify("warning", t("segments.busyOp"));
            return;
        }
        const runtime = getAutomationRuntime();
        if (runtime?.busy) {
            notify("warning", t("segments.busyNow"));
            return;
        }
        // 撤销会整份覆盖文本框，未保存的手改会直接丢，先问一句
        if (hasUnsavedSummaryEdits()) {
            const ok = await confirmAction({
                message: t("segments.undoUnsaved"),
                danger: true,
            });
            if (!ok) return;
        }
        let result;
        try {
            result = kind === "undo" ? undo() : redo();
        } catch (error) {
            notify("error", t("segments.historyFailed", {
                reason: String(error?.message || error),
            }));
            updateHistoryButtons(root);
            return;
        }
        if (!result.ok) {
            notify(
                "info",
                kind === "undo"
                    ? t("segments.noMoreHistory", { steps: result.maxSteps })
                    : t("segments.noMoreRedo"),
            );
            updateHistoryButtons(root);
            return;
        }

        // 写回后按真实消息重算 changed：绝不让旧快照里的"有变动"标记
        // 把自动化卡在 source-changed 上
        try {
            await syncSegmentStaleState();
        } catch {
            /* 重算失败不影响本次撤销的结果 */
        }

        // 整块重绘：文本、段落工具、体检、按钮状态一次性对齐，
        // 绝不允许出现"字回来了但胶囊还是旧的"这种半截状态。
        const text = getCumulativeSummary();
        const ta = root.querySelector("#cc-cumulative-summary");
        if (ta) {
            ta.value = text;
            ta.dataset.savedValue = text;
        }
        unsavedEditors.delete(getCurrentChatKey());
        refreshSegmentsPanel(true);
        await syncInjectionPrompt();
        refreshInjectionDepthControl();
        refreshStatusPanel();
        refreshSegmentsPanel(true);
        // 重绘会换掉整棵子树，闭包里的 root 已经脱链了：
        // 拿最新节点再对一次按钮，免得撤完"恢复"还是灰的。
        updateHistoryButtons(
            document.getElementById("cc-segment-list") || root,
        );

        const label = result.label || "";
        const count = Number(result.segments);
        if (label === "融合" && Number.isFinite(count)) {
            // 融合这种改动结构会变，光说"已撤销"看不出效果，把段数一起报出来
            notify(
                "success",
                kind === "undo"
                    ? t("segments.fusionUndone", { count })
                    : t("segments.fusionRedone", { count }),
            );
        } else if (kind === "undo") {
            notify("success", label
                ? t("segments.undoneWith", { label })
                : t("segments.undone"));
        } else {
            notify("success", label
                ? t("segments.redoneWith", { label })
                : t("segments.redone"));
        }
        if (result.automationResumed) {
            // 撤销"删除此段"后把自动化放回去，否则你会以为它坏了
            try {
                getAutomationRuntime()?.schedule?.(`undo-resume-${Date.now()}`);
            } catch {
                /* ignore */
            }
            notify("info", t("segments.automationResumed"));
        }
        if (result.verified === false) {
            notify("warning", t("segments.historyVerifyFailed"));
        }
    };

    root.querySelector("#cc-undo")?.addEventListener("click", () => void run("undo"));
    root.querySelector("#cc-redo")?.addEventListener("click", () => void run("redo"));
}

// ---- 段落工具（扳手） ----
let segmentSelection = { index: -1, from: 0, to: 0 };
let segmentToolsOpen = false;
// 正开着的融合弹层怎么取消：连点两次按钮时先把上一次收掉，
// 否则上一个 Promise 永远悬着，谁也拿不到结果
let fuseCancel = null;

function collectSegments(textarea) {
    const text = textarea.value;
    const { blocks } = parseSummaryBlocks(text);
    const segments = [];
    let cursor = 0;
    for (const block of blocks) {
        const header = `【第${block.index}次总结】(楼 ${block.startFloor}-${block.endFloor})`;
        const from = text.indexOf(header, cursor);
        if (from === -1) continue;
        let to = text.indexOf("【第", from + header.length);
        if (to === -1) to = text.length;
        segments.push({ ...block, from, to });
        cursor = from + header.length;
    }
    return segments;
}

/**
 * 融合范围确认：段落工具只负责段落管理，融合的范围在点按钮时再问。
 *
 * 数据的唯一来源是 store 里已确认的累计总结（也正是 runFusionCompression
 * 会去切的那份），不是编辑区的 textarea —— 两者在「改了没保存」时会对不上，
 * 按编辑区的段号去切 store 会融错段。这种情况直接拦住，让用户先确认。
 *
 * 返回 {start, end}；用户取消或被拦住返回 null。
 */
function askFuseRange(root) {
    const modal = document.getElementById("cc-modal");
    if (!modal) return Promise.resolve(null);

    // 上一次还开着就先收掉，避免两个弹层叠在一起、旧 Promise 悬着
    if (fuseCancel) fuseCancel();

    // 每次都先清干净，避免旧弹层残留把新的挡住
    modal.querySelectorAll("#cc-fuse-overlay").forEach((node) => node.remove());

    const textarea = root.querySelector("#cc-cumulative-summary");
    const storeText = getCumulativeSummary();
    const dirty = !!textarea && textarea.value !== storeText;
    const blocks = parseSummaryBlocks(storeText).blocks;

    const overlay = document.createElement("div");
    overlay.className = "cc-fuse-overlay";
    overlay.id = "cc-fuse-overlay";

    const box = document.createElement("div");
    box.className = "cc-fuse-box";

    const head = document.createElement("div");
    head.className = "cc-fuse-head";
    const title = document.createElement("strong");
    title.textContent = t("segments.fuseTitle");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cc-fuse-close";
    close.setAttribute("aria-label", t("segments.fuseCancel"));
    close.textContent = "×";
    head.append(title, close);

    box.appendChild(head);

    let settle = () => {};
    const finish = (value) => {
        fuseCancel = null;
        overlay.remove();
        settle(value);
    };
    fuseCancel = () => finish(null);
    close.addEventListener("click", () => finish(null));
    // 点遮罩空白处等同取消，手机上更好退
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) finish(null);
    });

    // 三种拦路情况共用同一个「说一句就退出」的小面板
    const showNotice = (message) => {
        const warn = document.createElement("div");
        warn.className = "cc-fuse-warn";
        warn.textContent = message;
        const foot = document.createElement("div");
        foot.className = "cc-fuse-foot";
        const ok = document.createElement("button");
        ok.type = "button";
        ok.className = "cc-btn cc-btn-sm";
        ok.textContent = t("segments.fuseDirtyOk");
        ok.addEventListener("click", () => finish(null));
        foot.appendChild(ok);
        box.append(warn, foot);
        overlay.appendChild(box);
        modal.appendChild(overlay);
        return new Promise((resolve) => {
            settle = resolve;
        });
    };

    // 拦路情况一：编辑区有未确认的改动
    if (dirty) return showNotice(t("segments.fuseDirty"));

    // 拦路情况二：还没有任何总结段
    if (!blocks.length) return showNotice(t("segments.fuseEmpty"));

    // 拦路情况三：段落与楼层记录对不上，service 那边也判定无效，先说清楚
    const ranges = listApprovedRanges();
    const mismatched =
        ranges.length !== blocks.length ||
        blocks.some((block, index) => {
            const range = ranges[index];
            return (
                !range ||
                block.startFloor !== range.startMes ||
                block.endFloor !== range.endMes
            );
        });
    if (mismatched) {
        return showNotice(
            t("segments.fuseMismatch", {
                blocks: blocks.length,
                ranges: ranges.length,
            }),
        );
    }

    const desc = document.createElement("div");
    desc.className = "cc-fuse-desc";
    const descMain = document.createElement("div");
    descMain.textContent = t("segments.fuseDesc");
    const descNote = document.createElement("div");
    descNote.className = "cc-fuse-note";
    descNote.textContent = t("segments.fusionRecoveryHint");
    desc.append(descMain, descNote);

    const buildSelect = (value) => {
        const select = document.createElement("select");
        select.className = "cc-input";
        blocks.forEach((block, index) => {
            const option = document.createElement("option");
            option.value = String(index + 1);
            option.textContent = t("segments.fuseOption", {
                // 用总结区里的真实序号，删过段之后数组下标会和它对不上
                index: block.index,
                start: block.startFloor,
                end: block.endFloor,
            });
            select.appendChild(option);
        });
        select.value = String(value);
        return select;
    };

    const fromField = document.createElement("label");
    fromField.className = "cc-field";
    const fromLabel = document.createElement("span");
    fromLabel.textContent = t("segments.fuseFrom");
    const fromSelect = buildSelect(1);
    fromField.append(fromLabel, fromSelect);

    const toField = document.createElement("label");
    toField.className = "cc-field";
    const toLabel = document.createElement("span");
    toLabel.textContent = t("segments.fuseTo");
    const toSelect = buildSelect(blocks.length);
    toField.append(toLabel, toSelect);

    const fields = document.createElement("div");
    fields.className = "cc-fuse-fields";
    fields.append(fromField, toField);

    const facts = document.createElement("div");
    facts.className = "cc-fuse-facts";

    const warnBox = document.createElement("div");
    warnBox.className = "cc-fuse-warn";
    warnBox.hidden = true;

    const foot = document.createElement("div");
    foot.className = "cc-fuse-foot";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cc-btn cc-btn-sm";
    cancel.textContent = t("segments.fuseCancel");
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "cc-btn cc-btn-sm cc-btn-accent";
    confirm.textContent = t("segments.fuseConfirm");
    foot.append(cancel, confirm);

    cancel.addEventListener("click", () => finish(null));

    /** 从 start 到 end 的段必须楼层首尾相接，service 那边也是这么卡的 */
    const gapAt = (start, end) => {
        for (let i = start + 1; i <= end; i += 1) {
            if (blocks[i].startFloor !== blocks[i - 1].endFloor + 1) {
                // 报真实的总结序号，不是数组下标
                return blocks[i].index;
            }
        }
        return -1;
    };

    const refresh = () => {
        const start = Number(fromSelect.value);
        const end = Number(toSelect.value);
        const count = end - start + 1;
        const coverFrom = blocks[start - 1]?.startFloor ?? 0;
        const coverTo = blocks[end - 1]?.endFloor ?? 0;

        facts.innerHTML = "";
        const resultLine = document.createElement("div");
        resultLine.textContent = t("segments.fuseResult", { count });
        const coverLine = document.createElement("div");
        coverLine.textContent = t("segments.fuseCover", {
            start: coverFrom,
            end: coverTo,
        });
        facts.append(resultLine, coverLine);

        const gap = start <= end ? gapAt(start - 1, end - 1) : -1;
        const inverted = start > end;

        if (inverted) {
            warnBox.hidden = false;
            warnBox.textContent = t("segments.fuseInverted");
            confirm.disabled = true;
            return;
        }
        if (gap > 0) {
            warnBox.hidden = false;
            warnBox.textContent = t("segments.fuseGap", { index: gap });
            confirm.disabled = true;
            return;
        }
        if (count < 2) {
            warnBox.hidden = false;
            warnBox.textContent = t("segments.fuseSingle");
            confirm.disabled = false;
            return;
        }
        warnBox.hidden = true;
        confirm.disabled = false;
    };

    fromSelect.addEventListener("change", () => {
        if (Number(toSelect.value) < Number(fromSelect.value)) {
            toSelect.value = fromSelect.value;
        }
        refresh();
    });
    toSelect.addEventListener("change", refresh);

    confirm.addEventListener("click", () => {
        const start = Number(fromSelect.value);
        const end = Number(toSelect.value);
        if (confirm.disabled || start > end) return;
        finish({ start, end });
    });

    box.append(desc, fields, facts, warnBox, foot);
    overlay.appendChild(box);
    modal.appendChild(overlay);
    refresh();

    return new Promise((resolve) => {
        settle = resolve;
    });
}

function bindSegmentTools(root) {
    const panel = root.querySelector("#cc-segment-tools");
    const toggle = root.querySelector("#cc-segment-tools-toggle");
    const chips = root.querySelector("#cc-seg-chips");
    const deleteBtn = root.querySelector("#cc-seg-delete");
    const textarea = root.querySelector("#cc-cumulative-summary");
    if (!panel || !toggle || !chips || !textarea) return;

    panel.hidden = !segmentToolsOpen;
    toggle.classList.toggle("active", segmentToolsOpen);

    const renderChips = () => {
        const segments = collectSegments(textarea);
        if (!segments.length) {
            chips.innerHTML = `<span class="cc-hint">${esc(t("segments.noSegments"))}</span>`;
            if (deleteBtn) deleteBtn.disabled = true;
            return;
        }
        chips.innerHTML = segments
            .map((segment, index) => {
                const active = index === segmentSelection.index ? " selected" : "";
                return `<button type="button" class="cc-seg-chip${active}" data-index="${index}">
                    <span class="cc-seg-chip-no">${segment.index}</span>
                    <span class="cc-seg-chip-range">${segment.startFloor}-${segment.endFloor}</span>
                </button>`;
            })
            .join("");
        chips.querySelectorAll(".cc-seg-chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                const index = Number(chip.dataset.index);
                segmentSelection = { index, from: 0, to: 0 };
                const segmentsNow = collectSegments(textarea);
                const target = segmentsNow[index];
                if (target) {
                    highlightSegment(textarea, target.from, target.to);
                    segmentSelection.from = target.from;
                    segmentSelection.to = target.to;
                }
                chips.querySelectorAll(".cc-seg-chip").forEach((item) => {
                    item.classList.toggle(
                        "selected",
                        Number(item.dataset.index) === index,
                    );
                });
                if (deleteBtn) deleteBtn.disabled = false;
            });
        });
    };

    toggle.addEventListener("click", () => {
        segmentToolsOpen = !segmentToolsOpen;
        panel.hidden = !segmentToolsOpen;
        toggle.classList.toggle("active", segmentToolsOpen);
        if (segmentToolsOpen) {
            renderChips();
        } else {
            segmentSelection = { index: -1, from: 0, to: 0 };
            clearSegMarker(textarea.closest(".cc-ta-wrap"));
        }
    });

    deleteBtn?.addEventListener("click", () => {
        void deleteSelectedSegment(root, segmentSelection.index, renderChips);
    });

    if (segmentToolsOpen) renderChips();
}

/**
 * 点胶囊定位某一段：黄色高亮 + 只滚动，不弹移动端键盘。
 * 做法：临时 readOnly 后聚焦（移动端只读框不弹键盘），选中态用主题黄。
 * 用户一旦点到框内要打字，就恢复可编辑并把高亮让给光标。
 */
let unlockEditor = null;

/**
 * 量出"第 index 个字符在 textarea 里视觉上排到第几行"。
 * 不能按 \n 数行：一段长总结会折行，越靠后的段误差越大，就滚到别处去了。
 * 做法是做一个和 textarea 同宽同字体的隐藏 div，把选区之前的文本灌进去，
 * 在末尾放一个 span，量它的位置。
 */
function measureCaretTop(textarea, index) {
    const cs = getComputedStyle(textarea);
    // 面板被隐藏时宽度是 0，量出来的位置没意义 → 让调用方走兜底
    if (!(textarea.clientWidth > 20)) return null;
    const mirror = document.createElement("div");
    const style = mirror.style;
    style.position = "absolute";
    style.top = "0";
    style.left = "-9999px";
    style.visibility = "hidden";
    style.pointerEvents = "none";
    style.boxSizing = "border-box";
    style.width = `${textarea.clientWidth}px`;
    style.height = "auto";
    style.overflow = "hidden";
    style.whiteSpace = "pre-wrap";
    style.wordWrap = "break-word";
    style.overflowWrap = "break-word";
    for (const key of [
        "fontFamily",
        "fontSize",
        "fontWeight",
        "fontStyle",
        "letterSpacing",
        "lineHeight",
        "textTransform",
        "textIndent",
        "paddingTop",
        "paddingRight",
        "paddingBottom",
        "paddingLeft",
        "borderTopWidth",
        "borderRightWidth",
        "borderBottomWidth",
        "borderLeftWidth",
        "borderStyle",
        "tabSize",
    ]) {
        style[key] = cs[key];
    }
    mirror.textContent = textarea.value.slice(0, Math.max(0, index));
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const top = marker.offsetTop - mirror.clientTop;
    mirror.remove();
    return top;
}

function highlightSegment(textarea, from, to) {
    if (unlockEditor) unlockEditor();

    textarea.readOnly = true;
    try {
        textarea.focus({ preventScroll: true });
    } catch {
        textarea.focus();
    }
    textarea.setSelectionRange(from, to);

    let top = null;
    try {
        top = measureCaretTop(textarea, from);
    } catch {
        top = null;
    }
    if (top === null || !Number.isFinite(top)) {
        // 兜底：老办法按行数估算
        const cs = getComputedStyle(textarea);
        const lineHeight = parseFloat(cs.lineHeight) || 20;
        const lines = textarea.value.slice(0, from).split("\n").length - 1;
        top = lines * lineHeight;
    }
    textarea.scrollTop = Math.max(
        0,
        top - Math.min(textarea.clientHeight / 3, 120),
    );

    // 手机端只读 textarea 的原生选区常常不显色，额外叠一条金框让人看得见跳到哪了
    paintSegMarker(textarea, from, to);

    const restore = () => {
        textarea.readOnly = false;
        // 高亮让位给光标：标记留着会盖在正在编辑的那几行上
        clearSegMarker(textarea.closest(".cc-ta-wrap"));
        document.removeEventListener("pointerdown", onOutside, true);
        textarea.removeEventListener("keydown", restore);
        if (unlockEditor === restore) unlockEditor = null;
    };
    const onOutside = (event) => {
        if (event.target === textarea) {
            // 点框内 = 想编辑：让位给光标，键盘该弹就弹
            restore();
            return;
        }
        restore();
    };

    unlockEditor = restore;
    document.addEventListener("pointerdown", onOutside, true);
    textarea.addEventListener("keydown", restore);
}

let segMarkerTimer = null;
let segMarkerCleanup = null;

function clearSegMarker(wrap) {
    if (segMarkerTimer) {
        clearTimeout(segMarkerTimer);
        segMarkerTimer = null;
    }
    if (segMarkerCleanup) {
        segMarkerCleanup();
        segMarkerCleanup = null;
    }
    wrap?.querySelectorAll(".cc-seg-marker").forEach((node) => node.remove());
}

/** 段首/段尾在正文里的纵向偏移；量不准就按行数估，绝不因为这步失败就不画。 */
function segMarkerOffsets(textarea, from, to) {
    const cs = getComputedStyle(textarea);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    let topFrom = null;
    let topTo = null;
    try {
        topFrom = measureCaretTop(textarea, from);
        topTo = measureCaretTop(textarea, to);
    } catch {
        topFrom = null;
        topTo = null;
    }
    if (topFrom === null || !Number.isFinite(topFrom)) {
        const lines = textarea.value.slice(0, from).split("\n").length - 1;
        topFrom = lines * lineHeight;
    }
    if (topTo === null || !Number.isFinite(topTo) || topTo <= topFrom) {
        topTo = topFrom + lineHeight;
    }
    return { topFrom, topTo, lineHeight };
}

/**
 * 在 textarea 上盖一条金色标记，1.8 秒后自己淡出。
 *
 * 位置一律用 getBoundingClientRect 对比，不碰 offsetParent ——
 * 手机上一换视口 offsetTop 的参照就可能变，标记会跑到别处、
 * 甚至高度算成负数，表现就是"点第二段什么都不亮"。
 * 滚动也不再删标记，只跟着重算，免得刚画上就被自己的滚动抹掉。
 */
function paintSegMarker(textarea, from, to) {
    const wrap = textarea.closest(".cc-ta-wrap");
    if (!wrap) return;
    clearSegMarker(wrap);

    const { topFrom, topTo, lineHeight } = segMarkerOffsets(textarea, from, to);
    const cs = getComputedStyle(textarea);
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const taRect = textarea.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const baseTop = taRect.top - wrapRect.top;
    const baseLeft = taRect.left - wrapRect.left;

    const marker = document.createElement("div");
    marker.className = "cc-seg-marker";

    const place = () => {
        const viewTop = baseTop + topFrom - textarea.scrollTop;
        const viewBottom = baseTop + topTo - textarea.scrollTop;
        const minTop = baseTop;
        const maxBottom = baseTop + textarea.clientHeight;
        let boxTop = Math.max(minTop, viewTop);
        let boxBottom = Math.min(maxBottom, viewBottom);
        if (boxBottom - boxTop < lineHeight) {
            // 段落在视野外、或者位置没量准：贴着可见区画一行。
            // 宁可位置糙一点，也不能让"点了没反应"成立。
            boxTop = Math.min(
                Math.max(minTop, viewTop),
                Math.max(minTop, maxBottom - lineHeight),
            );
            boxBottom = boxTop + lineHeight;
        }
        marker.style.top = `${boxTop}px`;
        marker.style.height = `${boxBottom - boxTop}px`;
        marker.style.left = `${baseLeft + padLeft - 2}px`;
        marker.style.width = `${Math.max(24, textarea.clientWidth - padLeft - padRight + 4)}px`;
    };

    place();
    wrap.appendChild(marker);

    const onScroll = () => {
        if (!marker.isConnected) return;
        place();
    };
    textarea.addEventListener("scroll", onScroll);
    segMarkerCleanup = () => textarea.removeEventListener("scroll", onScroll);

    segMarkerTimer = setTimeout(() => {
        segMarkerTimer = null;
        textarea.removeEventListener("scroll", onScroll);
        segMarkerCleanup = null;
        marker.classList.add("is-out");
        setTimeout(() => marker.remove(), 420);
    }, 1800);
}

async function deleteSelectedSegment(root, index, rerenderChips) {
    if (index < 0) {
        notify("info", t("segments.selectSegmentFirst"));
        return;
    }
    if (hasUnsavedSummaryEdits()) {
        notify("warning", t("segments.saveBeforeDelete"));
        return;
    }

    const store = ensureChatStore();
    const ranges = store.approvedRanges || [];
    const summary = getCumulativeSummary();
    const check = checkAlignment(summary, ranges);
    if (!check.ok) {
        notify("warning", t("segments.textMismatch"));
        return;
    }

    const target = ranges[index];
    if (!target) return;
    const confirmed = await confirmAction({
        message: t("segments.confirmDelete", { start: target.startMes, end: target.endMes }),
        danger: true,
    });
    if (!confirmed) return;

    // 先放回原文再改结构：否则删到只剩最后一段时，
    // 保存空文本会被"原文仍被隐藏"的保护拦住，删除必然失败。
    await revealFloors(target.startMes, target.endMes);

    try {
        await commitStructuralChange(t("segments.opDelete"), async () => {
            // 必须在这里重新读一遍：revealFloors() 会 await 存盘，
            // 期间库对象可能已经被 ST 换掉，用函数开头抓的旧引用会写丢。
            const storeNow = ensureChatStore();
            const summaryNow = String(storeNow.cumulativeSummary || "");
            const rangesNow = storeNow.approvedRanges || [];
            const blocks = parseSummaryBlocks(summaryNow).blocks.map((block) => ({
                startFloor: block.startFloor,
                endFloor: block.endFloor,
                body: block.body,
            }));
            if (blocks.length !== rangesNow.length) {
                throw Object.assign(new Error("segment-mismatch"), {
                    code: "segment-mismatch",
                });
            }
            blocks.splice(index, 1);
            const nextRanges = rangesNow
                .filter((_, i) => i !== index)
                .map((range, i) => ({
                    ...range,
                    index: i + 1,
                    title: headerFor(i + 1, range.startMes, range.endMes),
                }));
            saveCumulativeSummary(buildSummaryText(blocks));
            overwriteApprovedRanges(nextRanges);
        });

        // 删掉的那一段会回到待总结，默认顺手把自动化停一下，避免它立刻又长回来
        const runtime = getAutomationRuntime();
        if (runtime) {
            runtime.cancel();
            const config = runtime.state();
            config.paused = true;
            config.reason = "manual-operation";
            // 记下"这一步是靠暂停换来的"：撤销它时把自动化放回去
            markResumePoint();
        }

        await syncInjectionPrompt();
        refreshInjectionDepthControl();
        refreshStatusPanel();
        segmentSelection = { index: -1, from: 0, to: 0 };
        // 强制整块重绘：胶囊、体检、撤销按钮状态必须立刻跟上，不能留旧索引
        refreshSegmentsPanel(true);
        notify("success", t("segments.deleted"));
    } catch (error) {
        const reason =
            error?.code === "segment-mismatch"
                ? t("segments.textMismatch")
                : String(error?.message || error);
        notify("error", t("segments.deleteFailed", { reason }));
    }
    void rerenderChips;
    void root;
}

function bindActions(root) {
    const ta = root.querySelector("#cc-cumulative-summary");
    bindTokenStats(root, ta);

    // 🚨 搜索框清空图标逻辑
    const searchInput = root.querySelector("#cc-summary-search");
    const clearSearch = root.querySelector("#cc-clear-search");
    searchInput?.addEventListener("input", () => {
        clearSearch.style.opacity = searchInput.value.length > 0 ? "1" : "0";
    });
    clearSearch?.addEventListener("click", () => {
        searchInput.value = "";
        clearSearch.style.opacity = "0";
        searchInput.focus();
        root.querySelector("#cc-summary-search-next")?.click();
    });

    // 🚨 保存（唯一保存入口，文字按钮）
    root.querySelector("#cc-cumulative-save")?.addEventListener(
        "click",
        async () => {
            if (!(ta instanceof HTMLTextAreaElement)) return;
            try {
                await withManualOperation(
                    async () => {
                        beginEdit();
                        saveCumulativeSummary(ta.value);

                        // 保存后把当前文本锁定为基准，"恢复原版"回到的就是这一版
                        const store = ensureChatStore();
                        if (store) {
                            store.approvedBaselineSummary = ta.value.trim();
                            store.approvedBaselineRanges = structuredClone(
                                store.approvedRanges || [],
                            );
                        }
                        markChanged(t("segments.opSave"));

                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        ta.dataset.savedValue = ta.value;
                        unsavedEditors.delete(getCurrentChatKey());
                        void renderTokenStats(root, ta.value);

                        notify("success", t("toast.cumulativeSaved"));
                    },
                    { invalidate: true },
                );
            } catch (e) {
                notify("error", translateOperationError(e));
            }
        },
    );

    root.querySelector("#cc-cumulative-reset")?.addEventListener(
        "click",
        async () => {
            try {
                await withManualOperation(
                    async () => {
                        beginEdit();
                        const bl = getApprovedBaselineSummary();
                        if (ta instanceof HTMLTextAreaElement) ta.value = bl;
                        saveCumulativeSummary(bl);
                        markChanged(t("segments.opReset"));
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        ta.dataset.savedValue = bl;
                        unsavedEditors.delete(getCurrentChatKey());
                        void renderTokenStats(root, bl);
                        notify("info", t("toast.cumulativeReset"));
                    },
                    { invalidate: true },
                );
            } catch (e) {
                notify("error", translateOperationError(e));
            }
        },
    );

    root.querySelector("#cc-cumulative-clear")?.addEventListener(
        "click",
        async () => {
            if (
                !(await confirmAction({
                    message: t("toast.confirmClearAll"),
                    danger: true,
                }))
            )
                return;
            try {
                await withManualOperation(
                    async () => {
                        if (
                            getAutomationRuntime()
                                ?.state()
                                .journal?.hiddenIndexes?.some(
                                    (index) =>
                                        getAutomationRuntime().host.context()
                                            .chat[index]?.is_system,
                                )
                        )
                            throw Object.assign(new Error("hidden-history"), {
                                code: "hidden-history",
                            });
                        beginEdit();
                        clearAllApprovedSummaries();
                        markChanged(t("segments.opClear"));
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        refreshSegmentsPanel();
                        unsavedEditors.delete(getCurrentChatKey());
                        ta.value = "";
                        ta.dataset.savedValue = "";
                        refreshSegmentsPanel();
                        notify("warning", t("toast.cumulativeCleared"));
                    },
                    { invalidate: true },
                );
            } catch (e) {
                notify("error", translateOperationError(e));
            }
        },
    );

    root.querySelector("#cc-cumulative-fuse")?.addEventListener(
        "click",
        async () => {
            if (isFusing) return;
            // 先问范围，再进手动事务：用户点取消不该把自动化暂停掉
            const picked = await askFuseRange(root);
            if (!picked) return;
            try {
                await withManualOperation(
                    async (target, { markSettling } = {}) => {
                        const si = picked.start;
                        const ei = picked.end;
                        isFusing = true;
                        refreshSegmentsPanel();
                        notify("info", t("toast.fusionStarted"));
                        // 融合前有几段，成功提示里要报出来：
                        // 用户一眼就能确认"前态留住了、能撤回去"
                        const beforeCount = parseSummaryBlocks(getCumulativeSummary()).blocks.length;
                        if (beforeCount <= 1) {
                            // 只有 1 段时融合只会重写这段正文，不会拆出多段，
                            // 先把话说清楚，免得以为按钮没生效
                            notify("warning", t("toast.fusionSingleSegment"));
                        }
                        let fused = null;
                        try {
                            // 融合自己会直接写 store。必须整段包成一个事务：
                            // 前态一定会被记进历史，写入期间不产生中间步，
                            // 对齐失败或中途报错整份回滚，撤销才能退回多段。
                            await commitStructuralChange(
                                t("segments.opFuse"),
                                async () => {
                                    markFusionSnapshot();
                                    fused = await runFusionCompression({
                                        startIndex: si > 0 ? si : null,
                                        endIndex: ei > 0 ? ei : null,
                                    });
                                    sealFusionSnapshot();
                                },
                                // 融合是在当前这一步另开一条线：原来那条从这一刻起
                                // 就不在路径上了，撤不回去，也不该能互相乱回。
                                { truncate: true },
                            );
                        } finally {
                            // 写库已经落定，后面还有注入同步等 await，
                            // 不能让 isFusing 卡住撤销按钮。
                            isFusing = false;
                            // 告诉锁：进入收尾阶段了，别再用"长跑 5 分钟"衡量
                            markSettling?.();
                            refreshSegmentsPanel();
                        }
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        const backupHint =
                            beforeCount > 0
                                ? t("toast.fusionUndoHint", { count: beforeCount })
                                : "";
                        if (fused?.localFallbackUsed)
                            notify(
                                "warning",
                                t("toast.fusionFallbackUsed") + backupHint,
                            );
                        else if (fused?.emptyRetryUsed)
                            notify(
                                "success",
                                t("toast.fusionDoneAfterRetry") + backupHint,
                            );
                        else
                            notify("success", t("toast.fusionDone") + backupHint);
                    },
                    // 融合是唯一会跑几十秒到几分钟的手动操作：
                    // 网络 + 落盘期间不能按普通 45 秒判卡死
                    { invalidate: true, longRunning: true },
                );
            } catch (e) {
                notify("error", translateOperationError(e));
            } finally {
                isFusing = false;
                refreshSegmentsPanel();
            }
        },
    );
}

// 下面保留原有的 bindTokenStats、bindSearch 等函数不变
function bindTokenStats(root, textarea) {
    if (!(textarea instanceof HTMLTextAreaElement)) return;
    const debouncedRender = debounce((value) => {
        void renderTokenStats(root, value);
    }, 180);
    void renderTokenStats(root, textarea.value);
    textarea.addEventListener("input", () => {
        unsavedEditors.set(getCurrentChatKey(), textarea.value);
        const runtime = getAutomationRuntime();
        if (runtime && runtime.state().mode !== "manual") {
            runtime.cancel();
            runtime.state().paused = true;
            runtime.state().reason = "manual-operation";
        }
        debouncedRender(textarea.value);
    });
}

function bindSearch(root) {
    const input = root.querySelector("#cc-summary-search");
    const ta = root.querySelector("#cc-cumulative-summary");
    const countEl = root.querySelector("#cc-summary-search-count");
    if (!input || !ta) return;

    const doSearch = (direction) => {
        const query = input.value.trim();
        if (!query) {
            lastSearchPos = -1;
            lastSearchText = "";
            if (countEl) countEl.textContent = "";
            return;
        }
        const text = ta.value;
        const qLow = query.toLowerCase();
        const tLow = text.toLowerCase();
        const matches = [];
        let p = -1;
        while ((p = tLow.indexOf(qLow, p + 1)) !== -1) matches.push(p);
        if (!matches.length) {
            if (countEl) countEl.textContent = "无匹配";
            lastSearchPos = -1;
            return;
        }
        if (query !== lastSearchText) {
            lastSearchPos = -1;
            lastSearchText = query;
        }
        let idx;
        if (direction === "next") {
            idx = matches.findIndex((m) => m > lastSearchPos);
            if (idx === -1) idx = 0;
        } else {
            idx = -1;
            for (let i = matches.length - 1; i >= 0; i--) {
                if (matches[i] < lastSearchPos) {
                    idx = i;
                    break;
                }
            }
            if (idx === -1) idx = matches.length - 1;
        }
        const found = matches[idx];
        lastSearchPos = found;
        ta.focus();
        ta.setSelectionRange(found, found + query.length);
        scrollToPosition(ta, found);
        if (countEl) countEl.textContent = `${idx + 1}/${matches.length}`;
    };

    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            doSearch(e.shiftKey ? "prev" : "next");
        }
    });
    root.querySelector("#cc-summary-search-next")?.addEventListener(
        "click",
        () => doSearch("next"),
    );
    root.querySelector("#cc-summary-search-prev")?.addEventListener(
        "click",
        () => doSearch("prev"),
    );
}

function scrollToPosition(textarea, charIndex) {
    const mirror = document.createElement("div");
    const style = getComputedStyle(textarea);
    mirror.style.cssText = `position:absolute;top:-9999px;left:-9999px;visibility:hidden;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;`;
    mirror.style.width = style.width;
    mirror.style.font = style.font;
    mirror.style.padding = style.padding;
    mirror.style.border = style.border;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.boxSizing = style.boxSizing;
    const textBefore = textarea.value.substring(0, charIndex);
    mirror.textContent = textBefore;
    const marker = document.createElement("span");
    marker.textContent = "|";
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const markerTop = marker.offsetTop;
    document.body.removeChild(mirror);
    textarea.scrollTop = Math.max(0, markerTop - textarea.clientHeight / 3);
}

async function renderTokenStats(root, summaryText) {
    const renderId = ++tokenRenderVersion;
    const note = root.querySelector("#cc-summary-token-note");
    if (note) note.textContent = t("segments.tokenLoading");
    const stats = await getApprovedSummaryTokenStats(summaryText);
    if (!root.isConnected || renderId !== tokenRenderVersion) return;
    setText(
        root,
        "#cc-summary-body-tokens",
        formatTokenValue(stats.summaryTokens, t),
    );
    const noteText = describeTokenStats(stats, t);
    if (note) note.textContent = noteText;
}

function setText(root, selector, value) {
    const element = root.querySelector(selector);
    if (element) element.textContent = value;
}

function esc(s) {
    return String(s || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

function escA(s) {
    return esc(s).replaceAll('"', "&quot;");
}

onRefresh(refreshSegmentsPanel);
// 状态区每次重绘都顺带对一次体检：只换 .cc-health，不碰正文框，
// 所以哪怕总结框正被编辑，胶囊亮了体检也不会落下。
onHealthRefresh(() => {
    refreshHealthSection();
});


