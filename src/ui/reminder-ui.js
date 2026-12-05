import { t } from "../i18n.js";
import { getCurrentDraft } from "../services/approval-service.js";
import { isAutomaticResultUsable } from "../services/automation-policy.js";
import { createReminderService } from "../services/reminder-service.js";
import {
    getApprovedSummaryTokenStats,
    getSummaryTokenizerKey,
} from "../services/summary-token-service.js";
import { sameSummary, summarySnapshot } from "../state/automation-store.js";
import { getSettings } from "../state/settings-store.js";
import { renderCurrentDraft } from "./draft-panel.js";
import { openPanelPage } from "./panel.js";
import { hasUnsavedSummaryEdits } from "./segments-panel.js";
import { getCurrentUserHandle } from "/scripts/user.js";

let check = () => {};
export function scheduleReminderCheck() {
    check();
}

export function mountReminders(runtime) {
    // 👇 小熊猫把代码粘在这里，加上容错，防止扩展没加载完报错
    if (globalThis.toastr) {
        globalThis.toastr.options.zIndex = 999999;
        globalThis.toastr.options.positionClass = "toast-top-center";
    }
    let storage;
    try {
        storage = globalThis.localStorage;
    } catch (_) {}
    const service = createReminderService({
        storage,
        storageKey: `memoir:reminders:${getCurrentUserHandle()}`,
    });
    let timer,
        active,
        checking = false,
        again = false,
        disposed = false,
        verifiedDraft = "",
        verifiedSummary = "";

    const workspaceVisible = () =>
        document.getElementById("cc-overlay")?.open &&
        document
            .querySelector('.cc-page[data-cc-page="workspace"]')
            ?.classList.contains("active");
    const busy = () =>
        document.hidden ||
        runtime.busy ||
        runtime.host.busy() ||
        runtime.host.saving?.() ||
        hasUnsavedSummaryEdits() ||
        !!document.querySelector(".cc-fs-overlay, .cc-help-overlay");
    const blocked = () => busy() || document.getElementById("cc-overlay")?.open;
    const clear = () => {
        active?.toast?.remove();
        active = null;
    };
    const store = () =>
        runtime.host.context().chatMetadata?.extensions?.chat_compactor || {};
    const fusionEpoch = () =>
        (store().approvedRanges || [])
            .filter(
                (r) =>
                    typeof r.id === "string" && r.id.startsWith("range_fused_"),
            )
            .map((r) => r.id)
            .join("|");

    function present(event, text, page) {
        if (
            active ||
            blocked() ||
            runtime.host.identity()?.key !== event.chatKey ||
            !globalThis.toastr?.info
        )
            return false;
        const message = document.createElement("div");
        const body = document.createElement("p");
        body.textContent = text;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cc-reminder-view";
        button.textContent = t("reminder.view");
        message.append(body, button);
        const toast = globalThis.toastr.info(message, t("extensionName"), {
            timeOut: 0,
            extendedTimeOut: 0,
            positionClass: "toast-top-center",
            closeButton: true,
            tapToDismiss: false,
            preventDuplicates: false,
            escapeHtml: false,
            onclick: () => {
                if (
                    runtime.host.identity()?.key === event.chatKey &&
                    !blocked() &&
                    (event.type === "review"
                        ? getCurrentDraft()?.id === event.id
                        : getSettings().fusionReminderThreshold > 0)
                ) {
                    openPanelPage(page);
                    if (page === "workspace") renderCurrentDraft();
                }
                clear();
                schedule();
            },
            onHidden: () => {
                if (active?.toast === toast) active = null;
                schedule();
            },
        });
        if (!toast?.length) return false;
        toast.addClass("cc-reminder-toast");
        toast
            .find(".toast-close-button")
            .attr("aria-label", t("reminder.close"));
        active = { ...event, toast };
        return true;
    }

    async function evaluate() {
        if (disposed) return;
        if (checking) {
            again = true;
            return;
        }
        checking = true;
        try {
            const chatKey = runtime.host.identity()?.key;
            const draft = getCurrentDraft();
            const settings = getSettings();
            if (
                active &&
                (active.chatKey !== chatKey ||
                    blocked() ||
                    (active.type === "review" &&
                        (!settings.reviewReminderEnabled ||
                            active.id !== draft?.id ||
                            workspaceVisible())) ||
                    (active.type === "fusion" &&
                        ((settings.reviewReminderEnabled && draft) ||
                            active.threshold !==
                                settings.fusionReminderThreshold ||
                            active.text !== store().cumulativeSummary)))
            )
                clear();
            if (!chatKey || document.hidden) return;
            if (busy()) {
                schedule(500);
                return;
            }
            if (active) return;
            if (settings.reviewReminderEnabled && draft) {
                if (draft.origin === "automation") {
                    const key = `${chatKey}:${draft.id}:${draft.sourceHash}`;
                    if (verifiedDraft !== key) {
                        const saved = await runtime.host.read(
                            runtime.host.identity(),
                        );
                        if (
                            saved.store.automation?.pending?.id !== draft.id ||
                            saved.store.automation.pending.response
                                ?.archiveSummary !==
                                draft.response?.archiveSummary
                        )
                            return;
                        verifiedDraft = key;
                    }
                }
                if (
                    disposed ||
                    runtime.host.identity()?.key !== chatKey ||
                    getCurrentDraft()?.id !== draft.id ||
                    !getSettings().reviewReminderEnabled ||
                    busy()
                )
                    return;
                await service.review({
                    chatKey,
                    draftId: draft.id,
                    visible: workspaceVisible(),
                    show: () => {
                        if (
                            getCurrentDraft()?.id !== draft.id ||
                            !getSettings().reviewReminderEnabled
                        )
                            return false;
                        const needsCheck =
                            !isAutomaticResultUsable(draft) ||
                            (draft.origin === "automation" &&
                                store().automation?.reason);
                        const key = needsCheck
                            ? "reminder.review.check"
                            : "reminder.review.ready";
                        return present(
                            { chatKey, type: "review", id: draft.id },
                            t(key, {
                                start: draft.range.startMes + 1,
                                end: draft.range.endMes + 1,
                            }),
                            "workspace",
                        );
                    },
                });
            }
            if (!active) await evaluateFusion(chatKey);
        } catch (_) {
            /* Reminders must never fail a summary operation. */
        } finally {
            checking = false;
            if (again) {
                again = false;
                schedule();
            }
        }
    }

    async function evaluateFusion(chatKey) {
        const threshold = getSettings().fusionReminderThreshold;
        const text = store().cumulativeSummary || "";
        const epoch = fusionEpoch();
        const event = {
            chatKey,
            threshold,
            fusionEpoch: epoch,
            rangeCount: store().approvedRanges?.length || 0,
        };
        if (!threshold) {
            await service.fusion({ ...event, tokens: null });
            return;
        }
        const tokenizer = getSummaryTokenizerKey();
        const signature = JSON.stringify([chatKey, summarySnapshot(store())]);
        const current = () =>
            !disposed &&
            runtime.host.identity()?.key === chatKey &&
            !busy() &&
            getSettings().fusionReminderThreshold === threshold &&
            tokenizer === getSummaryTokenizerKey() &&
            signature === JSON.stringify([chatKey, summarySnapshot(store())]);
        const stats = await getApprovedSummaryTokenStats(text);
        if (!current() || !Number.isFinite(stats.summaryTokens)) return;
        if (verifiedSummary !== signature) {
            const saved = await runtime.host.read(runtime.host.identity());
            if (
                !current() ||
                !sameSummary(saved.store, summarySnapshot(store()))
            )
                return;
            verifiedSummary = signature;
        }
        await service.fusion({
            ...event,
            tokens: stats.summaryTokens,
            show: () =>
                current() &&
                present(
                    { ...event, type: "fusion", text },
                    t("reminder.fusion.ready", {
                        tokens: new Intl.NumberFormat().format(
                            stats.summaryTokens,
                        ),
                        threshold: new Intl.NumberFormat().format(threshold),
                    }),
                    "summary",
                ),
        });
    }

    function schedule(delay = 0) {
        if (disposed) return;
        clearTimeout(timer);
        timer = setTimeout(() => void evaluate(), delay);
    }
    const interaction = (event) => {
        if (event.target?.closest?.("#cc-overlay, #cc-trigger")) schedule();
    };
    const changed = () => schedule();
    document.addEventListener("click", interaction);
    document.addEventListener("change", changed);
    document.addEventListener("visibilitychange", changed);
    globalThis.addEventListener("focus", changed);
    globalThis.addEventListener("storage", changed);
    check = changed;
    schedule();
    return () => {
        disposed = true;
        clearTimeout(timer);
        clear();
        check = () => {};
        document.removeEventListener("click", interaction);
        document.removeEventListener("change", changed);
        document.removeEventListener("visibilitychange", changed);
        globalThis.removeEventListener("focus", changed);
        globalThis.removeEventListener("storage", changed);
    };
}
// 👈总结提示通知小熊猫改
export function notifySummaryStatus(status, payload = {}) {
    if (!globalThis.toastr) return;
    // 👇 强行把 Toastr 的层级拉满，永远盖住面板
    globalThis.toastr.options.zIndex = 999999;
    // 顺便强制指定一次位置，防止被某些主题覆盖
    globalThis.toastr.options.positionClass = "toast-top-center";

    const start = payload.range
        ? (payload.range.startMes ??
          payload.range.startFloor ??
          payload.range.start)
        : null;
    const end = payload.range
        ? (payload.range.endMes ?? payload.range.endFloor ?? payload.range.end)
        : null;
    const rangeText =
        start != null && end != null ? `${start} 楼 ~ ${end} 楼` : "当前批次";
    if (status === "generating") {
        globalThis.toastr.info(`正在总结 ${rangeText}...`, "Memoir 自动化", {
            timeOut: 3000,
            extendedTimeOut: 1000,
            positionClass: "toast-top-center",
        });
    } else if (status === "failed") {
        // 1. 抓取错误原因，如果没有就显示未知错误
        const reasonText = payload.reason || "未知错误，可能是 API 未响应";
        // 2. 抓取错误代码，如果有，就加上前缀 []，没有就留空
        const codeText = payload.code ? ` [错误代码: ${payload.code}]` : "";

        globalThis.toastr.error(
            `总结 ${rangeText} 失败：${reasonText}${codeText}`, // 3. 这里把两者拼在一起
            "Memoir 自动化失败",
            {
                timeOut: 0,
                closeButton: true,
                positionClass: "toast-top-center",
            },
        );
    } else if (status === "success") {
        if (payload.mode === "draft") {
            globalThis.toastr.success(
                `总结 ${rangeText} 成功！草稿已生成，请点击面板进入审查。`,
                "Memoir 自动化",
                {
                    timeOut: 6000,
                    closeButton: true,
                    positionClass: "toast-top-center",
                },
            );
        } else if (payload.mode === "auto-approve") {
            globalThis.toastr.success(
                `总结 ${rangeText} 成功，已并入大总结！`,
                "Memoir 自动化",
                { timeOut: 4000, positionClass: "toast-top-center" },
            );
        } else {
            globalThis.toastr.success(
                `总结 ${rangeText} 成功。`,
                "Memoir 自动化",
                { timeOut: 4000, positionClass: "toast-top-center" },
            );
        }
    }
}
