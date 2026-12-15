import { t } from "../i18n.js";
import { notify } from "../utils.js";
import { getSettings } from "../state/settings-store.js";
import { getPromptProfileById, STYLE_PATCHES } from "../prompts/prompt-registry.js";
import { automaticProviderReady, predictNextRange } from "../services/automation-policy.js";
import { getSummarizedRanges } from "../services/range-state-service.js";
import { renderCurrentDraft } from "./draft-panel.js";
import { refreshSegmentsPanel } from "./segments-panel.js";
import { refreshStatusPanel } from "./status-panel.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";

let runtime;
let renderedKey = null;
let formDirty = false;
let savedTickTimer = null;
// 恢复按钮的到点解锁轮询。只在「按钮可见且被忙压着」时跑，判定成功后即停。
let recoverTickTimer = null;
const byId = id => document.getElementById(`cc-automation-${id}`);

function reasonText(code) {
    const key = `automation.reason.${code}`;
    const text = t(key);
    return text === key ? t("automation.reason.generation-failed") : text;
}

/**
 * 仪表盘的「下一批」：按参数预测区间，哪怕聊天还没长到那层。
 * 只是展示，不参与选批——真正的选批仍然走 selectAutomaticRange。
 */
/** 上一次记过的判定指纹，用来避免每次重绘都往控制台刷一行 */
let lastJudgeKey = "";

/**
 * 判定日志的拼装。空状态时 predicted 没有 startFloor/endFloor，
 * 直接拼字符串会写出 undefined-undefined，这里统一成 "-"。
 * 抽成纯函数是为了能单测，顺便让 renderNextLine 短一点。
 */
export function formatJudgeLine(predicted, context = {}) {
    const number = (value) => (Number.isFinite(value) ? value : "-");
    const start = predicted?.startFloor;
    const end = predicted?.endFloor;
    const range =
        Number.isFinite(start) && Number.isFinite(end) ? `${start}-${end}` : "-";
    return (
        `【Memoir】judge total=${number(context.total)} ` +
        `next=${predicted?.state || "-"} range=${range} ` +
        `missing=${number(predicted?.missing)} ` +
        `batch=${number(context.size)} keep=${number(context.keep)} ` +
        `mode=${context.mode || "-"}`
    );
}

/** 执行被拦住的原因文案，只认最近一分钟内的，免得旧原因挂着误导人 */
const BLOCK_TEXT = {
    "host-busy": "automation.block.hostBusy",
    running: "automation.block.running",
    "manual-busy": "automation.block.manualBusy",
    editing: "automation.block.editing",
    draft: "automation.block.draft",
    pending: "automation.block.pending",
};

function blockNote(skip) {
    if (!skip?.code) return "";
    if (Date.now() - Number(skip.at || 0) > 60000) return "";
    const code = String(skip.code);
    if (code.startsWith("journal-")) return t("automation.block.journal");
    const key = BLOCK_TEXT[code];
    return key ? t(key) : "";
}

function renderNextLine(config, messages, ranges) {
    const el = byId("next");
    if (!el) return;
    try {
        const settings = getSettings();
        const manual = config.mode === "manual";

        // 和 selectAutomaticRange 保持同一套前置判断：有楼层被改动时会拦下来，
        // 这里如果还显示"可以开始"，就成了"有毛病也显示没问题"
        if (!manual) {
            const blocked = (ranges || []).find(
                (range) => range?.changed || !range?.sourceHash,
            );
            if (blocked) {
                el.innerHTML = `<span class="cc-dash-note is-warn">${t("automation.nextChanged")}</span>`;
                return;
            }
        }

        const size = manual
            ? Number(settings.defaultRangeSize) || 20
            : Number(config.batchSize);
        const predicted = predictNextRange(messages, ranges, {
            batchSize: size,
            keepRecent: manual ? 1 : Number(config.keepRecent),
            skipZeroFloor: !!config.skipZeroFloor,
        });
        const label = manual
            ? t("automation.nextManual")
            : t("automation.nextLabel");
        const range = `<span class="cc-dash-range">${predicted.startFloor}–${predicted.endFloor}</span>`;

        // 判定只在结果变化时记一行，别每次重绘都刷
        const keep = manual ? 1 : Number(config.keepRecent);
        const judgeKey = `${predicted.state}|${predicted.missing ?? ""}|${predicted.startFloor}|${predicted.endFloor}|${size}/${keep}`;
        if (judgeKey !== lastJudgeKey) {
            lastJudgeKey = judgeKey;
            console.info(
                formatJudgeLine(predicted, {
                    total: messages.length,
                    size,
                    keep,
                    mode: manual ? "manual" : config.mode,
                }),
            );
        }

        // 半自动是手填区间，不需要"还差几楼"，只给一个按默认大小的预估
        if (
            manual &&
            (predicted.state === "ready" || predicted.state === "waiting")
        ) {
            el.innerHTML = `${label} ${range} <span class="cc-dash-note">${t("automation.nextManualNote", {
                size,
            })}</span>`;
            return;
        }

        switch (predicted.state) {
            case "ready": {
                // 判据说"可以开始"，但实际执行可能正卡在某道门上（酒馆还在存盘、
                // 上一批没跑完、有草稿等）。把原因挂在同一行，手机上也能看见。
                // 胶囊只包"可以开始"，拦截原因跟在后面当普通提示，别一起变重。
                const note = blockNote(runtime?.lastSkip);
                const why = note
                    ? ` <span class="cc-dash-note is-warn">· ${note}</span>`
                    : "";
                el.innerHTML = `${label} ${range} <span class="cc-dash-ready">${t("automation.nextReady")}</span>${why}`;
                return;
            }
            case "waiting":
                el.innerHTML = `${label} ${range} <span class="cc-dash-note is-warn">${t("automation.nextMissing", {
                    count: predicted.missing,
                })}</span>`;
                return;
            case "gap":
                el.innerHTML = `${label} ${range} <span class="cc-dash-note is-warn">${t("automation.nextGap", {
                    floor: predicted.gapAt,
                })}</span>`;
                return;
            case "complete":
                el.textContent = t("automation.nextComplete");
                return;
            case "stale":
                // 已确认区间比当前聊天还长：多半是往回划/删楼，或重载只装了一半。
                // 不显示「全部已完成」，否则用户看到的是「都对」，实际执行会报存档变了。
                el.innerHTML = `<span class="cc-dash-note is-warn">${t("automation.nextStale")}</span>`;
                return;
            case "empty":
                el.textContent = t("automation.nextEmpty");
                return;
            default:
                el.textContent = t("automation.nextInvalid");
        }
    } catch {
        // 预测只是锦上添花，绝不能因为算不出来就让整块面板停更
        el.textContent = t("automation.nextInvalid");
    }
}

export function mountAutomationUi(service) {
    runtime = service;
    byId("help")?.addEventListener("click", openAutomationHelp);
    byId("toggle")?.addEventListener("click", () => byId("toggle").setAttribute("aria-expanded",
        String(!byId("settings").classList.contains("cc-collapsed"))));
    for (const field of ["mode", "batch", "keep", "hide"]) {
        byId(field)?.addEventListener("input", () => { formDirty = true; updateOptions(); });
    }
    const action = (id, fn) => byId(id)?.addEventListener("click", async () => {
        try { await fn(); refreshAutomationUi(true); }
        catch (error) {
            // 真实原因要能看见：控制台留全量，提示里带 code（认不出的 code 直接显示原文）
            console.error("【Memoir】自动操作失败", error);
            const code = error?.code || "";
            runtime.state().reason = code || "generation-failed";
            const text = code
                ? reasonText(code)
                : String(error?.message || t("automation.reason.generation-failed"));
            notify("warning", text);
            refreshAutomationUi();
        }
    });
    action("save", async () => {
        if (!byId("batch").reportValidity() || !byId("keep").reportValidity()) return;
        const patch = { mode: byId("mode").value, batchSize: Number(byId("batch").value),
            keepRecent: Number(byId("keep").value), hideAfterApprove: byId("hide").checked };
        if (patch.mode !== "manual" && !runtime.host.capable()) throw { code: "capability-unavailable" };
        // 点击立刻反馈，别让人以为没点到（manual 可能等好几秒）
        const button = byId("save");
        const label = button?.textContent || "";
        if (button) {
            button.dataset.busy = "1";
            button.disabled = true;
            button.textContent = t("automation.saving");
        }
        try {
            // settingsOnly：只改配置时不该被"消息指纹"挡住（分支里指纹天然会对不上）
            await runtime.manual(async target => {
                const reason = patch.mode === "manual" ? "" : automaticProviderReady(getSettings());
                Object.assign(runtime.state(), patch, { paused: !!reason, reason, status: reason ? "paused" : "waiting" });
                await runtime.actions.saveState(target);
            }, { settingsOnly: true });
            formDirty = false;
            if (patch.mode !== "manual") runtime.schedule();

            // 保存后立刻算一遍「下一批」，让提示带上真实结果
            const ranges =
                runtime.host.context().chatMetadata?.extensions?.chat_compactor
                    ?.approvedRanges || [];
            const predicted = predictNextRange(
                runtime.host.context().chat || [],
                ranges,
                {
                    batchSize: patch.batchSize,
                    keepRecent: patch.keepRecent,
                    skipZeroFloor: !!runtime.state().skipZeroFloor,
                },
            );
            const range =
                predicted.startFloor !== undefined
                    ? `${predicted.startFloor}–${predicted.endFloor}`
                    : "";
            notify(
                "success",
                range
                    ? t("toast.automationSaved", { range })
                    : t("toast.automationSavedAll"),
            );

            if (button) {
                button.dataset.busy = "";
                button.disabled = false;
                button.textContent = t("automation.savedTick");
                clearTimeout(savedTickTimer);
                savedTickTimer = setTimeout(() => {
                    button.textContent = label;
                }, 1500);
            }
        } catch (error) {
            if (button) {
                button.dataset.busy = "";
                button.disabled = false;
                button.textContent = label;
            }
            throw error;
        }
    });
    action("pause", async () => {
        runtime.state().paused = true;
        runtime.state().reason = "user-paused";
        runtime.cancel();
        await runtime.manual(target => {
            Object.assign(runtime.state(), { paused: true, reason: "user-paused", status: "paused" });
            return runtime.actions.saveState(target);
        });
    });
    action("resume", async () => {
        // 用户点恢复，就是「再信接口一次」：连续失败计数要一起归零，
        // 否则恢复后第一下失败就又停，等于白点。
        runtime.resetGenerationFailures?.();
        // 次数也要摘掉：恢复后红字还挂着「连续 2 次」，看着像刚点完就又失败了。
        // 原话留着——它仍是「上次为什么失败」的唯一线索。
        const lastError = runtime.state().lastError;
        if (lastError && typeof lastError === "object") delete lastError.count;
        await runtime.manual(async target => {
            Object.assign(runtime.state(), { paused: false, reason: "", status: "waiting" });
            await runtime.actions.saveState(target);
        });
        runtime.schedule();
    });
    action("recover", () => runtime.manual(target => runtime.actions.recover(target), { recovery: true }));
    action("undo", () => runtime.manual(target => runtime.actions.undo(target)));
    refreshAutomationUi(true);
}

function openAutomationHelp() {
    const modal = document.getElementById("cc-modal");
    if (!modal) return;
    const existing = modal.querySelector(".cc-help-overlay");
    if (existing) { existing.querySelector("button")?.focus(); return; }
    const opener = byId("help");
    const overlay = document.createElement("section");
    overlay.className = "cc-help-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "cc-automation-help-title");
    const header = document.createElement("div");
    header.className = "cc-help-header";
    const title = document.createElement("h2");
    title.id = "cc-automation-help-title";
    title.textContent = t("automation.help.title");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "cc-btn cc-btn-sm";
    close.textContent = t("automation.help.close");
    const dismiss = () => { overlay.remove(); opener?.focus({ preventScroll: true }); };
    close.addEventListener("click", dismiss);
    header.append(title, close);
    const body = document.createElement("div");
    body.className = "cc-help-body";
    body.tabIndex = 0;
    body.setAttribute("aria-label", t("automation.help.title"));
    for (const topic of ["start", "modes", "schedule", "example", "editing", "hiding", "controls", "undo", "troubleshooting", "requirements"]) {
        const section = document.createElement("section");
        const heading = document.createElement("h3");
        const paragraph = document.createElement("p");
        heading.textContent = t(`automation.help.${topic}.title`);
        paragraph.textContent = t(`automation.help.${topic}.body`);
        section.append(heading, paragraph);
        body.append(section);
    }
    overlay.append(header, body);
    overlay.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(); }
        if (event.key === "Tab") {
            event.preventDefault();
            (document.activeElement === close ? body : close).focus();
        }
    });
    modal.append(overlay);
    close.focus();
}

function updateOptions() {
    const mode = byId("mode")?.value;
    if (byId("options")) byId("options").hidden = mode === "manual";
    if (byId("hide-row")) byId("hide-row").hidden = mode !== "auto-approve";
}

/**
 * 「恢复并检查一批」是解锁入口，不能被「忙」永久关死。
 * 真在跑的时候先压住，但锁超过阈值就必须放行，否则只能刷新页面。
 * 压着的这段按秒复查，到点自动亮，不用用户再去别处戳一下。
 */
function syncRecoverState() {
    const el = byId("recover");
    if (!el) return;
    clearTimeout(recoverTickTimer);
    recoverTickTimer = null;
    if (!runtime || el.hidden) return;
    const stuckNow = runtime.busy ? runtime.stuck?.({ forAutoRelease: true }) : null;
    el.disabled = !runtime.host.identity() || (runtime.busy && !stuckNow);
    if (runtime.busy && !stuckNow) recoverTickTimer = setTimeout(syncRecoverState, 1000);
}

export function refreshAutomationUi(force = false) {
    if (!runtime || !byId("mode")) return;
    const config = runtime.state();
    const target = runtime.host.identity();
    if (renderedKey !== target?.key) {
        formDirty = false;
        renderedKey = target?.key;
        force = true;
    }
    if (force || !formDirty) {
        byId("mode").value = config.mode;
        byId("batch").value = config.batchSize;
        byId("keep").value = config.keepRecent;
        byId("hide").checked = config.hideAfterApprove;
    }
    updateOptions();
    // 这里以前会在重绘时把 paused/reason/status 强行改成「未暂停」，
    // 治的是分支切换后的假死，代价是渲染函数在改业务状态：manual() 刚写进盘的
    // paused=true 会被这一帧抹成 false，磁盘和内存各说一套。
    // 复位现在只有一个权威位置——manual() 收尾（成功与抛错两条都撤）。
    const state =
        config.mode === "manual"
            ? "manual"
            : runtime.busy
              ? config.status === "generating"
                  ? "generating"
                  : "committing"
              : config.pending
                ? "awaiting-review"
                : config.paused
                  ? "paused"
                  : runtime.busy
                    ? config.status
                    : config.status || "waiting";
    byId("state").textContent = t(`automation.state.${state}`);
    byId("state").dataset.tone =
        state === "paused" || state === "awaiting-review"
            ? "warn"
            : state === "completed" || state === "saved"
              ? "ok"
              : "";
    const store =
        runtime.host.context().chatMetadata?.extensions?.chat_compactor || {};
    const messages = runtime.host.context().chat || [];
    const ranges = store.approvedRanges || [];

    // 模式 chip：一眼看出现在按哪种模式、每批几楼在跑
    const chip = byId("chip");
    if (chip) {
        chip.textContent = `${t(`automation.modeShort.${config.mode}`)} · ${t("automation.chipBatch", {
            size: config.batchSize,
            keep: config.keepRecent,
        })}`;
    }
    renderNextLine(config, messages, ranges);

    // 进度条：显示「这一批里攒到几楼」，比按 240 楼总量算出来的细线直观
    const totalFloors = messages.length;
    const doneFloors = (getSummarizedRanges() || []).reduce(
        (sum, range) => sum + Math.max(0, range.end - range.start + 1),
        0,
    );
    const note = byId("progress-note");
    if (note) {
        note.textContent = t("automation.progressNote", {
            done: doneFloors,
            total: totalFloors,
        });
    }
    const bar = byId("progress");
    if (bar) {
        let percent = 0;
        let barState = "waiting";
        try {
            const manual = config.mode === "manual";
            const size = manual
                ? Number(getSettings().defaultRangeSize) || 20
                : Number(config.batchSize);
            const predicted = predictNextRange(messages, ranges, {
                batchSize: size,
                keepRecent: manual ? 1 : Number(config.keepRecent),
                skipZeroFloor: !!config.skipZeroFloor,
            });
            if (predicted.state === "ready") {
                percent = 100;
                barState = "ready";
            } else if (predicted.state === "complete") {
                percent = 100;
                barState = "complete";
            } else if (predicted.state === "stale") {
                // 区间越界不是「做完了」，进度条别画满
                percent = 0;
                barState = "waiting";
            } else if (predicted.state === "waiting") {
                const span = Math.max(
                    1,
                    predicted.endFloor - predicted.startFloor + 1,
                );
                const missing = Math.max(0, Number(predicted.missing) || 0);
                percent = Math.min(
                    100,
                    Math.max(0, Math.round(((span - missing) / span) * 100)),
                );
            }
        } catch {
            percent = 0;
        }
        bar.style.width = `${percent}%`;
        // 满格分「凑齐待发」和「这批已完成」两种，颜色一亮一灰，不会都读成已总结
        bar.dataset.state = barState;
    }
    const reason = byId("reason");
    const lastError = config.lastError;
    if (reason) {
        // 三层：手动暂停 > 失败（带次数）> 纯原因码。
        // 以前 lastError 和 config.reason 是 if/else，暂停原因码永远被
        // 接口原话盖掉，用户只能看到「signal timed out」却看不出是超时还是
        // 原文被改。现在原话留主行，原因译名挪到下面一行小字。
        const pausedByUser = config.paused && config.reason === "user-paused";
        const times = Number(lastError?.count) || 0;
        // skip = 本机状态类（另一个标签页持锁、存档不同步、请求被中断、读盘失败）：
        // 一次生成请求都没发出去，下一次触发就会自己重来。这些不该叫「失败」，
        // 也不该用红字——否则页面一次重载就能让面板挂上一条「总结失败」。
        // 老记录没有 level 字段，按 fail 处理（宁严勿宽）。
        const isSkip = lastError?.level === "skip";
        let head = "";
        let hint = "";
        if (pausedByUser) {
            head = reasonText("user-paused");
        } else if (lastError) {
            head = `⚠️ ${
                isSkip
                    ? t("automation.lastSkip")
                    : times >= 2
                      ? t("automation.lastErrorRepeat", { n: times })
                      : t("automation.lastError")
            }：${lastError.message || lastError.code}`;
            if (config.paused && config.reason) {
                hint = `${t("automation.pausedReason")}：${reasonText(config.reason)}`;
            }
        } else if (config.reason) {
            head = reasonText(config.reason);
        }
        reason.textContent = "";
        if (head) reason.appendChild(document.createTextNode(head));
        if (hint) {
            const more = document.createElement("span");
            more.className = "cc-reason-hint";
            more.textContent = hint;
            reason.appendChild(more);
        }
        // 手动暂停不是故障，不上红字。
        // 颜色交给样式表按主题算：写死 #c0392b 在深色主题里发闷，
        // 和 2.15.13 那批「硬编码色」是同一个毛病。
        // 三档：手动暂停 = 不染色；skip = 橙色留痕；真失败 = 红。
        reason.classList.toggle(
            "cc-reason-error",
            Boolean(lastError) && !pausedByUser && !isSkip,
        );
        reason.classList.toggle(
            "cc-reason-notice",
            Boolean(lastError) && !pausedByUser && isSkip,
        );
    }
    const settings = getSettings();
    // 这里以前直接拼 main-archive / none / independent-api，用户看不出是什么
    const preset = getPromptProfileById(settings.promptProfileId, settings);
    const style =
        !settings.stylePatchId || settings.stylePatchId === "none"
            ? t("status.styleNone")
            : STYLE_PATCHES.find((patch) => patch.id === settings.stylePatchId)?.label ||
              settings.stylePatchId;
    const channel =
        settings.summaryGenerationMode === "shared-api"
            ? t("status.channelShared")
            : t("status.channelIndependent");
    const model =
        settings.summaryGenerationMode === "independent-api"
            ? settings.independentApiConfig?.model || t("automation.profileUnset")
            : "";
    byId("profile").textContent = [channel, model, preset.label, style]
        .filter(Boolean)
        .join(" · ");
    const unresolved =
        config.journal &&
        !["completed", "undone", "invalidated"].includes(config.journal.phase);
    byId("pause").disabled =
        !target || config.mode === "manual" || config.paused;
    byId("resume").disabled =
        !target ||
        runtime.busy ||
        config.mode === "manual" ||
        !config.paused ||
        !!config.pending ||
        !!unresolved;
    byId("recover").hidden = !unresolved;
    syncRecoverState();
    byId("undo").disabled =
        !target ||
        runtime.busy ||
        !["completed", "saved", "originals-restored"].includes(
            config.journal?.phase,
        );
    byId("save").disabled =
        !target || runtime.busy || !!unresolved || config.schemaVersion !== 1;
    for (const id of [
        "cc-generate-draft",
        "cc-approve-draft",
        "cc-reject-draft",
    ]) {
        const button = document.getElementById(id);
        if (button) button.disabled = runtime.busy || !!unresolved;
    }
    if (!runtime.busy) renderCurrentDraft();
    refreshSegmentsPanel();
    refreshStatusPanel();
    refreshInjectionDepthControl();
}
