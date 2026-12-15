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
import { notifyDetail } from "../utils.js";

let check = () => {};
export function scheduleReminderCheck() {
    check();
}

export function mountReminders(runtime) {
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
        active?.element?.remove();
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
            runtime.host.identity()?.key !== event.chatKey
        )
            return false;

        // 和其它提示同一套外观，但常驻不消失：正文 + 「查看」+ 右上角关闭
        const note = notifyDetail({
            type: "info",
            title: "",
            message: text,
            timeout: 0,
        });
        const element = note.element;
        if (!element) return false;
        element.classList.add("cc-reminder-toast");
        element.style.cursor = "pointer";

        const content = element.querySelector("[data-toast-body]")?.parentElement;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cc-reminder-view";
        button.textContent = t("reminder.view");
        content?.appendChild(button);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "cc-reminder-close";
        closeBtn.setAttribute("aria-label", t("reminder.close"));
        closeBtn.textContent = "×";
        element.appendChild(closeBtn);

        const dismiss = () => {
            element.remove();
            if (active?.element === element) active = null;
            schedule();
        };

        button.addEventListener("click", (clickEvent) => {
            clickEvent.stopPropagation();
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
            dismiss();
        });

        closeBtn.addEventListener("click", (clickEvent) => {
            clickEvent.stopPropagation();
            dismiss();
        });

        active = { ...event, element };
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
                        const saved = await runtime.host.readFresh(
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
                                start: draft.range.startMes,
                                end: draft.range.endMes,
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
            const saved = await runtime.host.readFresh(runtime.host.identity());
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
// 👈总结提示通知小熊猫改（最终完美版，关面板绝不消失）
export function notifySummaryStatus(status, payload = {}) {
    // stale-tab 的报警一律静音，别拿黄框骚扰用户
    if (payload.code === "stale-tab" || payload.reason?.includes("stale-tab")) {
        console.warn("【Memoir】拦截了 stale-tab 黄框");
        return;
    }

    // 同一时间只留一条：新状态直接覆盖旧状态
    document
        .querySelectorAll("#toast-container .toast")
        .forEach((el) => el.remove());
    document
        .querySelectorAll(".memoir-custom-toast")
        .forEach((el) => el.remove());

    const start = payload.range
        ? (payload.range.startMes ?? payload.range.startFloor)
        : null;
    const end = payload.range
        ? (payload.range.endMes ?? payload.range.endFloor)
        : null;
    const rangeText =
        start != null && end != null ? `${start} 楼 ~ ${end} 楼` : "当前批次";

    let title = "Memoir 自动化";
    let message = "";
    let type = "info";

    if (status === "generating") {
        message = `正在总结 ${rangeText}...`;
    } else if (status === "failed") {
        const reasonText = payload.reason || "未知错误";
        const codeText = payload.code ? ` [错误代码: ${payload.code}]` : "";
        // 连续两次才暂停的那档要说清「这不是偶发」，否则看着像一次抽风就停了
        const times = Number(payload.count) >= 2 ? `（连续 ${payload.count} 次，已暂停）` : "";
        title = "Memoir 自动化失败";
        message = `总结 ${rangeText} 失败${times}：${reasonText}${codeText}`;
        type = "error";
    } else if (status === "success") {
        if (payload.mode === "draft") {
            message = `总结 ${rangeText} 成功！草稿已生成，请点击面板进入审查。`;
        } else if (payload.mode === "auto-approve") {
            message = `总结 ${rangeText} 成功，已并入大总结！`;
        } else {
            message = `总结 ${rangeText} 成功。`;
        }
        type = "success";
    }

    // 与其它提示同一套外观：毛玻璃 + 左侧色条 + 深浅自适应
    const { element } = notifyDetail({ type, title, message, timeout: 4000 });
    if (!element) return;

    // 点一下复制，方便报错时把原文发出去
    element.addEventListener("click", () => {
        const clip = `【${title}】\n${message}`;
        const done = () => {
            const body = element.querySelector("[data-toast-body]");
            const head = element.querySelector("[data-toast-title]");
            if (body) body.textContent = "已复制到剪贴板";
            if (head) head.hidden = true;
            setTimeout(() => {
                if (body) body.textContent = message;
                if (head) {
                    head.textContent = title;
                    head.hidden = false;
                }
            }, 1500);
        };
        try {
            const writing = globalThis.navigator?.clipboard?.writeText?.(clip);
            if (writing?.then) writing.then(done).catch(() => {});
            else done();
        } catch {
            /* 复制失败不影响提示本身 */
        }
    });
}
