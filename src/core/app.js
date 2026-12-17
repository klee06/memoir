import { initializeI18n } from "../i18n.js";
import { getCurrentDraft } from "../services/approval-service.js";
import {
    decideCheckAction,
    isJournalSettled,
    isPendingForeign,
    shouldResetLock,
} from "../services/automation-guard.js";
import { createAutomationHost } from "../services/automation-host-adapter.js";
import {
    createAutomationActions,
    createAutomationService,
    setAutomationRuntime,
} from "../services/automation-service.js";
import {
    getInjectionReadiness,
    syncInjectionPrompt,
} from "../services/injection-service.js";
import { syncSegmentStaleState } from "../services/stale-detection-service.js";
import { generateDraftForRange } from "../services/summary-draft-service.js";
import {
    getSettings,
    loadSettings,
    updateSettings,
} from "../state/settings-store.js";
import { mountAutomationUi, refreshAutomationUi } from "../ui/automation-ui.js";
import { fillSuggestedDraftRange, unlockDraftPreview } from "../ui/draft-panel.js";
import { dropScanResult } from "../ui/filter-rules-ui.js";
import { refreshInjectionDepthControl } from "../ui/injection-depth-control.js";
import { registerLauncher } from "../ui/launcher.js";
import { buildAndMountPanel } from "../ui/panel.js";
import { mountReminders, scheduleReminderCheck } from "../ui/reminder-ui.js";
import {
    hasUnsavedSummaryEdits,
    refreshHealthOnly,
    refreshSegmentsPanel,
} from "../ui/segments-panel.js";
import {
    mountSettingsUi,
    refreshInjectionCompatibility,
} from "../ui/settings-ui.js";
import { dropOtherChatDrafts } from "../state/chat-segment-store.js";
import { refreshStatusPanel } from "../ui/status-panel.js";
import { ensureChatStore, getChatMessages, getSafeContext } from "./context.js";
import * as hostCore from "/script.js";
import { eventSource, event_types } from "/script.js";
import * as hostChats from "/scripts/chats.js";

let initialized = false;
let hiddenMessageObserver = null;
let observedChatRoot = null;
let hiddenStateRefreshQueued = false;
let chatVisibilityMonitor = null;
let lastChatVisibilitySignature = "";
let automation = null;

/**
 * 待确认草稿是不是「别的聊天」留下的。
 *
 * 草稿模式（自动生成、等人确认）下 config.pending 就是那份草稿的凭证，
 * 以前任何一次消息事件都会无条件把它抹掉，用户还没点确认，凭证先没了；
 * 现在只在它明确属于另一份聊天时才清。
 */
function currentChatKey() {
    try {
        return automation?.host?.identity?.()?.key || "";
    } catch {
        return "";
    }
}

function pendingIsForeign(pending) {
    return isPendingForeign(pending, currentChatKey());
}

export async function initializeApp() {
    if (initialized) {
        return;
    }

    await initializeI18n();
    loadSettings();
    buildAndMountPanel();
    await registerLauncher();
    await mountSettingsUi();

    const host = createAutomationHost({
        getContext: getSafeContext,
        isGenerating: hostCore.isGenerating,
        isSaving: () => hostCore.isChatSaving === true,
        hideRange: hostChats.hideChatMessageRange,
        // 「忙完了再判一次」走事件，不走定时器空转
        eventSource,
        idleEvents: [
            event_types.GENERATION_ENDED,
            event_types.GENERATION_STOPPED,
            event_types.MESSAGE_RECEIVED,
        ],
    });

    const actions = createAutomationActions({
        host,
        getStore: ensureChatStore,
        getSettings,
        generate: generateDraftForRange,
        syncInjection: syncInjectionPrompt,
        canInject: getInjectionReadiness,
        isEditing: hasUnsavedSummaryEdits,
    });

    automation = createAutomationService({
        host,
        getStore: ensureChatStore,
        getSettings,
        hasDraft: getCurrentDraft,
        isEditing: hasUnsavedSummaryEdits,
        onChange: () => {
            refreshAutomationUi();
            scheduleReminderCheck();
        },
        // 手动操作收尾后体检区要重画一次：锁没了，残留的「卡死」提示得跟着消失。
        // 只刷体检那一小块，不重建面板 —— 塞进 onChange 会导致高频重建、
        // 打断输入；用整块 refreshSegmentsPanel 又会被焦点/早退逻辑跳过。
        onManualSettled: () => {
            refreshHealthOnly();
        },
        processRange: actions.processRange,
        actions,
        ignoreSymbol: Symbol.for("ignore"),
    });

    setAutomationRuntime(automation);
    mountAutomationUi(automation);

    const disposeReminders = mountReminders(automation);
    globalThis.addEventListener("pagehide", disposeReminders, { once: true });

    // 🚨 必须等上面全部初始化完毕，才能注册事件
    registerEventHandlers();

    await syncInjectionPrompt();
    refreshStatusPanel();
    refreshSegmentsPanel();
    fillSuggestedDraftRange();

    // 🚨 进窗口强行解封（延迟 1 秒，等底层数据全部加载稳定后执行）
            setTimeout(() => {
                const config = automation.state();
                // 用户自己按的「暂停」不在这里解封：一刷新页面就偷偷恢复自动总结，
                // 等于那次暂停没发生过。只有「恢复」按钮能解。
                // 草稿待审同理：刷新页面不能把那份还没确认的草稿凭证清掉。
                // 带上当前聊天标识：凭证上写着别的聊天时不算这一份的待审。
                if (shouldResetLock(config, currentChatKey())) {
                    // 🐼 核心大招：检查是否有记忆
                    const store = ensureChatStore();
                    // 如果当前有记忆，或者它是刚刚迁移过来的，直接开跑！
                    if (store && store.cumulativeSummary) {
                        config.paused = false;
                        config.reason = "";
                        config.status = "idle";
                        if (pendingIsForeign(config.pending)) config.pending = null;
                        // 这里原来有一块「强行抹掉未完成的脏事务」的空 if：
                        // 抹除动作早就搬去别处了，只剩一句判断和一个空壳。
                        // 开机不是清账的权威位置（跨标签页的账要靠 recover() 对），
                        // 直接删掉，别再让读代码的人以为这里在做事。
                        refreshAutomationUi();
                        automation.schedule("init-force-" + Date.now());
                    } else {
                        // 如果没记忆，也不弹黄条，静默等待
                        config.status = "waiting";
                        config.reason = "awaiting-migration";
                        refreshAutomationUi();
                    }
                }
            }, 1000);
    initialized = true;
}
function registerEventHandlers() {
    eventSource.on(event_types.CHAT_CHANGED, () => {
        automation.chatChanged();
        refreshAutomationUi(true);

        // 🚨 小熊猫：每次切聊天，默认不勾选跳过0楼
        // 这里直接在底层 UI 和设置里做一个假动作，覆盖掉上一次的勾选
        const skipCheckbox = document.getElementById("cc-skip-zero-floor");
        if (skipCheckbox) {
            skipCheckbox.checked = false;
        }
        updateSettings({ skipZeroFloor: false });

        // 重载聊天会把在排的续跑作废：chatChanged() 里的 cancel() 会让 epoch++，
        // schedule() 的定时器到点发现 epoch 变了就直接返回，而 chatChanged 自己不重排。
        // 结果是「楼层够了却一直不动」，要等到用户发下一句话才恢复。
        // 等状态稳定后主动问一次——forceCheck 自带 20 秒等待窗口和清灰逻辑，
        // 比在这里再写一套判断稳。manual 模式它内部会跳过。
        setTimeout(() => forceCheck(), 1200);

        // 半自动不走 forceCheck 的 run()，而大存档（25MB 级）在 CHAT_CHANGED 时
        // 消息还没到齐，首帧读到 0 楼就再也没人重绘，面板会一直挂着「总计 0/0 楼」。
        // 这里补两次晚到的重绘；读到消息才画，仍为 0 就交给下一次。
        for (const delay of [2500, 6000]) {
            setTimeout(() => {
                if (getChatMessages().length === 0) {
                    return;
                }
                refreshAutomationUi();
            }, delay);
        }
    });

    // 🚨 终极唤醒：楼层有任何增删改就检查一次。
    // 以前是「试三次、1.5 秒封顶，失败就等下次事件」。手机端 AI 回复结束后，
    // 酒馆要存盘、重渲染、还要等别的扩展跑完，isGenerating 经常超过 1.5 秒，
    // 三次全部落空，于是到了该总结的楼层不动，非得等下一条消息才跑。
    // 现在换成有上限的等待窗口：窗口内只要酒馆空闲就来一脚。
    const CHECK_WINDOW_MS = 20000;
    // 忙的时候不再每 500ms 敲一次：按 0.5 → 1 → 2 → 4 → 8 秒退避，
    // 20 秒窗口里最多 5 次判定。忙完通常有事件（GENERATION_ENDED / 收到消息）
    // 会把窗口重开一次，所以退避不会拖慢正常链路。
    const CHECK_BACKOFF_MS = [500, 1000, 2000, 4000, 8000];
    let checkTimer = null;
    let checkDeadline = 0;
    // 总楼层上次记下来的值。只记变化，不逐次刷屏——
    // 「到底哪一刻楼层够了」是排查「该总结不动」时最缺的一条证据。
    let lastLoggedTotal = -1;
    // 窗口到期后转交一次的节流时刻：每 15 秒最多转交一次，避免形成检查风暴
    let lastDeferAt = 0;
    // 「读到半自动」是不是已经复读过一次。切聊天 / 加载中的一个瞬时读数
    // 不能当结论（见 automation-guard 的 decideCheckAction），所以一个窗口里
    // 第一次读到 manual 只记一笔，隔一拍再读一次。
    let manualConfirmed = false;

    // 只有这些事件真的改变了楼层结构，才允许打断正在跑的批次
    const STRUCTURAL_EVENTS = new Set([
        event_types.MESSAGE_DELETED,
        event_types.MESSAGE_SWIPED,
        event_types.MESSAGE_UPDATED,
    ]);

    const forceCheck = ({ structural = false, type = "" } = {}) => {
        const config = automation.state();
        try {
            const total = getChatMessages().length;
            if (total !== lastLoggedTotal) {
                // 首次只记基线，不刷一行；之后每次变化都留一条带时刻的痕迹
                if (lastLoggedTotal >= 0) {
                    console.log(`【Memoir】floors total=${total}`);
                }
                lastLoggedTotal = total;
            }
        } catch {
            // 读楼层失败不影响检查本身
        }
        // 清灰只在没有任务在跑的时候做。committing / hiding 阶段抹 journal，
        // 会让另一页收尾时对不上账，那一段交给卡死检测和恢复入口。
        // 「手动模式 / 用户点的暂停 / 草稿待审」三种状态由 shouldResetLock 统一挡掉：
        // 这三处逻辑原来在事件层、开机块、执行侧各写一份，漏一个就会把用户动作抹掉。
        if (shouldResetLock(config, currentChatKey()) && !automation.busy) {
            config.paused = false;
            config.reason = "";
            config.status = "idle";
            if (pendingIsForeign(config.pending)) config.pending = null;
            if (config.journal && !isJournalSettled(config.journal.phase)) {
                // 只抹「中途被打断、还没做完」的那几种（committing / hiding /
                // restoring / undoing）：它们的执行者已经没了，留着只会挡住新一批。
                // saved / originals-restored 不抹：那是「活儿干完了、收尾那次落盘
                // 没确认」的残留，undo() 还认得它并会先补写再撤。抹掉等于把
                // 撤销入口凭空变灰，用户会看到按钮亮着、发一句话就没了。
                config.journal = null;
            }
        }

        // 楼层结构真的变了才打断；只是多了一条消息，不该砍掉正在生成的总结
        if (structural) {
            // committing / hiding 阶段我们自己在写隐藏标记，MESSAGE_UPDATED 也可能
            // 由斜杠命令（/setmessage、/editmessage）带进来。这一段自砍一刀，就会把
            // 只差一次存盘的收尾变成「已取消」。删楼 / 刷楼是真的结构变化，仍一律取消。
            const softUpdate =
                type === event_types.MESSAGE_UPDATED &&
                automation.committing === true;
            if (!softUpdate) automation.cancel();
        }

        checkDeadline = Date.now() + CHECK_WINDOW_MS;
        if (checkTimer) {
            return; // 已经在窗口里，共用同一个定时器，不叠加
        }

        // 窗口内每判定一次失败就往后多等一会儿：0.5 → 1 → 2 → 4 → 8 秒
        let backoffStep = 0;
        const nextStep = () =>
            CHECK_BACKOFF_MS[Math.min(backoffStep++, CHECK_BACKOFF_MS.length - 1)];

        const tick = () => {
            checkTimer = null;
            if (Date.now() > checkDeadline) {
                // 窗口到期不等于「没事」：很可能一直在忙。把原因写下来，
                // 面板才会显示为什么没动，而不是一句光秃秃的「可以开始」。
                // 只在原来的出口是「忙」或空的时候覆盖，别抹掉更有信息量的码。
                const previous = automation.lastSkip?.code;
                if (
                    // 自己这一批正在跑的时候不记这条：窗口到期是「在等自己」，
                    // 生成本来就要跑一两分钟。写下来会让面板在「生成中」旁边
                    // 同时说「本轮没跑」，两边打架，还骗人。
                    !automation.busy &&
                    (!previous ||
                        ["host-busy", "running", "manual-busy"].includes(previous))
                ) {
                    automation.noteSkip?.("window-timeout");
                }
                console.log("【Memoir】check end result=timeout");
                // 到期不丢：忙完之后还该再看一眼，否则生成两分钟就永远没人来。
                // 每 15 秒最多转交一次，不循环轰炸。
                if (Date.now() - lastDeferAt > 15000) {
                    lastDeferAt = Date.now();
                    console.log("【Memoir】check defer 10s");
                    setTimeout(() => forceCheck(), 10000);
                }
                return;
            }
            if (automation.host.busy() || automation.busy) {
                checkTimer = setTimeout(tick, nextStep());
                return;
            }
            const latest = automation.state();
            const action = decideCheckAction(latest, { manualConfirmed });
            if (action === "recheck") {
                // 第一次读到 manual 不算数：切聊天 / 刚加载完的那一瞬间，
                // 元数据可能还没落位，state() 会短暂返回出厂默认（mode=manual）。
                // 只凭这一次就收工，日志会写成 manual-mode、真实模式可能是草稿或自动，
                // 该跑的那一拍也白丢。隔一拍复读，两次都 manual 才认。
                manualConfirmed = true;
                checkTimer = setTimeout(tick, nextStep());
                return;
            }
            manualConfirmed = false;
            if (action === "manual") {
                // 半自动下 schedule() 走到 attempt 也会被同一道 mode 闸门挡回来，
                // 排一次只是空转、还会把日志冒充成「已排上定时器」。
                // 这里直接把真实结论写出来：按半自动模式处理，本轮不自动跑。
                console.log("【Memoir】check end result=manual-mode");
                return;
            }
            automation.run();
            // 一进来就被闸门拦下的码是同步写好的：execute() 在第一个 await
            // 之前就把 paused / pending / journal 这些判定走完了，这里读到的
            // 就是这一次的真实结果。
            // 真跑起来的批次要几十秒才落地，这一行只报「已发出」；以前不管
            // 三七二十一都写 ran，被 pending 拦下也印成 ran，排查时极易当成
            // 「跑了但没干活」。落地结果由请求日志和总结通知负责。
            if (automation.lastSkip?.code === "host-busy") {
                checkTimer = setTimeout(tick, nextStep());
                return;
            }
            console.log(
                `【Memoir】check end result=${
                    automation.lastSkip?.code || "started"
                }`,
            );
        };

        // 只在真正开一个新窗口时记一行：每次事件都记会把缓冲刷满
        console.log(`【Memoir】check start structural=${structural}`);
        // 新窗口重新开始，上一次窗口里的「存疑读数」不能带进来
        manualConfirmed = false;
        checkTimer = setTimeout(tick, 100);
    };

    // 把酒馆里所有能改变楼层的动作全绑上
    for (const type of [
        event_types.MESSAGE_SENT,
        event_types.MESSAGE_RECEIVED,
        event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_DELETED,
        event_types.MESSAGE_SWIPED,
        event_types.GENERATION_STOPPED,
    ]) {
        eventSource.on(type, () =>
            forceCheck({ structural: STRUCTURAL_EVENTS.has(type), type }),
        );
    }

    eventSource.on(
        event_types.GENERATION_STARTED,
        (_type, _options, dryRun) => {
            if (!dryRun) forceCheck();
        },
    );

    // 保留原有的预设变更和显隐监听
    eventSource.on(
        event_types.OAI_PRESET_CHANGED_AFTER,
        handleOpenAiPresetChanged,
    );
    for (const type of [
        event_types.MAIN_API_CHANGED,
        event_types.CHATCOMPLETION_MODEL_CHANGED,
        event_types.PRESET_CHANGED,
        event_types.SETTINGS_UPDATED,
    ]) {
        if (type) eventSource.on(type, () => scheduleReminderCheck());
    }

    registerHiddenMessageObserver();
    registerChatVisibilityMonitor();
} // 👈 结束
function registerHiddenMessageObserver() {
    if (!globalThis.MutationObserver) {
        return;
    }

    const observeChat = () => {
        const chatRoot = document.getElementById("chat");
        if (!chatRoot || chatRoot === observedChatRoot) {
            return;
        }

        hiddenMessageObserver?.disconnect();
        observedChatRoot = chatRoot;
        hiddenMessageObserver = new globalThis.MutationObserver((records) => {
            const hiddenStateChanged = records.some(
                (record) =>
                    record.oldValue === "true" ||
                    record.target.getAttribute("is_system") === "true",
            );
            if (hiddenStateChanged) {
                scheduleHiddenStateRefresh();
            }
        });
        hiddenMessageObserver.observe(chatRoot, {
            attributes: true,
            attributeFilter: ["is_system"],
            attributeOldValue: true,
            subtree: true,
        });
    };

    observeChat();
    eventSource.on(event_types.CHAT_CHANGED, () => queueMicrotask(observeChat));
}

function scheduleHiddenStateRefresh() {
    if (hiddenStateRefreshQueued) {
        return;
    }

    hiddenStateRefreshQueued = true;
    queueMicrotask(async () => {
        hiddenStateRefreshQueued = false;
        await handleChatChanged();
    });
}

function getChatVisibilitySignature() {
    // 滚动哈希，不产生临时数组/字符串：长聊天（几千楼）每秒跑一次也没有 GC 抖动
    const messages = getChatMessages();
    let hash = 0;
    for (let i = 0; i < messages.length; i += 1) {
        const bit = messages[i]?.is_system === true ? 1 : 0;
        hash = (hash * 131 + bit + 1) % 2147483647;
    }
    return hash;
}

function registerChatVisibilityMonitor() {
    lastChatVisibilitySignature = getChatVisibilitySignature();
    // 主路径已由 MutationObserver 覆盖，这里只做兜底：
    // 2 秒一次，且页面在后台 / 没有打开聊天时直接跳过——
    // 手机切出去以后不该还每秒算一遍几千楼的滚动哈希。
    chatVisibilityMonitor ??= setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) {
            return;
        }
        if (getChatMessages().length === 0) {
            return;
        }
        const currentSignature = getChatVisibilitySignature();
        if (currentSignature === lastChatVisibilitySignature) {
            return;
        }

        lastChatVisibilitySignature = currentSignature;
        scheduleHiddenStateRefresh();
    }, 2000);
}

async function handleOpenAiPresetChanged() {
    refreshInjectionCompatibility();
    refreshInjectionDepthControl();
    await syncInjectionPrompt();
}

async function handleChatChanged() {
    lastChatVisibilitySignature = getChatVisibilitySignature();
    // 换聊天：上一个聊天的扫描结果、草稿副本、预览锁全部作废，
    // 否则会看到不相干的标签，或者新聊天里冒出旧聊天的草稿
    try {
        dropScanResult();
    } catch (_) {}
    try {
        dropOtherChatDrafts();
    } catch (_) {}
    unlockDraftPreview();
    try {
        await syncSegmentStaleState();
    } catch (_) {}
    try {
        await syncInjectionPrompt();
    } catch (_) {}
    refreshInjectionDepthControl();
    refreshStatusPanel();
    refreshSegmentsPanel();
    fillSuggestedDraftRange();
    refreshAutomationUi();
    scheduleReminderCheck();
    // 🚨 小熊猫确保任何变动都能触发检查
    automation.schedule();
}
