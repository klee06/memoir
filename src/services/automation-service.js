import {
    appendSummaryToStore,
    compactDraft,
    ensureAutomation,
    summarySnapshot,
} from "../state/automation-store.js";
import { notifySummaryStatus } from "../ui/reminder-ui.js";
import {
    isAwaitingReview,
    isJournalSettled,
    isJournalTerminal,
    isJournalUndoable,
    isPendingForeign,
    shouldResetLock,
} from "./automation-guard.js";
import {
    automationError,
    sourceSignature,
    visibilitySignature,
} from "./automation-host-adapter.js";
import {
    automaticProviderReady,
    isAutomaticResultUsable,
    selectAutomaticRange,
} from "./automation-policy.js";
import { hashMessageRange, isKnownHashVersion, resolveHashVersion } from "./segment-hash-service.js";
import { markApprovedRangeChanged } from "../state/chat-segment-store.js";
import { detectLegacyFloors, isRangeOrdered } from "./health-check-service.js";
import { contentRanges, isKnownDocState, markResumePoint } from "./state-snapshot-service.js";
import { t } from "../i18n.js";
import { notify } from "../utils.js";

// 一次生成的兜底天花板。真正的判超时在前面：单次请求 120 秒
// （providers/custom-provider.js 的 REQUEST_TIMEOUT_MS），而且 2.15.10 之后
// 超时不重试，所以正常路径最长就是 120 秒左右。
// 这里留 150 秒：够 120 秒超时后的收尾与写盘，又不至于让界面像死了一样挂着。
// 以前是 240 秒——那是「首试 + 重试」时代的余量，现在那个重试已经没了。
const GENERATION_TIMEOUT_MS = 150_000;

// 一次调度最多等几轮「酒馆忙完」事件，每轮等多久。
// 三轮分别对应三种规模的忙：一句普通回复（几秒）、长回复 + 存盘（十几秒）、
// 大档案写盘 + 注入同步（几十秒）。合计约 73 秒。
// 以前是固定 30 秒 × 6 轮 = 最坏 3 分钟，都是「酒馆其实早就闲了、只是事件没来」
// 的空等；现在每轮都短一些，真闲下来下一轮立刻就走。
const IDLE_GUARD_DELAYS = [8000, 20000, 45000];

/**
 * 这一次 execute() 为什么没跑成。
 * 以前所有拦截都是静默 return，界面上只剩一个「可以开始」却不动，
 * 手机端又看不到控制台，等于无从判断。现在每个拦截点都留一个代码，
 * 由 UI 翻译成人话，也由调用方判断要不要等一会儿再试。
 */
let lastSkip = null;

function skip(code) {
    lastSkip = { code, at: Date.now() };
    // 每一道拦截都留一行带原因的日志，手机上复制诊断时能直接看出卡在哪
    console.info(`【Memoir】exec skip=${code}`);
    return null;
}

function withTimeout(promise, ms, onTimeout) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
                onTimeout?.();
            } catch {
                /* ignore */
            }
            reject(automationError("timeout"));
        }, ms);
        promise.then(
            (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function permission(config) {
    return JSON.stringify([
        config.mode,
        config.batchSize,
        config.keepRecent,
        config.hideAfterApprove,
        config.paused,
        config.pending?.id || null,
        config.journal?.taskId || null,
        config.journal?.phase || null,
    ]);
}

function generationSettingsSignature(settings) {
    const { reviewReminderEnabled, fusionReminderThreshold, ...generation } =
        settings;
    return JSON.stringify(generation);
}

function waitForCheck(signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, 100);
        signal.addEventListener("abort", abort, { once: true });
    });
}

async function verifyApprovedSources(store, messages) {
    // 这里原先有一句 `if (store.memoirDataVersion !== 2) return;`（70c5bf9 引入），
    // 但 saveCumulativeSummary 每次存盘都把版本写成 3、迁移补丁写作 4，
    // 版本号再也回不到 2，这道闸门实际上从没打开过：已归档楼层被改也不拦。
    // 校验体本身会逐条跳过越界区间，不需要再套一层开关。
    let stale = false;
    for (const range of store.approvedRanges || []) {
        // 越界（比如导入的异常数据）直接跳过，绝不报错卡死
        if (range.startMes < 0 || range.endMes >= messages.length) continue;

        const source = messages.slice(range.startMes, range.endMes + 1);
        if (
            source.length !== range.endMes - range.startMes + 1 ||
            range.changed ||
            // 版本字段认不出来就跳过这一条：算不出可信的指纹，判死只会变成纯噪音，
            // 真正缺指纹的区间由体检那条「没有源指纹」负责提示。
            (isKnownHashVersion(range) &&
                (await hashMessageRange(source, resolveHashVersion(range))) !==
                    range.sourceHash)
        ) {
            // 抛错之前先把"是哪一条变了"写回 store：
            // 楼层统计的「有变动」格、体检的提示和「重新校验」按钮都读这个标记，
            // 只弹一句 source-changed 而不标记，用户根本找不到是哪一层出的问题。
            range.changed = true;
            if (range.id) markApprovedRangeChanged(range.id);
            stale = true;
        }
    }
    if (stale) throw automationError("source-changed");
}

/**
 * 下面两个是"手动操作前对账"的公共实现。
 * 必须是模块级函数：createAutomationActions 和 createAutomationService 两个作用域都要用，
 * 之前它们只挂在一个作用域里，另一处引用直接 ReferenceError（没有 code，界面只会显示
 * "自动操作失败"），把真正原因吃掉了。
 */
/**
 * 这次失败是不是「接口抖了一下」，值得再给一次机会。
 *
 * 只有它才走「连续两次才暂停」。其余都是确定性失败——原文被改、设置被改、
 * 注入不可用、配置不全、锁冲突——重试一百次结果一样，必须立刻停并且
 * 把原因说清楚，否则用户看到的是一句含糊的「等下次再试」，问题永远不暴露。
 */
function isTransientGenerationFailure(code, error) {
    if (
        code === "timeout" ||
        code === "generation-failed" ||
        code === "empty-response" ||
        code === "relay-empty"
    ) {
        return true;
    }
    if (code === "relay-http") {
        const status = Number(error?.status) || 0;
        return status === 429 || status >= 500;
    }
    return false;
}

/**
 * 内容指纹：只比正文、区间（剥掉 changed/updatedAt 等显示标记）、基准。
 * 不能用 summarySnapshot 直接比 —— 进了聊天页会重算 changed，
 * 盘上还是旧标记，于是"第一次点什么都报不同步"。
 */
function contentKey(storeOrSnapshot) {
    if (!storeOrSnapshot) return "";
    const summary = String(
        storeOrSnapshot.cumulativeSummary ?? storeOrSnapshot.summary ?? "",
    );
    const ranges =
        storeOrSnapshot.approvedRanges ?? storeOrSnapshot.ranges ?? [];
    const baselineSummary = String(
        storeOrSnapshot.approvedBaselineSummary ??
            storeOrSnapshot.baselineSummary ??
            "",
    );
    const baselineRanges =
        storeOrSnapshot.approvedBaselineRanges ??
        storeOrSnapshot.baselineRanges ??
        [];
    return JSON.stringify([
        summary,
        contentRanges(ranges),
        baselineSummary,
        contentRanges(baselineRanges),
    ]);
}

/**
 * 这里的"一样"一律指内容一样（正文 + 区间 + 基准），
 * 不含 changed/updatedAt 这类显示标记 —— 否则只要进页面重算一次标记，
 * 就会和盘上的旧标记"不一样"，把所有手动操作都拦下来。
 */
function sameSummary(left, right) {
    return contentKey(left) === contentKey(right);
}

/**
 * 只有"还在跑"的任务日志才算冲突；completed/undone/invalidated 都已经终结，
 * 拿它拦人只会让分支里每一下都报"不同步"（分支的旧日志是原聊天留下的）。
 */
function activeJournalId(config) {
    const journal = config?.journal;
    if (!journal) return "";
    // 做完的都不算「在跑」：saved / originals-restored 是收尾落盘没确认的残留，
    // 活儿其实已经干完了（undo() 认它），拿它去拦别的标签页会让人白等一场。
    if (isJournalSettled(journal.phase)) return "";
    return String(journal.taskId || "");
}

function inSyncWithDisk({ host, getStore }, remote, config, { settingsOnly = false } = {}) {
    return (
        Boolean(remote) &&
        contentKey(remote.store) === contentKey(getStore()) &&
        (settingsOnly ||
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat)) &&
        remote.store.automation?.pending?.id === config.pending?.id &&
        activeJournalId(remote.store.automation) === activeJournalId(config)
    );
}

/**
 * 盘上落后于本页时先落盘再比对。
 * 只在"盘上这一格是我们自己历史里的一格"时才敢这么做：那说明只是
 * 文件还没写完（刚生成完、刚采纳、刚建分支）。盘上是从没见过的内容，
 * 说明别的标签页改过 → 不能覆盖，照常报冲突。
 */
async function syncDiskThenRead(host, target, remote) {
    if (!isKnownDocState(remote?.store)) return remote;
    try {
        // 后面紧接着自己会读盘（下一行的 host.read），这里只要把内存写下去，
        // 不必再回读一遍整份存档。
        await host.save(target, () => true, { confirmWrite: false });
    } catch {
        /* 落盘失败就维持原样，后面照常比对 */
    }
    return host.capable() ? await host.read(target) : null;
}

export function createAutomationActions({
    host,
    getStore,
    getSettings,
    generate,
    syncInjection = async () => ({ ready: false }),
    canInject = () => ({ ready: false }),
    isEditing = () => false,
}) {
    const currentState = () =>
        ensureAutomation(getStore(), host.identity()?.key || "");

    /**
     * 采纳一条总结。
     * 默认顺手把顺序整理成楼层升序；总结区还有未保存的编辑时先不动结构
     * （否则用户按位置编辑的段落会错位），只提醒这次有乱序、去体检里处理。
     */
    const appendAccepted = (store, draft, taskId) => {
        const editing = Boolean(isEditing?.());
        appendSummaryToStore(store, draft, taskId, { reorder: !editing });
        if (editing && !isRangeOrdered(store.approvedRanges)) {
            notify("warning", t("health.reorderDeferred"));
        }
    };
    // 只比"会丢就会出事"的字段，不再整份 JSON 全等：
    // 主题/版本/其它插件写进来的字段顺序变化都不该被判成"没存上"。
    const settingsKey = (config) =>
        JSON.stringify({
            mode: String(config?.mode || ""),
            batchSize: Number(config?.batchSize) || 0,
            keepRecent: Number(config?.keepRecent) || 0,
            hideAfterApprove: config?.hideAfterApprove === true,
            paused: config?.paused === true,
            reason: String(config?.reason || ""),
            owner: String(config?.ownerChatKey || ""),
            phase: String(config?.journal?.phase || ""),
            pending: String(config?.pending?.id || ""),
        });

    /**
     * 隐藏/还原之后的确认。
     * ST 的 hideChatMessageRange 末尾自己会 saveChatConditional，盘上已经有结果了。
     * 这里先只读确认；确认不出来才补写一次——正常路径因此省掉一整份存档的写入，
     * 也少一次撞上 ST 覆盖校验（要求输入 OVERWRITE）的机会。
     */
    async function confirmHidden(target, verify) {
        try {
            return await host.confirm(target, verify);
        } catch (error) {
            if (error?.code !== "save-unconfirmed") throw error;
            return host.save(target, verify);
        }
    }

    const saveState = (target) => {
        // 🐼 获取版本

        const expectedState = settingsKey(getStore().automation);
        const expected = summarySnapshot(getStore());

        return host.save(
            target,
            (saved) =>
                sameSummary(saved.store, expected) &&
                settingsKey(saved.store.automation) === expectedState,
        );
    };

    async function saveTerminalPhase(target, journal, phase, fallback) {
        journal.phase = phase;
        currentState().status = phase;
        if (phase === "completed") currentState().lastError = null;
        try {
            await saveState(target);
            delete journal.saveUnconfirmed;
        } catch (error) {
            // 落盘没确认成功就把阶段降到 fallback，让"恢复"仍能补写一次——
            // 这条补写路径不能砍，砍了万一盘上真没写进去就永久丢数据。
            // 撤销被卡死的问题在 undo() 里单独解开，不靠伪造终态。
            journal.phase = fallback;
            journal.saveUnconfirmed = true;
            Object.assign(currentState(), {
                paused: true,
                status: "paused",
                reason: "save-unconfirmed",
            });
            throw error;
        }
    }

    async function validateDraft(target, draft, before) {
        host.assertCurrent(target);
        const messages = host
            .context()
            .chat.slice(draft.range.startMes, draft.range.endMes + 1);
        const signature = sourceSignature(messages);
        if (
            draft.chatKey !== target.key ||
            messages.length !== draft.range.endMes - draft.range.startMes + 1 ||
            (await hashMessageRange(messages, resolveHashVersion(draft))) !==
                draft.sourceHash
        )
            throw automationError("source-changed");
        host.assertCurrent(target);
        if (
            signature !==
            sourceSignature(
                host
                    .context()
                    .chat.slice(draft.range.startMes, draft.range.endMes + 1),
            )
        ) {
            throw automationError("source-changed");
        }
        if (!sameSummary(getStore(), before) || isEditing())
            throw automationError("summary-changed");
        if (host.busy()) throw automationError("busy");
    }

    async function finish(target, journal, assertValid = () => {}) {
        const config = currentState();
        if (config.hideAfterApprove && config.mode === "auto-approve") {
            const { startMes, endMes } = journal.range;
            const messages = host.context().chat;
            if (
                endMes >= messages.length - config.keepRecent ||
                (await hashMessageRange(
                    messages.slice(startMes, endMes + 1),
                    resolveHashVersion(journal),
                )) !== journal.sourceHash
            ) {
                throw automationError("source-changed");
            }
            host.assertCurrent(target);
            if (host.busy() || config.paused) throw automationError("busy");
            const projected = messages.map((message, index) =>
                index >= startMes && index <= endMes
                    ? { ...message, is_system: true }
                    : message,
            );
            const readiness = canInject({
                messages: projected,
                ranges: getStore().approvedRanges,
            });
            if (!readiness.ready)
                throw automationError(
                    readiness.reason || "injection-unavailable",
                );
            journal.hiddenIndexes = messages.flatMap((m, index) =>
                index >= startMes && index <= endMes && !m.is_system
                    ? [index]
                    : [],
            );
            journal.phase = "hiding";
            config.status = "hiding";
            // Persist intent before changing visibility so reload can distinguish interrupted hiding.
            await saveState(target);
            try {
                assertValid();
                host.assertCurrent(target);
                if (host.busy() || config.paused) throw automationError("busy");
                await host.hide(target, journal.hiddenIndexes, true);
                const status = await syncInjection();
                if (!status?.ready)
                    throw automationError(
                        status?.reason || "injection-unavailable",
                    );
                await confirmHidden(
                    target,
                    (saved) =>
                        sameSummary(saved.store, journal.after) &&
                        journal.hiddenIndexes.every(
                            (index) =>
                                saved.messages[index]?.is_system === true,
                        ),
                );
            } catch (error) {
                if (host.identity()?.key === target.key) {
                    journal.phase = "restoring";
                    config.paused = true;
                    // Keep the saved summary even when restoring original visibility fails.
                    await host.hide(target, journal.hiddenIndexes, false);
                    await confirmHidden(target, (saved) =>
                        journal.hiddenIndexes.every(
                            (index) =>
                                saved.messages[index]?.is_system !== true,
                        ),
                    );
                    journal.hiddenIndexes = [];
                    journal.phase = "saved";
                    await syncInjection();
                }
                throw error;
            }
        }
        await saveTerminalPhase(
            target,
            journal,
            "completed",
            journal.hiddenIndexes.length ? "hiding" : "saved",
        );
        // 🚨 小熊猫：自动续杯核心！
        const currentConfig = currentState();
        if (currentConfig.mode === "auto-approve" && !currentConfig.paused) {
            setTimeout(() => {
                const service = getAutomationRuntime();
                if (service) service.schedule("auto-resume-" + Date.now());
            }, 1500);
        }
    }

    async function commit(target, draft, before, assertValid = () => {}) {
        await validateDraft(target, draft, before);
        let remote = await host.readFresh(target);
        host.assertCurrent(target);
        const inSync = () =>
            contentKey(remote.store) === contentKey(before) &&
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat);
        if (!inSync()) {
            // 盘上有别的页面正在跑的任务 → 不能靠"先落盘"蒙混过去，直接冲突
            const theirs = activeJournalId(remote?.store?.automation);
            const theirPending = remote?.store?.automation?.pending?.id;
            if (theirs || theirPending) throw automationError("stale-tab");
            // 盘上落后（刚生成完还没写完）→ 先落盘，再比一次
            remote = await syncDiskThenRead(host, target, remote);
            host.assertCurrent(target);
        }
        if (!inSync()) {
            // 只是"消息指纹"对不上、但两边的总结内容完全一致：
            // 写回不会丢掉任何人写过的总结，可以继续（ST 自己的 integrity 校验
            // 会拦住真正的并发覆盖）。分支里消息字段被规范化过就会撞上这种情况。
            if (contentKey(remote?.store) !== contentKey(before)) {
                throw automationError("stale-tab");
            }
            console.warn(
                "【Memoir】消息指纹与存档不一致，但总结内容一致，继续提交",
            );
        }
        await verifyApprovedSources(getStore(), host.context().chat);
        await validateDraft(target, draft, before);
        assertValid();
        const store = getStore();
        const config = currentState();
        const taskId = draft.id;
        if (
            store.approvedRanges?.some(
                (r) =>
                    r.startMes <= draft.range.endMes &&
                    r.endMes >= draft.range.startMes,
            )
        ) {
            throw automationError("range-overlap");
        }
        config.journal = {
            taskId,
            ownerChatKey: target.key,
            phase: "committing",
            before,
            draft: compactDraft(draft),
            range: structuredClone(draft.range),
            sourceHash: draft.sourceHash,
            hashVersion: draft.hashVersion,
            hiddenIndexes: [],
            createdAt: Date.now(),
        };
        appendAccepted(store, draft, taskId);
        config.journal.after = summarySnapshot(store);
        config.pending = null;
        config.status = "committing";
        await saveState(target);
        host.assertCurrent(target);
        config.journal.phase = "saved";
        await syncInjection();
        return config.journal;
    }

    async function processRange({
        target,
        store,
        config,
        snapshot,
        range,
        settings,
        signal,
        assertValid,
        setStage,
        onTimeout,
    }) {
        notifySummaryStatus("generating", { range });
        const settingsSignature = generationSettingsSignature(settings);
        const configSignature = permission(config);
        const sourceVisibility = visibilitySignature(
            host.context().chat.slice(range.startMes, range.endMes + 1),
        );
        const draft = await withTimeout(
            generate({
                ...range,
                settings,
                signal,
                automatic: true,
            }),
            GENERATION_TIMEOUT_MS,
            onTimeout,
        );
        if (draft.providerInfo?.localFallbackUsed) {
            const reason =
                draft.providerInfo.localFallbackReason ||
                draft.response?.parseError ||
                "接口返回空内容或内容被过滤";
            config.lastError = {
                code: "empty-response",
                // 用了本地兜底：这一批没生成出可用正文，但没有报错、也没停机，
                // 草稿仍会进待审。按「没跑成」记，不按「失败」记，否则面板会
                // 在草稿明明还在的时候说一句「上次自动总结失败」。
                level: "skip",
                message: String(reason),
                at: Date.now(),
            };
        }
        draft.visibilitySignature = sourceVisibility;
        assertValid();
        config.pending = compactDraft(draft);
        config.reason = "";
        await validateDraft(target, draft, snapshot);
        assertValid();
        if (
            settingsSignature !== generationSettingsSignature(getSettings()) ||
            configSignature !== permission({ ...config, pending: null })
        ) {
            throw automationError("settings-changed");
        }
        if (config.mode === "draft" || !isAutomaticResultUsable(draft)) {
            setStage("committing");
            config.status = "awaiting-review";
            if (!isAutomaticResultUsable(draft)) {
                config.paused = true;
                config.reason = "result-needs-review";
            }
            await saveState(target);
            notifySummaryStatus("success", { range, mode: "draft" });
            // 这里原来排了一个 100ms 的 schedule("draft-resume-…")。
            // 2.15.22 起 schedule() 的第一步就是「有 pending 就退出去」，
            // 而走到这一行 pending 必然已经在（上面刚写），那次调度永远是空跑。
            // 真正的续杯由用户确认 / 丢弃后的动作、以及下一条楼层事件负责。
            return;
        }
        const guard = () => {
            assertValid();
            if (
                settingsSignature !==
                    generationSettingsSignature(getSettings()) ||
                configSignature !== permission({ ...config, pending: null })
            ) {
                throw automationError("settings-changed");
            }
        };
        setStage("committing");
        const journal = await commit(target, draft, snapshot, guard);
        // The journal itself changes the permission signature after adoption.
        await finish(target, journal, assertValid);
        notifySummaryStatus("success", { range, mode: "auto-approve" });
    }

    async function recover(target) {
        host.assertCurrent(target);
        const config = currentState();
        const journal = config.journal;
        // 只跳过真正终结的：saved / originals-restored 还要在这里补写收尾
        if (!journal || isJournalTerminal(journal.phase)) return;
        const remote = await host.read(target);
        host.assertCurrent(target);
        if (journal.ownerChatKey !== target.key || !journal.after)
            throw automationError("save-unconfirmed");
        if (
            ["undoing", "originals-restored"].includes(journal.phase) &&
            sameSummary(remote.store, journal.before) &&
            sameSummary(getStore(), journal.before) &&
            journal.hiddenIndexes.every(
                (i) => remote.messages[i]?.is_system !== true,
            )
        ) {
            config.paused = true;
            await syncInjection();
            await saveTerminalPhase(
                target,
                journal,
                "undone",
                "originals-restored",
            );
            return;
        }
        if (
            sameSummary(remote.store, journal.before) &&
            journal.phase === "committing" &&
            sourceSignature(remote.messages) ===
                sourceSignature(host.context().chat)
        ) {
            Object.assign(getStore(), structuredClone(journal.before));
            config.pending = journal.draft;
            journal.phase = "invalidated";
            config.paused = true;
            config.status = "awaiting-review";
            config.reason = "save-unconfirmed";
            await saveState(target);
            return;
        }
        const undoPending = ["undoing", "originals-restored"].includes(
            journal.phase,
        );
        if (
            (!sameSummary(getStore(), journal.after) &&
                !(undoPending && sameSummary(getStore(), journal.before))) ||
            !sameSummary(remote.store, journal.after)
        ) {
            throw automationError("save-unconfirmed");
        }
        // Never hide additional messages during recovery. Reconcile any interrupted hide by restoring originals.
        if (
            ["hiding", "restoring", "undoing", "originals-restored"].includes(
                journal.phase,
            )
        ) {
            await validateDraft(
                target,
                { ...journal, chatKey: target.key },
                summarySnapshot(getStore()),
            );
            await host.hide(target, journal.hiddenIndexes, false);
            await confirmHidden(target, (saved) =>
                journal.hiddenIndexes.every(
                    (index) => saved.messages[index]?.is_system !== true,
                ),
            );
            if (["undoing", "originals-restored"].includes(journal.phase)) {
                Object.assign(getStore(), structuredClone(journal.before));
                config.paused = true;
                config.reason = "";
                await syncInjection();
                await saveTerminalPhase(
                    target,
                    journal,
                    "undone",
                    "originals-restored",
                );
                return;
            }
            journal.hiddenIndexes = [];
        }
        config.paused = true;
        config.reason = "recovered";
        await syncInjection();
        await saveTerminalPhase(target, journal, "completed", "saved");
    }

    async function undo(target) {
        const config = currentState(),
            journal = config.journal;
        // 上一次收尾落盘没确认成功时阶段停在 saved / originals-restored，
        // 以前这会让撤销按钮永久灰掉。这里接受这两种"做完了但没写进盘"的状态，
        // 先补写一次再撤。入口条件与面板点亮撤销按钮的是同一份
        // isJournalUndoable()，别再各写一份列表——两处不一致时就会出现
        // 「按钮亮着、点下去说不可用」，或者更糟：按钮亮着、记录被清灰抹掉了。
        if (!journal || !isJournalUndoable(journal.phase))
            throw automationError("undo-unavailable");
        if (journal.saveUnconfirmed || journal.phase !== "completed") {
            try {
                await saveState(target);
                delete journal.saveUnconfirmed;
                journal.phase = "completed";
            } catch {
                /* 补写失败就照常往下走，盘上的一致性校验会给出明确原因 */
            }
        }
        await validateDraft(
            target,
            { ...journal, chatKey: target.key },
            journal.after,
        );
        const remote = await host.read(target);
        host.assertCurrent(target);
        if (
            !sameSummary(remote.store, journal.after) ||
            journal.hiddenIndexes.some(
                (index) =>
                    host.context().chat[index]?.is_system !== true ||
                    remote.messages[index]?.is_system !== true,
            )
        ) {
            throw automationError("undo-conflict");
        }
        journal.phase = "undoing";
        config.paused = true;
        await saveState(target);
        await host.hide(target, journal.hiddenIndexes, false);
        await confirmHidden(
            target,
            (saved) =>
                sameSummary(saved.store, journal.after) &&
                journal.hiddenIndexes.every(
                    (index) => saved.messages[index]?.is_system !== true,
                ),
        );
        // 这里不单独为 "originals-restored" 再写一次：recover() 把这一阶段算作
        // 可还原的中间态，紧接着的 saveTerminalPhase 会一次写到 "undone"。
        // 中间的崩溃窗口由 recover 的还原分支兜住，结果一致。
        journal.phase = "originals-restored";
        Object.assign(getStore(), structuredClone(journal.before));
        // 撤销之后，紧接着自动生成的那份草稿是拿"已被撤掉的那批总结"当上下文写出来的：
        // 留着它，面板会说「下一批 2–3 等你确认」，可真正的缺口已经退回 0–1，
        // 采纳它更会让这段正文建立在一份不存在的总结上。一并作废，让下一批重新对齐。
        config.pending = null;
        config.reason = "";
        await syncInjection();
        await saveTerminalPhase(
            target,
            journal,
            "undone",
            "originals-restored",
        );
    }

    async function acceptPending(target) {
        const config = currentState(),
            draft = config.pending;
        if (!draft) throw automationError("draft-unavailable");
        const journal = await commit(
            target,
            draft,
            summarySnapshot(getStore()),
        );
        // A human approval from the workspace never opts into hiding.
        config.paused = true;
        config.reason = "manual-operation";
        // 这一步是"采纳总结"，撤销它时顺带把暂停解掉
        markResumePoint();
        await saveTerminalPhase(target, journal, "completed", "saved");
        return {
            range: draft.range,
            cumulativeSummary: getStore().cumulativeSummary,
        };
    }

    // 人工审核（草稿面板）采用：和自动采用一样写 journal，保证「撤销最近采用」可用
    async function adoptDraft(target, draft) {
        if (!draft?.range || !draft?.sourceHash) {
            throw automationError("draft-unavailable");
        }
        host.assertCurrent(target);
        const messages = host
            .context()
            .chat.slice(draft.range.startMes, draft.range.endMes + 1);
        if (
            draft.chatKey !== target.key ||
            messages.length !== draft.range.endMes - draft.range.startMes + 1 ||
            (await hashMessageRange(messages, resolveHashVersion(draft))) !==
                draft.sourceHash
        ) {
            throw automationError("source-changed");
        }
        const config = currentState();
        const before = summarySnapshot(getStore());
        const taskId = draft.id || `manual_${Date.now()}`;
        config.journal = {
            taskId,
            ownerChatKey: target.key,
            phase: "committing",
            before,
            draft: compactDraft(draft),
            range: structuredClone(draft.range),
            sourceHash: draft.sourceHash,
            hashVersion: draft.hashVersion || 2,
            hiddenIndexes: [],
            createdAt: Date.now(),
        };
        appendAccepted(getStore(), draft, taskId);
        config.journal.after = summarySnapshot(getStore());
        config.pending = null;
        config.status = "committing";
        await saveState(target);
        host.assertCurrent(target);
        config.journal.phase = "saved";
        await syncInjection();
        config.paused = true;
        config.reason = "manual-operation";
        // 同上：撤销这次采纳时会恢复自动化
        markResumePoint();
        await saveTerminalPhase(target, config.journal, "completed", "saved");
        return {
            range: draft.range,
            cumulativeSummary: getStore().cumulativeSummary,
        };
    }

    return {
        processRange,
        recover,
        saveState,
        validateDraft,
        commit,
        finish,
        undo,
        acceptPending,
        adoptDraft,
    };
}

export function createAutomationService({
    host,
    getStore,
    getSettings,
    hasDraft = () => false,
    isEditing = () => false,
    onChange = () => {},
    onManualSettled = () => {},
    processRange,
    ignoreSymbol,
    actions,
    // 读盘失败后的重试间隔：默认只重试一次、5 秒后。
    // 5 秒还读不到，说明不是瞬时抖动，是盘的持续问题，再等只是把"停下来"
    // 往后推；下一次楼层变化通常几十秒内就到，那本来就是一次天然重试。
    // 提出来做参数是为了让测试能传 [1] 这种极短值，不必真等 5 秒。
    retryDelays = [5000],
    // 生成失败后「自己再跑一次」的间隔与 schedule() 的两级等待参数。
    // 提出来是为了让测试能传几十毫秒，不必真等 20 秒 / 30 秒。
    generationRetryDelayMs = 20000,
    scheduleStartDelayMs = 500,
    // 忙的时候自己再看的节奏：120ms → 300ms → 700ms。
    // 「忙完」事件有可能比 isGenerating 落回 false 早一点（酒馆在 finally 里才归位），
    // 被事件叫醒后仍忙，就按这三次短退避自己补看一眼——第一次 120ms 正好覆盖
    // 那点残余延迟，合计 1.12 秒；以前是 500ms × 2，慢半拍还少一次机会。
    // 传空数组 = 一次都不自己重试（用例拿它证明「完全靠事件」）。
    scheduleFastDelays = [120, 300, 700],
    // 兜底退避：只在宿主既不支持「等忙完」事件、又没有活跃任务可等时才会用到。
    // 真忙的常见时长（大档案写盘 + 注入同步）也就在几秒内，一次长退避足够盖上。
    scheduleSlowMs = 8000,
    scheduleSlowLimit = 1,
    // 「等酒馆忙完」每一轮的兜底时长。信号没来时自己醒一次，别把续杯永久挂住。
    // 合计约 73 秒；真结束不了的那一轮之后还有楼层事件重开窗口。
    idleGuardDelays = IDLE_GUARD_DELAYS,
    // 锁内等酒馆存盘的上限。默认 1.2 秒——2.15.19 之前是 5 秒且在锁里干等，
    // 等不到就整轮放弃。现在等不到就退锁、交给下面那条补跑。
    // 提成参数只为让测试传几十毫秒，不必真等 1.2 秒。
    saveWaitMs = 1200,
    // 等存盘超时后的补跑：退锁 500ms 再来，最多 6 次（约 3 秒）。
    // 关键点：**补跑不在锁里**。锁是跨标签页的，在里面干等会阻塞另一个窗口的
    // 体检/融合/撤销，手机上后台标签还会被节流成 1 秒一次。
    saveRetryStepMs = 500,
    saveRetryMax = 6,
}) {
    let epoch = 0;
    let timer = null;
    // 「等酒馆忙完」这次等待的撤销函数。换聊天 / 取消时要撤，
    // 否则旧监听会在新聊天上把 attempt 叫醒。
    let idleWaiter = null;
    const cancelIdleWait = () => {
        if (!idleWaiter) return;
        const cancel = idleWaiter;
        idleWaiter = null;
        try {
            cancel();
        } catch {
            // 监听已经被事件自己撤掉时再撤一次会报错，忽略
        }
    };
    // 等存盘超时后的补跑闹钟。和 schedule 的 timer、读盘 retryTimer 各自独立，
    // 但都只通过 run() 进入执行，run() 的 active 去重保证不会双跑。
    let saveRetryTimer = null;
    let controller = null;
    let active = null;
    // 「自己这批还在跑、等它落地再判」这一次回调挂在哪一批上。
    // 一批可能跑几分钟，期间每条楼层事件都会 schedule() 一次；不去重就会在
    // 同一个 active 上叠 N 个 then，落地时同时放出 N 次判定（幂等，但白吵）。
    let attachedTo = null;
    let stage = "idle";
    let stageSince = Date.now();
    // 手动操作被 busy 拦下时记录时间，供体检面板提示「释放」
    let busyNoticeAt = 0;
    // 没有活跃任务却卡在非 idle 状态超过这个时间，才算是死锁
    const STUCK_MS = 45000;
    // 长跑型手动操作（融合：网络请求 + 落盘）的正常耗时远超 45 秒，
    // 按普通阈值判会每都误报。给它一个宽松上限：
    // 正常融合实测 2 分钟左右，5 分钟还没完才是真挂死。
    const LONG_RUNNING_MS = 5 * 60 * 1000;
    // 融合出结果后还剩注入同步等收尾步骤，这些都是本地操作，
    // 20 秒还没走完就说明卡住了。
    const SETTLE_MS = 20000;
    // 手动操作等上一批退出时的上限。正常收尾（写盘 + 注入同步）都在 3 秒内；
    // 超过还在等，说明底层请求没响应 abort、active 永远不会结算。
    // 不能无限等：等下去 manualBusy 就再也回不来，整个插件都被判成"忙"。
    const MANUAL_ACTIVE_WAIT_MS = 3000;
    let manualBusy = false;
    let manualSince = 0;
    // 本次手动操作是否允许长时间执行（融合）
    let manualLongRunning = false;
    // 0 = 未进入收尾；>0 = 收尾开始时间。收尾阶段改用 SETTLE_MS 判定
    let settleSince = 0;
    let lastTrigger = "";
    let generationTimedOut = false;
    // 读盘失败后的静默重试：只重试一次，间隔见 retryDelays。
    // 读不到盘只是「这一次没法对账」，不是总结失败，不该弹窗、不该暂停、
    // 更不该把自动化永久停住（暂停后只有 execute() 能解除，而进 execute()
    // 又要先过 paused 这道门，等于自锁）。
    let retryTimer = null;
    let retryCount = 0;
    // 生成类失败的连续次数（接口报错 / 断流 / 空回 / 超时）。
    // 一次上游抽风不该把整条自动化停住：第一次只留痕、回等待，下一次楼层
    // 变化会自然再试；连续第二次才认定「接口真的不行」，暂停并弹窗。
    // 任何一次成功都清零，换聊天也清零（见 chatChanged）。
    let generationFailures = 0;
    // 生成失败后的「自己再跑一次」定时器与配额。
    // 为什么需要它：成功路径末尾才会排下一次 auto-resume，失败路径不排，
    // 于是「等下次楼层变化」在没人说话的存量档案上等于永久等待——界面停在
    // 「等待中」，按钮也可点，就是不动。这里给第一次瞬时失败补一次重试：
    // 20 秒后如果还没人触发，就自己再去敲一次门；敲第二下还失败才算「接口真不行」。
    // 与读盘的 retryTimer / retryCount 分开，两套计数语义不同，绝不能共用。
    let generationRetryTimer = null;
    let generationRetryUsed = false;
    // 间隔与上限见 createAutomationService 的形参（测试可传极小值）
    // 重试到点时上一批还在收尾（写盘 / 注入同步）就往后顺延，别把这次机会丢在忙上
    const GENERATION_RETRY_STEP_MS = 3000;
    const GENERATION_RETRY_MAX_DEFER = 10;
    // 「已确认区间暂时落在聊天长度之外」从什么时候开始算。
    // 刷新页面、切主题、改一条正则都会让酒馆重载聊天，重载中是拿不到完整楼层的；
    // 这里记下第一次撞见越界的时刻，交给 selectAutomaticRange 判断该等还是该报错。
    let outOfRangeSince = 0;

    /** 把「已经越界等了多久」递给策略层；第一次调用即开始计时 */
    function outOfRangeOptions() {
        const now = Date.now();
        if (!outOfRangeSince) outOfRangeSince = now;
        return { outOfRangeWaitedMs: now - outOfRangeSince };
    }

    function clearOutOfRangeWait() {
        outOfRangeSince = 0;
    }

    function changeStage(value) {
        stage = value;
        stageSince = Date.now();
    }
    const state = () =>
        ensureAutomation(getStore(), host.identity()?.key || "");
    const notify = () => onChange();

    const diskInSync = (remote, config, options) =>
        inSyncWithDisk({ host, getStore }, remote, config, options);

    /**
     * 读盘失败后排一次静默重试。
     *
     * 为什么不能暂停：paused 一旦置真，清掉它的代码在 execute() 开头，
     * 而进 execute() 又要先过 `if (config.paused) return skip(...)` 和
     * schedule() 里那道同名闸门——自己把自己锁死，只能等用户手点恢复。
     * 读盘失败是本地瞬时的，跟"总结失败"不是一回事，没理由停自动化。
     *
     * @returns {boolean} true = 已排上，调用方应直接 return；
     *   false = 重试次数用完，交给调用方走「回等待 + 留痕」。
     */
    function queueRetry(config, failureCode) {
        if (retryCount >= retryDelays.length) return false;
        const delay = retryDelays[retryCount];
        retryCount += 1;
        // 回等待而不是已暂停：界面显示「等待中」，这正是要的效果
        config.status = config.pending ? "awaiting-review" : "waiting";
        config.reason = "";
        config.paused = false;
        notify();
        clearTimeout(retryTimer);
        const scheduledEpoch = epoch;
        retryTimer = setTimeout(() => {
            retryTimer = null;
            // 期间换过聊天 / 被取消，这次重试作废
            if (scheduledEpoch !== epoch) return;
            void run();
        }, delay);
        // Node 下让这个定时器不要单独吊住进程（测试跑完就退出）；
        // 浏览器里没有 unref，判空即可
        if (typeof retryTimer?.unref === "function") retryTimer.unref();
        console.info(
            `【Memoir】读盘失败（${failureCode}），${delay / 1000} 秒后静默重试`,
        );
        return true;
    }

    /**
     * 生成类失败后排一次自己重试（只排一次，20 秒后）。
     *
     * 不进 execute() 的暂停分支，也不改 paused：状态仍是「等待中」，只是多了一个
     * 「到点自己再看一眼」的闹钟。到点时如果还在忙就顺延（最多 10 次，30 秒），
     * 忙过之后该跑自然会跑——这跟 schedule() 的忙等待是同一套判断。
     *
     * @returns {boolean} true = 已排上，调用方应直接 return（保持等待态）
     */
    function queueGenerationRetry(config, failureCode) {
        if (generationRetryUsed) return false;
        generationRetryUsed = true;
        config.status = config.pending ? "awaiting-review" : "waiting";
        config.reason = "";
        config.paused = false;
        notify();
        clearTimeout(generationRetryTimer);
        const scheduledEpoch = epoch;
        let deferred = 0;
        const attempt = () => {
            generationRetryTimer = null;
            // 期间换过聊天 / 被取消 / 被暂停，这次重试作废
            if (scheduledEpoch !== epoch) return;
            const now = state();
            if (now.mode === "manual" || now.paused || now.pending) return;
            if (active || manualBusy || host.busy()) {
                if (deferred < GENERATION_RETRY_MAX_DEFER) {
                    deferred += 1;
                    generationRetryTimer = setTimeout(attempt, GENERATION_RETRY_STEP_MS);
                }
                return;
            }
            console.info("【Memoir】按计划重试上一次失败的生成");
            void run();
        };
        generationRetryTimer = setTimeout(attempt, generationRetryDelayMs);
        if (typeof generationRetryTimer?.unref === "function") {
            generationRetryTimer.unref();
        }
        console.info(
            `【Memoir】生成失败（${failureCode}），${generationRetryDelayMs / 1000} 秒后静默重试一次`,
        );
        return true;
    }

    /**
     * 等存盘超时后，退锁再排一次。
     *
     * 为什么不在锁里继续等：Web Lock 是跨标签页的，在锁里等 30 秒等于把另一个
     * 窗口的体检 / 融合 / 撤销全部堵住；手机上后台标签还会被节流。
     * 为什么走 run() 而不是直接 execute()：补跑必须重新过一遍闸门
     * （manualBusy / host.busy / 暂停 / 待确认 / 草稿），手动操作永远优先。
     */
    function scheduleSaveRetry(next) {
        clearTimeout(saveRetryTimer);
        const scheduledEpoch = epoch;
        saveRetryTimer = setTimeout(() => {
            saveRetryTimer = null;
            // 期间换过聊天 / 被取消 / 被暂停，这次补跑作废
            if (scheduledEpoch !== epoch) return;
            void run({ saveRetry: next });
        }, saveRetryStepMs);
        if (typeof saveRetryTimer?.unref === "function") saveRetryTimer.unref();
    }

    function cancel() {
        epoch++;
        clearTimeout(timer);
        timer = null;
        // 「等酒馆忙完」的监听也属于这一次执行：换聊天 / 用户暂停 / 手动操作
        // 都要撤，否则旧监听会把 attempt 叫醒在新聊天上
        cancelIdleWait();
        // 等存盘的补跑也属于「这一次执行」：换聊天 / 手动操作 / 用户暂停都要作废，
        // 否则会在新聊天上补跑一次上一份存档的批次
        clearTimeout(saveRetryTimer);
        saveRetryTimer = null;
        // 退避重试也属于「这一次执行」，换聊天 / 手动操作时要一起作废，
        // 否则会在新聊天上跑一次旧的重试
        clearTimeout(retryTimer);
        retryTimer = null;
        // 生成失败的补跑同理：换聊天后旧聊天的配额与闹钟都不该带过去
        clearTimeout(generationRetryTimer);
        generationRetryTimer = null;
        generationRetryUsed = false;
        controller?.abort();
        // 挂载对象随这一次执行作废；不回位的话下一个 schedule() 会误以为
        // 「已经有人挂在 active 上了」而不挂，结果谁都不再叫醒它
        attachedTo = null;
    }

    async function execute({ saveRetry = 0 } = {}) {
        console.log(
            saveRetry
                ? `【Memoir】收到执行指令（等存盘补跑第 ${saveRetry} 次）`
                : "【Memoir】收到执行指令,开始检查楼层...",
        );
        lastSkip = null;
        const target = host.identity();
        if (!target) return skip("no-chat");
        if (active) return skip("running");
        if (manualBusy) return skip("manual-busy");
        if (host.busy()) return skip("host-busy");
        if (isEditing()) return skip("editing");
        const config = state();
        // 🚨 小熊猫：只要不是手动模式，且不是你自己点的暂停，强行解除一切封锁！
        // 判据统一走 automation-guard（shouldResetLock），和事件层清灰块、
        // 开机解封块同一份实现——这三处原来各写一份，漏一个条件就会把
        // 用户点的暂停或待审草稿的凭证抹掉。
        // 唯一的例外是 committing / hiding：这是有写入正在进行的阶段，
        // 抹掉 journal 之后另一页收尾时对不上账，这一批就再也撤不回去。
        if (
            shouldResetLock(config, target.key) &&
            !["committing", "hiding"].includes(config.status)
        ) {
            config.paused = false;
            config.reason = "";
            config.status = "idle";
            // 凭证只清「写着别的聊天」的那一种：它是切聊天 / 建分支留下的残留，
            // 不清理会让当前聊天永远停在 skip("pending")。
            // 本聊天的凭证走不到这一行——上面的 shouldResetLock 会先拦住。
            if (isPendingForeign(config.pending, target.key)) config.pending = null;
            if (config.journal && !isJournalSettled(config.journal.phase)) {
                // 只抹中途被打断的那几种。saved / originals-restored 是
                // 「做完了、收尾落盘没确认」，undo() 还认它，抹掉撤销入口就没了。
                config.journal = null;
            }
        }

        // 剩下的正常拦截（尊重你手动的暂停）
        if (config.mode === "manual") return skip("manual-mode");
        if (config.paused) return skip(config.reason || "paused");
        if (config.pending) return skip("pending");
        if (hasDraft()) return skip("draft");
        if (config.journal && !isJournalSettled(config.journal.phase)) {
            return skip(`journal-${config.journal.phase}`);
        }
        const reason = !host.capable()
            ? "capability-unavailable"
            : automaticProviderReady(getSettings());
        if (reason) {
            config.paused = true;
            config.reason = reason;
            notify();
            return skip(reason);
        }

        // 旧版楼层编号（从 1 开始）还没迁移就先不让总结，
        // 否则新旧编号混在一份文本里，之后很难对回来。
        if (detectLegacyFloors() === "legacy") {
            config.paused = true;
            config.reason = "legacy-floors";
            notify();
            return skip("legacy-floors");
        }
        const localEpoch = epoch;
        controller = new AbortController();
        generationTimedOut = false;
        const signal = controller.signal;
        stage = "generating";
        stageSince = Date.now();
        config.status = "generating";
        notify();
        try {
            await host.lock(target, async () => {
                const store = getStore();
                const snapshot = summarySnapshot(store);
                const saveWaitStart = Date.now();
                const deadline = saveWaitStart + saveWaitMs;
                const waitedMs = () => Date.now() - saveWaitStart;
                let observedSave = false,
                    consistent = false;
                for (let attempt = 0; attempt < 3; attempt++) {
                    while (host.saving?.()) {
                        observedSave = true;
                        if (Date.now() >= deadline) {
                            // 2.15.19 之前这里是唯一「什么都不留」的出口：只改状态就 return。
                            // 现在记下等了多久，然后**退锁**再排一次补跑（最多 6 次）。
                            // 补跑必须在锁外：锁是跨标签页的，在里面干等会堵住另一个
                            // 窗口的体检 / 融合 / 撤销。
                            config.status = "waiting";
                            lastSkip = {
                                code: "waiting-save",
                                at: Date.now(),
                                ms: waitedMs(),
                            };
                            if (saveRetry < saveRetryMax) {
                                console.warn(
                                    `【Memoir】等酒馆存盘超时 ${waitedMs()}ms，退锁后第 ${
                                        saveRetry + 1
                                    } 次补跑`,
                                );
                                scheduleSaveRetry(saveRetry + 1);
                            } else {
                                console.warn(
                                    `【Memoir】等酒馆存盘连续超时（已补跑 ${saveRetryMax} 次），等下次楼层变化`,
                                );
                            }
                            return;
                        }
                        await waitForCheck(signal);
                        host.assertCurrent(target);
                    }
                    // 等过存盘但没超时：记一行，区分「被存盘拖慢」和「压根没跑」
                    if (attempt === 0 && waitedMs() >= 300) {
                        console.info(
                            `【Memoir】等存盘 ${waitedMs()}ms 后开始对账`,
                        );
                    }
                    const remote = await host.readFresh(target);
                    host.assertCurrent(target);
                    signal.throwIfAborted();
                    const matches =
                        sameSummary(remote.store, snapshot) &&
                        sourceSignature(remote.messages) ===
                            sourceSignature(host.context().chat) &&
                        permission(
                            ensureAutomation(remote.store, target.key),
                        ) === permission(config);
                    if (matches && !host.saving?.()) {
                        consistent = true;
                        break;
                    }
                    // Only a save observed on this page warrants retrying a mismatch.
                    if (!observedSave && !host.saving?.()) break;
                    observedSave = true;
                    await waitForCheck(signal);
                }
                if (!consistent) throw automationError("stale-tab");
                // 对账已经过了，读盘重试计数归零。
                // 位置必须在这里而不是 execute() 开头：开头每次都会执行，
                // 一失败就清零会让重试次数永远攒不起来，变成无限重试。
                retryCount = 0;
                await verifyApprovedSources(store, host.context().chat);
                host.assertCurrent(target);
                signal.throwIfAborted();
                const selected = selectAutomaticRange(
                    host.context().chat,
                    store.approvedRanges || [],
                    config,
                    ignoreSymbol,
                    outOfRangeOptions(),
                );
                if (!selected.outOfRange) clearOutOfRangeWait();
                if (!selected.range) {
                    if (selected.reason !== "waiting")
                        throw automationError(selected.reason);
                    config.status = "waiting";
                    return skip("waiting");
                }
                const assertValid = () => {
                    host.assertCurrent(target);
                    signal.throwIfAborted();
                    if (
                        localEpoch !== epoch ||
                        config.paused ||
                        config.mode === "manual"
                    )
                        throw automationError("cancelled");
                };
                await processRange({
                    target,
                    store,
                    config,
                    snapshot,
                    range: selected.range,
                    settings: structuredClone(getSettings()),
                    signal,
                    assertValid,
                    setStage: (value) => {
                        changeStage(value);
                        config.status = value;
                        notify();
                    },
                    onTimeout: () => {
                        generationTimedOut = true;
                        try {
                            controller?.abort();
                        } catch {
                            /* ignore */
                        }
                    },
                });
                // 这一批真的生成出来了，连续失败计数清零。
                // 放在 processRange 之后而不是对账清零的位置：对账成功但生成失败
                // 这才叫「连续失败」，读盘重试的 retryCount 是另一件事。
                // 补跑配额也一起还回去：下一次抽风仍然值得一次自己重试。
                generationFailures = 0;
                generationRetryUsed = false;
                clearTimeout(generationRetryTimer);
                generationRetryTimer = null;
            });
        } catch (error) {
            // 被主动作废的执行：切聊天 / 手动操作 / 释放内存锁都会 epoch++。
            // 生成请求和读盘都不响应 abort（前者要等四分钟兜底，后者用
            // AbortSignal.timeout 要跑满 45 秒），迟到才结算。这时写失败就成了
            // "刚取消就报失败"，而且会把界面永远留在「生成中」。
            // 只拦这两种迟到码：普通取消（cancelled）是立刻返回的，属于本次执行的
            // 真实结果，仍要走下面的「回等待 / 标记取消」路径。
            if (
                localEpoch !== epoch &&
                (error?.code === "timeout" || error?.code === "read-timeout")
            ) {
                if (["generating", "committing", "hiding"].includes(config.status)) {
                    config.status = config.pending
                        ? "awaiting-review"
                        : "waiting";
                    config.reason = "";
                }
                return;
            }
            if (host.identity()?.key === target.key) {
                // 🚨 只有本服务自己主动取消才算“用户取消”；
                // 接口超时 / 断流 / 上游拒绝一律当失败报出来
                const aborted =
                    error?.code === "timeout"
                        ? false
                        : signal.aborted && !generationTimedOut;
                const unresolved =
                    config.journal && !isJournalSettled(config.journal.phase);
                if (aborted && stage === "generating" && !unresolved) {
                    if (!config.paused) {
                        config.reason = "";
                        config.status = config.pending
                            ? "awaiting-review"
                            : "waiting";
                    }
                    return;
                }
                // 浏览器把中断报成 AbortError，数字码 20，name 才是可读的。
                // 它不是接口故障：页面重载 / 切后台 / 网络层掐断都长这样，
                // 当成 generation-failed 会把一次正常重载记成"总结失败"并停下自动化。
                const isAbort =
                    error?.name === "AbortError" ||
                    error?.code === 20 ||
                    error?.code === "ABORT_ERR";
                const failureCode =
                    error?.code === "timeout"
                        ? "timeout"
                        : aborted
                          ? "cancelled"
                          : isAbort
                            ? "request-aborted"
                            : typeof error.code === "string"
                              ? error.code
                              : "generation-failed";

                // 读盘失败只是「这一次没法对账」，不是总结失败。
                // 先静默重试一次；还失败就放弃本轮，回等待，不暂停、不弹窗。
                // 但要留痕：只写 lastError。手机上看不到控制台，如果连一句提示
                // 都没有，读盘坏了会表现成「一直在等楼层」，比报错更难排查。
                if (failureCode === "read-failed" || failureCode === "read-timeout") {
                    if (queueRetry(config, failureCode)) return;
                    config.status = config.pending
                        ? "awaiting-review"
                        : "waiting";
                    config.reason = "";
                    config.paused = false;
                    config.lastError = {
                        code: failureCode,
                        // 读盘失败是「这次没法对账」，不是总结失败：不暂停、不弹窗。
                        // level 让界面用橙色留痕 + 「上次没跑成」，别用红字说成失败。
                        level: "skip",
                        // 按码给文案：read-failed（读不到）和 read-timeout（读超时）
                        // 该让人看到的东西不一样，混用一句「读取存档失败」等于没说。
                        message: t(`automation.reason.${failureCode}`),
                        at: Date.now(),
                    };
                    retryCount = 0;
                    notify();
                    console.warn(
                        `【Memoir】读盘连续失败（${failureCode}），本轮放弃。已回到等待，下次楼层变化会再试`,
                    );
                    return;
                }

                // 本机状态类失败：锁在别处、盘上对不上、收尾没确认、请求被中断。
                // 数据在这边内存里是好的，下一次保存自然会带上，不需要暂停，
                // 也不需要重试——等下一次自然触发即可。
                if (
                    failureCode === "another-tab" ||
                    failureCode === "stale-tab" ||
                    failureCode === "save-unconfirmed" ||
                    failureCode === "request-aborted"
                ) {
                    config.status = config.pending
                        ? "awaiting-review"
                        : "waiting";
                    config.reason = "";
                    config.paused = false;
                    config.lastError = {
                        code: failureCode,
                        // 这三类 + 请求中断都是「本机状态」：数据还在，下一次触发就会重来，
                        // 所以按 skip 记。用红字说成「总结失败」会把一次页面重载记成故障。
                        level: "skip",
                        // 三个码各有各的说法：锁定在别的标签页 ≠ 读不到存档，
                        // 一律写「读不到存档」会把人往错的方向带。
                        message: t(`automation.reason.${failureCode}`),
                        at: Date.now(),
                    };
                    notify();
                    console.warn(
                        `【Memoir】本轮跳过（${failureCode}），不暂停，等下次触发`,
                    );
                    return;
                }

                // 生成类失败：一次上游抽风不该把整条自动化停住。
                // 第一次只留痕、回等待，下一次楼层变化会自然再试；
                // 连续第二次才认定「接口真的不行」，暂停并弹窗。
                // 注意只对非取消累加：用户主动取消不是「接口失败」，
                // 它走上面那条 return，不该消耗这一次机会。
                if (!aborted) {
                    const errCode =
                        error.status ||
                        error.code ||
                        error.statusCode ||
                        "UNKNOWN";
                    const errMsg =
                        error.message ||
                        error.response?.statusText ||
                        error.error?.message ||
                        "请求失败，请检查 API 配置或网络";
                    config.lastError = {
                        code: String(errCode),
                        level: "fail",
                        message: String(errMsg),
                        at: Date.now(),
                    };
                    if (isTransientGenerationFailure(failureCode, error)) {
                        generationFailures += 1;
                        if (generationFailures < 2) {
                            // 第一次抽风：回等待 + 留痕，并排一次 20 秒后的自己重试。
                            // 没有这个闹钟的话，「等下次楼层变化」在没人说话的存量档案上
                            // 就是永久等待——界面显示「可以开始」，实际一动不动。
                            //
                            // 但超时不排：它的来历是「跑满 120 秒一个字都没吐」，
                            // 20 秒后再试等于再等 2 分钟，单批要耗到 4 分多钟才肯停。
                            // 这与 transport 层「超时不重试、总预算只剩 30 秒」是同一条判断。
                            // 超时只留痕、回等待：下一条消息或用户点《恢复》就继续，
                            // 人手动的入口一个不少。
                            if (
                                failureCode !== "timeout" &&
                                queueGenerationRetry(config, failureCode)
                            ) {
                                console.warn(
                                    `【Memoir】生成失败（${failureCode}）第 ${generationFailures} 次，不暂停，${generationRetryDelayMs / 1000} 秒后自己再试一次`,
                                );
                                return;
                            }
                            // 走到这里有两种情况：上一轮的补跑配额已经用光，
                            // 或者这次是超时（不补跑）。都回等待，交给下一次楼层变化。
                            config.paused = false;
                            config.status = config.pending
                                ? "awaiting-review"
                                : "waiting";
                            config.reason = "";
                            notify();
                            console.warn(
                                `【Memoir】生成失败（${failureCode}）第 ${generationFailures} 次，不暂停，等下次楼层变化再试`,
                            );
                            return;
                        }
                    } else {
                        // 确定性失败：立刻停，但别把上一次接口抖动的账留到下次
                        generationFailures = 0;
                    }
                }

                // 用户自己点的暂停不能被这次迟到结算改写。
                // 暂停按钮已经 cancel() 掉了在跑的请求，它必然以取消/中断的形式回来；
                // 这时候再写 paused=true + reason=cancelled，界面就从「你暂停了」
                // 变成「任务已取消」，等于把用户的动作记成了故障。
                if (config.reason === "user-paused" && aborted) {
                    if (config.status !== "paused") config.status = "paused";
                    return;
                }
                config.paused = true;
                config.reason = failureCode;
                config.status = "paused";
                // 停下来就别再挂着补跑闹钟，否则 20 秒后它会自己敲一次被 run() 拦回
                clearTimeout(generationRetryTimer);
                generationRetryTimer = null;
                // 次数只对「连续两次」那档有意义：确定性失败（原文被改、
                // 设置被改、注入不可用）重试一百次结果一样，count 留空，
                // 文案仍是「上次自动总结失败」，不至于说成「连续 1 次」。
                if (config.lastError && generationFailures >= 2) {
                    config.lastError.count = generationFailures;
                }
                // 👇 小熊猫的通知代码！
                if (!aborted) {
                    notifySummaryStatus("failed", {
                        reason: config.lastError.message,
                        code: config.lastError.code,
                        count: config.lastError.count,
                    });
                }
                // 只有"真的生成了但没确认"这种情况才值得再对一次账。
                // 2.15.8 之后，读盘失败和本机状态类失败在上面的分支里已经 return 了，
                // 原来这里那张排除名单（another-tab / stale-tab / read-failed /
                // read-timeout / save-unconfirmed）已经恒不命中，属于死代码，删掉。
                if (
                    !host.busy() &&
                    (!config.journal ||
                        isJournalSettled(config.journal.phase))
                ) {
                    try {
                        await host.lock(target, async () => {
                            const saved = await host.read(target);
                            host.assertCurrent(target);
                            if (
                                !sameSummary(
                                    saved.store,
                                    summarySnapshot(getStore()),
                                ) ||
                                sourceSignature(saved.messages) !==
                                    sourceSignature(host.context().chat) ||
                                (saved.store.automation?.pending &&
                                    saved.store.automation.pending.id !==
                                        config.pending?.id)
                            ) {
                                throw automationError("stale-tab");
                            }
                            await actions?.saveState(target);
                        });
                    } catch (failure) {
                        config.reason = failure.code || "save-unconfirmed";
                    }
                }
            }
        } finally {
            controller = null;
            changeStage("idle");
            notify();
        }
    }

    function run({ saveRetry = 0 } = {}) {
        if (active) return active;
        active = execute({ saveRetry })
            .catch((error) => {
                // 任何没被内部接住的异常都不能变成静默失败
                console.error("【Memoir】自动总结异常", error);
            })
            .finally(() => {
                active = null;
            });
        return active;
    }

    return {
        state,
        run,
        cancel,
        actions,
        host,
        get busy() {
            return stage !== "idle" || manualBusy;
        },
        /** 最近一次 execute() 没跑成的原因，UI 与调用方都读这个 */
        get lastSkip() {
            return lastSkip;
        },
        /**
         * 由事件层补写「这次为什么没跑成」。
         *
         * 检查窗口到期、仍在忙这件事只有 app.js 知道，服务内部看不见；
         * 不写下来，面板就只能显示「可以开始」而没有原因，事后再也查不到。
         * 下一次 execute() 开头会把 lastSkip 清空，所以这条不会永久挂着。
         */
        noteSkip(code, extra = {}) {
            if (!code) return;
            lastSkip = { code, at: Date.now(), ...extra };
            notify();
        },
        get committing() {
            return stage === "committing" || stage === "hiding";
        },
        /**
         * 卡死检测：只有「没有活跃任务却停在非 idle」或「刚被 busy 拦过一次」才报告，
         * 正常生成/提交期间 active 存在，不会误报。
         *
         * @param {{forAutoRelease?: boolean}} options
         *   forAutoRelease=true 时忽略 flagged 判据。flagged 只代表"有人被 busy
         *   拦过、该给个释放按钮"，不代表真的超时；如果拿它去自动复位，
         *   用户连点两次就能把正在跑的融合锁抢掉。
         */
        stuck({ forAutoRelease = false } = {}) {
            const now = Date.now();
            const stale = stage !== "idle" && !active && now - stageSince >= STUCK_MS;
            // 手动操作分三档：收尾 20 秒 / 长跑 5 分钟 / 普通 45 秒
            const manualLimit =
                settleSince > 0
                    ? SETTLE_MS
                    : manualLongRunning
                      ? LONG_RUNNING_MS
                      : STUCK_MS;
            const manualAnchor = settleSince > 0 ? settleSince : manualSince;
            // 这里不再要求 active 为空：底层请求不结算时 active 会一直挂着，
            // 而 manualBusy 早就该超时了。只看手动锁自己的时长。
            const manualStale =
                manualBusy &&
                manualAnchor > 0 &&
                now - manualAnchor >= manualLimit;
            const flagged =
                !forAutoRelease &&
                busyNoticeAt > 0 &&
                (stage !== "idle" || manualBusy) &&
                now - busyNoticeAt < 5 * 60 * 1000;
            if (!stale && !manualStale && !flagged) return null;
            const since = flagged
                ? busyNoticeAt
                : manualStale
                  ? manualAnchor
                  : stageSince;
            return {
                stage: stage === "idle" ? "manual" : stage,
                seconds: Math.max(1, Math.round((now - since) / 1000)),
            };
        },
        /** 释放卡死：中断悬挂的旧任务，只清内存里的锁，不动已保存的数据 */
        release() {
            // epoch++ 让旧任务在下一个校验点自行退出，避免它稍后回来覆盖状态
            cancel();
            controller = null;
            active = null;
            manualBusy = false;
            manualLongRunning = false;
            settleSince = 0;
            busyNoticeAt = 0;
            manualSince = 0;
            changeStage("idle");
            // 配置里的阶段也要归位，否则状态文字还停在"提交中"
            const config = state();
            if (config && ["committing", "hiding", "generating"].includes(config.status))
                config.status = "idle";
            notify();
            return true;
        },
        schedule(trigger) {
            if (trigger && trigger === lastTrigger) return;
            if (trigger) lastTrigger = trigger;

            // 先清除以前排队的定时器，防止重复触发
            clearTimeout(timer);
            // 上一轮挂的「等忙完」监听也要一起撤，否则换聊天后旧回调会醒在新聊天上
            cancelIdleWait();
            const scheduledEpoch = epoch;
            let fastDeferred = 0;
            let slowDeferred = 0;
            // 一次调度最多等几轮事件，每轮的兜底时长见 idleGuardDelays
            // （8s → 20s → 45s，合计约 73 秒）。封顶是为了「酒馆一直忙」
            // 这种异常不会变成永久后台唤醒。
            let idleWaits = 0;
            // 上一轮是被「忙完事件」叫醒的。事件有可能比 isGenerating 落回 false
            // 更早一点（酒馆在 finally 里才归位），此时再挂一轮事件等待，
            // 下一次事件可能远到下一句话，兜底就成了好几秒。被叫醒后仍忙，
            // 改用几次短退避自己再看一眼，别把「差几十毫秒」拖成十几秒。
            let wokenByEvent = false;
            // 兜底自己醒的（不是事件）：那说明信号没来，还可以再挂一轮更长的兜底。
            // 事件醒的则相反——再挂一轮等的是「下一句话」，等于把「差几十毫秒」
            // 拖成十几秒，所以改用短退避自己补看。
            const onIdle = (wake) => {
                wokenByEvent = !wake?.timedOut;
                attempt();
            };

            const attempt = () => {
                timer = null;
                cancelIdleWait();
                if (scheduledEpoch !== epoch) return;

                const config = state();
                // 「忙」和「不该跑」要分开：
                //   忙 = 上一批还在收尾（写盘 + 注入同步），等一会儿就该能跑，
                //        丢掉这次信号就没有第二次机会，自动化会停摆到下一句话；
                //   不该跑 = manual / 暂停 / 待确认 / 草稿，这些要用户动手，
                //        重试只会空转。
                const blocked = active || manualBusy || host.busy();
                if (
                    blocked ||
                    config.mode === "manual" ||
                    config.paused ||
                    // 有一份生成结果等人处理（待审草稿 / 自动模式下结果不可用），
                    // 凭证不清就不该再生成同一区间——否则就是覆盖事故。
                    // 凭证上写着别的聊天时不算（切聊天 / 分支残留）。
                    isAwaitingReview(config, host.identity()?.key) ||
                    hasDraft()
                ) {
                    // 1）自己这一批还没落地：直接挂在它后面，落地立刻重判，零定时器。
                    //    同一批只挂一次：一批可能跑几分钟，期间每条楼层事件都会
                    //    走到这里，不去重就在同一个 active 上叠 N 个 then，落地
                    //    时一次放出 N 次判定（幂等，但白吵、还会连锁再挂）。
                    if (active) {
                        if (attachedTo === active) return;
                        const landing = active;
                        attachedTo = landing;
                        Promise.resolve(landing)
                            .then(() => {
                                if (attachedTo === landing) attachedTo = null;
                                attempt();
                            })
                            .catch((error) => {
                                attachedTo = null;
                                console.warn("【Memoir】续跑判定异常", error);
                            });
                        return;
                    }
                    // 2）酒馆自己在生成：等它这一轮结束的事件。
                    //    只在「酒馆忙」时等，手动操作（融合 / 撤销 / 确认）不走这条：
                    //    那些动作结束不发这一组事件，等事件会把续杯拖到兜底时长上。
                    //    每一轮的兜底时长按 idleGuardDelays 递增（8s → 20s → 45s），
                    //    三轮封顶——以前是 30 秒 × 6 轮，最坏 3 分钟的空等。
                    if (
                        !active &&
                        host.busy() &&
                        !wokenByEvent &&
                        idleWaits < idleGuardDelays.length &&
                        typeof host.whenIdle === "function"
                    ) {
                        const guardMs = idleGuardDelays[idleWaits];
                        const cancel = host.whenIdle(onIdle, { guardMs });
                        if (cancel) {
                            idleWaits += 1;
                            idleWaiter = cancel;
                            return;
                        }
                    }
                    wokenByEvent = false;
                    // 3）兜底：宿主不支持事件（或没有 active 可等）时，按
                    //    120 → 300 → 700ms 自己再看三次，合计约 1.1 秒。
                    //    第一次 120ms 正好覆盖「事件比 isGenerating 早一点」的残余延迟。
                    if (blocked && fastDeferred < scheduleFastDelays.length) {
                        const delay = scheduleFastDelays[fastDeferred];
                        fastDeferred += 1;
                        timer = setTimeout(attempt, delay);
                        return;
                    }
                    if (blocked && slowDeferred < scheduleSlowLimit) {
                        slowDeferred += 1;
                        timer = setTimeout(attempt, scheduleSlowMs);
                        console.info(
                            `【Memoir】仍在忙，${Math.round(scheduleSlowMs / 1000)} 秒后再试（第 ${slowDeferred} 次）`,
                        );
                    }
                    return;
                }
                fastDeferred = 0;
                slowDeferred = 0;

                // 检查当前楼层是否满足条件
                const selected = selectAutomaticRange(
                    host.context().chat,
                    getStore().approvedRanges || [],
                    config,
                    ignoreSymbol,
                    outOfRangeOptions(),
                );
                if (!selected.outOfRange) clearOutOfRangeWait();

                // 如果状态不是 waiting，立刻开跑
                if (selected.reason !== "waiting") {
                    void run();
                }
            };

            // 延迟 500 毫秒执行，让出主线程给酒馆去存盘，避免并发冲突
            timer = setTimeout(attempt, scheduleStartDelayMs); // 👈 毫秒单位，500 毫秒后执行
        },
        chatChanged() {
            cancel();
            lastTrigger = "";
            // 换聊天等于换一套楼层，上一页的越界计时不能带过来
            clearOutOfRangeWait();
            // 换聊天也换了一份接口运气，上一份聊天的连续失败不该算到这一份头上
            generationFailures = 0;
            notify();
        },
        dispose() {
            cancel();
        },
        // 用户手动点「恢复」= 再给接口一次机会。计数不归零的话，
        // 恢复之后第一次失败就立刻又停下，等于恢复没起作用。
        resetGenerationFailures() {
            generationFailures = 0;
            // 恢复 = 重新给一次机会，补跑配额也还回去；旧闹钟直接作废，
            // 免得恢复后与手动那一次撞成双跑
            generationRetryUsed = false;
            clearTimeout(generationRetryTimer);
            generationRetryTimer = null;
        },
        async manual(
            action,
            {
                invalidate = false,
                recovery = false,
                settingsOnly = false,
                longRunning = false,
            } = {},
        ) {
            if (this.committing || manualBusy) {
                // 只看真实超时，不看 flagged —— 否则连点两次就能抢走正在跑的锁
                const deadlock = this.stuck({ forAutoRelease: true });
                if (!active && deadlock) {
                    // 自己这页残留的状态：直接复位，不让一句"请稍后重试"把人卡死
                    manualBusy = false;
                    manualSince = 0;
                    manualLongRunning = false;
                    settleSince = 0;
                    busyNoticeAt = 0;
                    changeStage("idle");
                } else if (recovery && deadlock) {
                    // 用户主动点了「恢复」，锁也已经超过阈值：不再等那个
                    // 永远不会结算的旧任务。恢复不生成新总结、不重复写入，
                    // 后面仍然走磁盘对账，所以摘掉内存锁是安全的。
                    cancel();
                    controller = null;
                    active = null;
                    manualBusy = false;
                    manualSince = 0;
                    manualLongRunning = false;
                    settleSince = 0;
                    busyNoticeAt = 0;
                    changeStage("idle");
                    notify();
                } else if (active) {
                    // 上一批还在跑：等它结束（最多 8 秒），而不是立刻拒绝
                    await Promise.race([
                        Promise.resolve(active).catch(() => {}),
                        new Promise((resolve) => setTimeout(resolve, 8000)),
                    ]);
                    if (this.committing || manualBusy) {
                        busyNoticeAt = Date.now();
                        // 让体检区立刻出现「释放」，不用等下次手动刷新
                        notify();
                        throw automationError("busy");
                    }
                } else {
                    // 阶段交接的瞬间：给一点缓冲，避免正常保存被误判
                    await new Promise((resolve) => setTimeout(resolve, 800));
                    if (this.committing || manualBusy) {
                        busyNoticeAt = Date.now();
                        notify();
                        throw automationError("busy");
                    }
                }
            }
            const target = host.identity();
            if (!target) throw automationError("chat-changed");
            manualBusy = true;
            manualSince = Date.now();
            manualLongRunning = longRunning;
            settleSince = 0;
            // 交给 action：出结果、只剩收尾动作时调一下，
            // 锁的判定阈值从"长跑 5 分钟"切到"收尾 20 秒"。
            const markSettling = () => {
                if (settleSince === 0) settleSince = Date.now();
            };
            try {
                cancel();
                // 上一批可能因为底层请求不响应 abort 而永不结算，这里不能死等。
                // 等满 MANUAL_ACTIVE_WAIT_MS 就继续，后面的 host.lock 与
                // 磁盘一致性校验仍然会拦住真正冲突的写入。
                if (active)
                    await Promise.race([
                        Promise.resolve(active).catch(() => {}),
                        new Promise((resolve) =>
                            setTimeout(resolve, MANUAL_ACTIVE_WAIT_MS),
                        ),
                    ]);
                host.assertCurrent(target);
                const invoke = async () => {
                    const config = state();
                    let remote = host.capable()
                        ? await host.readFresh(target)
                        : null;
                    host.assertCurrent(target);
                    const inSync = () =>
                        diskInSync(remote, config, { settingsOnly });
                    if (!recovery && remote && !inSync()) {
                        // 盘上有别的页面正在跑的任务 / 待确认草稿 → 绝不"先落盘覆盖"，直接报冲突
                        const theirs = activeJournalId(remote.store.automation);
                        const theirPending = remote.store.automation?.pending?.id;
                        if (
                            (theirs && theirs !== activeJournalId(config)) ||
                            (theirPending && theirPending !== config.pending?.id)
                        )
                            throw automationError("stale-tab");
                        // 盘上落后于本页：先落盘再比一次。
                        // 刚建分支、刚生成完、刚点完保存都会撞上这种情况。
                        remote = await syncDiskThenRead(host, target, remote);
                        host.assertCurrent(target);
                    }
                    if (!recovery && remote && !inSync())
                        throw automationError("stale-tab");
                    // 先确认没有待对账的记录，再改暂停态。反过来先写 paused，
                    // 一旦这里抛出 recovery-required，就会留下一个假的暂停态。
                    // 判据用 isJournalSettled：saved / originals-restored 也要放行，
                    // 否则「收尾落盘没确认」会把撤销按钮顶成 recovery-required，
                    // 而 undo() 明明认得这两个阶段——一条永远进不去的路。
                    if (
                        !recovery &&
                        config.journal &&
                        !isJournalSettled(config.journal.phase)
                    ) {
                        throw automationError("recovery-required");
                    }
                    if (config.mode !== "manual") {
                        config.paused = true;
                        config.reason = "manual-operation";
                    }
                    const previousJournal = config.journal;
                    const result = await action(target, { markSettling });
                    host.assertCurrent(target);
                    if (
                        invalidate &&
                        config.journal === previousJournal &&
                        config.journal?.phase === "completed"
                    )
                        config.journal.phase = "invalidated";
                    // 手动操作正常走完：把这层「人工操作期间暂停」的临时标记撤掉再落盘。
                    // 不撤的话盘上会留一个再没人清得掉的暂停，而以前是靠渲染函数
                    // 每帧顺手抹成 false——两个方向互相覆盖，磁盘和内存各说一套。
                    if (config.paused && config.reason === "manual-operation") {
                        config.paused = false;
                        config.reason = "";
                    }
                    if (host.capable()) await actions?.saveState(target);
                    return result;
                };
                return host.capable()
                    ? await host.lock(target, invoke)
                    : await invoke();
            } finally {
                manualBusy = false;
                manualSince = 0;
                manualLongRunning = false;
                settleSince = 0;
                // 动作中途抛错（锁冲突、磁盘不一致）时这里也要撤掉临时暂停，
                // 否则一次失败的撤销就能把自动化永久按停，只能靠刷新页面救。
                // 只撤「人工操作期间」这一种：用户主动暂停、恢复动作自己设的状态都不碰。
                try {
                    const settled = state();
                    if (settled?.paused && settled.reason === "manual-operation") {
                        settled.paused = false;
                        settled.reason = "";
                    }
                } catch {
                    /* 拿不到状态就交给下一次 execute() 的强制复位 */
                }
                // 这次手动操作正常收尾，说明"卡着的东西"已经不在了，
                // 之前被 busy 拦出来的提示时间戳要一起清掉，否则会在体检区挂 5 分钟
                busyNoticeAt = 0;
                notify();
                // 收尾回调在 finally 里，它抛错会顶掉本次操作的真实结果，
                // 必须自己吃掉：刷新界面失败不该改变"这次操作成功/失败"的结论
                try {
                    onManualSettled();
                } catch (error) {
                    console.error("【Memoir】手动操作收尾回调失败：", error);
                }
            }
        },
    };
}

let runtime = null;
export function setAutomationRuntime(service) {
    runtime = service;
}
export function getAutomationRuntime() {
    return runtime;
}
export function withManualOperation(action, options) {
    return runtime ? runtime.manual(action, options) : action();
}
