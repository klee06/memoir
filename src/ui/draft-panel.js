import { ensureChatStore, getCurrentChatKey } from "../core/context.js";
import { t, translateOperationError } from "../i18n.js";
import { normalizeContentCompatibilityPatchText } from "../prompts/prompt-registry.js";
import {
    getCurrentDraft,
    rejectDraft,
} from "../services/approval-service.js";
import {
    getAutomationRuntime,
    withManualOperation,
} from "../services/automation-service.js";
import { syncInjectionPrompt } from "../services/injection-service.js";
import { getSuggestedDraftRange } from "../services/range-suggestion-service.js";
import { generateDraftForRange } from "../services/summary-draft-service.js";
import {
    getDraft,
    saveDraftSegment,
    updateDraftStatus,
    clearInactiveDrafts,
    pruneDrafts,
} from "../state/chat-segment-store.js";
import {
    getSettings,
    updateIndependentApiConfig,
    updateSettings,
} from "../state/settings-store.js";
import { normalizeNonNegativeInteger, notify } from "../utils.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";
import { notifySummaryStatus } from "./reminder-ui.js"; // 👈 新增：引入弹窗函数
import { refreshSegmentsPanel } from "./segments-panel.js";
import { refreshStatusPanel } from "./status-panel.js";

let currentDraftId = null;
/**
 * 刚采纳完的那一小段时间里，预览区只显示采纳结果。
 * 不锁的话，续杯触发的 refreshAutomationUi 会调 renderCurrentDraft()，
 * 把残留在数组里的旧草稿画回来 —— 就是「闪一下又冒出旧草稿」。
 * 锁在「生成新草稿 / 驳回 / 重开面板」时解开，全是用户主动动作。
 */
let previewLocked = false;
// 锁只管采纳刚完成的那一小会儿：挡住异步回填的旧草稿，到点自动放开。
// 不放的话，自动化续杯产生的新草稿永远画不进预览区。
const PREVIEW_LOCK_MS = 1500;

export function unlockDraftPreview() {
    previewLocked = false;
}

export function bindDraftPanel() {
    // 面板重建 = 用户重新进来，锁必须解开，否则预览区一直停在旧内容
    previewLocked = false;
    document
        .getElementById("cc-fill-next-range")
        ?.addEventListener("click", () => {
            fillSuggestedDraftRange();
            notify("info", t("toast.rangeFilled"));
        });

    document
        .getElementById("cc-generate-draft")
        ?.addEventListener("click", async () => {
            const startFloor = Number(
                document.getElementById("cc-range-start")?.value || 0,
            );
            const endFloor = Number(
                document.getElementById("cc-range-end")?.value || 0,
            );
            const preview = document.getElementById("cc-draft-preview");

            if (!preview) return;

            if (
                !Number.isFinite(startFloor) ||
                !Number.isFinite(endFloor) ||
                startFloor < 0 ||
                endFloor < startFloor
            ) {
                notify("warning", t("toast.invalidRange"));
                return;
            }

            previewLocked = false;
            preview.textContent = t("workspace.generating");

            // 👇 新增：点击生成，立刻弹出“正在总结”
            notifySummaryStatus("generating", {
                range: { startMes: startFloor, endMes: endFloor },
            });

            try {
                await withManualOperation(async (target) => {
                    syncGenerationSettingsFromForm();
                    const draft = await generateDraftForRange({
                        startMes: startFloor,
                        endMes: endFloor,
                    });
                    if (target && getCurrentChatKey() !== target.key)
                        throw new Error("chat-changed");
                    saveDraftSegment(draft);
                    currentDraftId = draft.id;
                    renderDraftPreview(draft);
                    refreshStatusPanel();

                    // 👇 新增：生成成功，弹出“草稿生成成功”
                    notifySummaryStatus("success", {
                        range: { startMes: startFloor, endMes: endFloor },
                        mode: "draft",
                    });
                });
                // 🚨 小熊猫：人工确认后，立即无脑唤醒下一批
                const runtime = getAutomationRuntime();
                if (runtime && runtime.state().mode !== "manual") {
                    runtime.state().paused = false;
                    runtime.state().reason = "";
                    runtime.run(); // 👈 注意：这里用 run()，不要用 schedule，直接干！
                }
            } catch (error) {
                // 🚨 小熊猫：别管是不是分支，别弹黄框，直接老老实实报错！
                preview.textContent = `${t("draft.generateFailed")}\n${translateOperationError(error)}`;
            }
        });

    document
        .getElementById("cc-approve-draft")
        ?.addEventListener("click", async () => {
            try {
                await withManualOperation(
                    async (target) => {
                        const draft =
                            (currentDraftId && getDraft(currentDraftId)) ||
                            getCurrentDraft();
                        // 🚨 小熊猫：强行点草稿确认时，直接给底层数据打补丁，绕过安全拦截！
                        if (draft?.origin === "automation") {
                            await getAutomationRuntime().actions.acceptPending(
                                target,
                            );
                        } else {
                            // 手动生成的草稿：同样走 journal，保证“撤销最近采用”能回滚
                            const state = getAutomationRuntime()?.state();
                            if (state) {
                                state.paused = false;
                                state.reason = "";
                                state.status = "idle";
                            }
                            await getAutomationRuntime().actions.adoptDraft(
                                target,
                                draft,
                            );
                            if (draft?.id) updateDraftStatus(draft.id, "approved");
                            clearInactiveDrafts();
                        }
                        currentDraftId = null;
                        // 不管走哪条路，收尾都统一：只留还有效的草稿，其余清掉。
                        // 不清的话残留会被 getLatestActiveDraft() 当成"最新待确认"
                        // 重新画回预览区，还会让 hasDraft() 一直为真挡住自动化。
                        const survivor = pruneDrafts(
                            ensureChatStore().approvedRanges || [],
                        );
                        previewLocked = true;
                        // 到点必须放开：否则自动化续杯出来的新草稿会一直看不见
                        setTimeout(() => {
                            previewLocked = false;
                        }, PREVIEW_LOCK_MS);
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        renderAfterApprove(survivor);
                        refreshStatusPanel();
                        refreshSegmentsPanel();
                        fillSuggestedDraftRange();
                        notify("success", t("toast.draftApproved"));

                        // 🚨 小熊猫：自动续杯！
                        const runtime = getAutomationRuntime();
                        if (runtime && runtime.state().mode !== "manual") {
                            runtime.state().paused = false;
                            runtime.state().reason = "";
                            runtime.schedule("manual-continue-" + Date.now());
                        }
                    },
                    { invalidate: true },
                );
            } catch (error) {
                notify("error", translateOperationError(error));
            }
        });
    document
        .getElementById("cc-reject-draft")
        ?.addEventListener("click", async () => {
            try {
                await withManualOperation(async (target) => {
                    const draft =
                        (currentDraftId && getDraft(currentDraftId)) ||
                        getCurrentDraft();
                    rejectDraft(draft?.id);
                    const runtime = getAutomationRuntime();
                    if (draft?.origin === "automation" && runtime) {
                        // 待审凭证要一起清：清了才落回「可以重新生成」，
                        // 否则「恢复并检查一批」会被 skip("pending") 拦下，
                        // 看着像点了按钮没反应。
                        runtime.state().pending = null;
                        runtime.state().paused = true;
                        runtime.state().reason = "draft-discarded";
                        runtime.state().status = "paused";
                        await runtime.actions.saveState(target);
                    }
                    currentDraftId = null;
                    // 驳回同理：把已经没意义的残留一并清掉
                    pruneDrafts(ensureChatStore().approvedRanges || []);
                    previewLocked = false;
                    renderCurrentDraft();
                    refreshStatusPanel();
                    fillSuggestedDraftRange();
                    notify("info", t("toast.draftRejected"));
                });
            } catch (error) {
                notify("error", translateOperationError(error));
            }
        });

    fillSuggestedDraftRange();
    renderCurrentDraft();
}

function syncGenerationSettingsFromForm() {
    const settings = getSettings();
    const defaultRangeSize = Math.max(
        1,
        normalizeNonNegativeInteger(
            getInputValue("cc-default-range-size"),
            settings.defaultRangeSize || 20,
        ),
    );

    updateIndependentApiConfig({
        model: getInputValue("cc-provider-model").trim(),
        apiUrl: getInputValue("cc-provider-url").trim(),
        apiKey: getInputValue("cc-provider-key").trim(),
    });

    updateSettings({
        summaryGenerationMode:
            getInputValue("cc-provider-mode") || settings.summaryGenerationMode,
        promptProfileId:
            getInputValue("cc-prompt-profile") || settings.promptProfileId,
        stylePatchId: getInputValue("cc-style-patch") || settings.stylePatchId,
        fanficPatchEnabled: isInputChecked("cc-fanfic-patch"),
        contentCompatibilityPatchEnabled: isInputChecked(
            "cc-content-compatibility-patch",
        ),
        contentCompatibilityPatchText: normalizeContentCompatibilityPatchText(
            getInputValue("cc-content-compatibility-patch-text"),
        ),
        summaryResponseLength: normalizeNonNegativeInteger(
            getInputValue("cc-summary-response-length"),
            settings.summaryResponseLength || 0,
        ),
        defaultRangeSize,
        summaryFilterFragments: getInputValue("cc-summary-filter-fragments")
            .split("\n")
            .map((item) => item.trim())
            .filter(Boolean),
    });
}

export function fillSuggestedDraftRange() {
    const settings = getSettings();
    const range = getSuggestedDraftRange(settings.defaultRangeSize);
    const startInput = document.getElementById("cc-range-start");
    const endInput = document.getElementById("cc-range-end");
    if (startInput) {
        startInput.value = String(range.startFloor);
    }
    if (endInput) {
        endInput.value = String(range.endFloor);
    }
}

/**
 * 审核条（确认采用 / 丢弃重来）只在真有草稿时出现。
 * 没草稿时点它们只会得到「没有待审草稿」，藏起来更干净；
 * 自动化产生待审草稿时它同样会出现，所以不需要展开「手动操作」。
 */
function syncReviewBar(visible) {
    const bar = document.getElementById("cc-review-actions");
    if (bar) bar.hidden = !visible;
}

export function renderCurrentDraft() {
    // 刚采纳完：别让异步刷新把采纳结果盖成旧草稿
    if (previewLocked) {
        return;
    }
    const draft = currentDraftId ? getDraft(currentDraftId) : getCurrentDraft();
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) {
        return;
    }

    if (!draft && currentDraftId) {
        currentDraftId = null;
        return renderCurrentDraft();
    }
    if (!draft) {
        preview.textContent = t("workspace.noDraft");
        syncReviewBar(false);
        return;
    }
    currentDraftId = draft.id;
    syncReviewBar(true);
    renderDraftPreview(draft);
}

function renderDraftPreview(draft) {
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) return;

    const parseErrorText = draft.response.parseError
        ? `\n\n[Parse warning]\n${draft.response.parseError}`
        : "";

    preview.textContent = [
        `${t("draft.id")}：${draft.id}`,
        `${t("draft.floorRange")}：#${draft.range.startFloor}-${draft.range.endFloor}`,
        `${t("draft.requestedMode")}：${draft.providerInfo.requestedMode}`,
        `${t("draft.resolvedMode")}：${draft.providerInfo.resolvedMode}${draft.providerInfo.model ? ` / ${draft.providerInfo.model}` : ""}`,
        draft.providerInfo.fallbackUsed
            ? `${t("draft.fallbackNote")}：${draft.providerInfo.fallbackReason}`
            : "",
        draft.providerInfo.emptyRetryUsed
            ? `${t("draft.emptyRetry")}：${draft.providerInfo.emptyRetryReason || t("draft.emptyRetryUsed")}`
            : "",
        draft.providerInfo.localFallbackUsed
            ? `${t("draft.localFallback")}：${draft.providerInfo.localFallbackReason || ""}`
            : "",
        "",
        `【${t("draft.archiveBody")}】`,
        draft.response.archiveSummary || t("draft.empty"),
        parseErrorText,
    ].join("\n");
}

function renderAfterApprove(survivor = null) {
    const preview = document.getElementById("cc-draft-preview");
    if (!preview) return;
    // 这份草稿已经采纳，就没有「待审」的东西了，预览区回到空态。
    // 完整大总结归总结区，这里只负责审草稿。
    if (survivor?.id) {
        // 还留着另一份待审草稿：直接接着画出来，能连着审
        currentDraftId = survivor.id;
        previewLocked = false;
        syncReviewBar(true);
        renderDraftPreview(survivor);
        return;
    }
    syncReviewBar(false);
    preview.textContent = t("workspace.noDraft");
}

function getInputValue(id) {
    return document.getElementById(id)?.value ?? "";
}

function isInputChecked(id) {
    return !!document.getElementById(id)?.checked;
}
