import { ensureChatStore, getCurrentChatKey } from "../core/context.js";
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
    saveCumulativeSummary,
} from "../state/chat-segment-store.js";
import { debounce, notify } from "../utils.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";
import { enhanceAllTextareas } from "./panel.js";
import { refreshStatusPanel } from "./status-panel.js";
import { describeTokenStats, formatTokenValue } from "./token-stats-ui.js";

let isFusing = false;
let fuseSelection = { start: "", end: "" };
let lastSearchText = "";
let lastSearchPos = -1;
let tokenRenderVersion = 0;
let renderedChatKey = "";
let renderedFusing = false;
const unsavedEditors = new Map();

export function hasUnsavedSummaryEdits() {
    const textarea = document.getElementById("cc-cumulative-summary");
    return Boolean(
        document.querySelector(".cc-fs-overlay") ||
        (renderedChatKey === getCurrentChatKey() &&
            textarea &&
            (textarea.value !== getCumulativeSummary() ||
                document.activeElement === textarea)),
    );
}

export function refreshSegmentsPanel() {
    const root = document.getElementById("cc-segment-list");
    if (!root) return;
    const activeTextarea = root.querySelector("#cc-cumulative-summary");
    const chatKey = getCurrentChatKey();
    if (
        activeTextarea &&
        activeTextarea.value !== activeTextarea.dataset.savedValue
    ) {
        unsavedEditors.set(renderedChatKey, activeTextarea.value);
        if (renderedChatKey === chatKey) return;
    }
    if (
        renderedChatKey === chatKey &&
        (document.querySelector(".cc-fs-overlay") ||
            (activeTextarea && document.activeElement === activeTextarea))
    )
        return;
    const activeSearch = root.querySelector("#cc-summary-search");
    if (
        renderedChatKey === chatKey &&
        activeSearch &&
        document.activeElement === activeSearch
    )
        return;

    const summary = getCumulativeSummary();
    if (
        activeTextarea &&
        renderedChatKey === chatKey &&
        activeTextarea.dataset.savedValue === summary &&
        renderedFusing === isFusing
    )
        return;
    renderedFusing = isFusing;
    renderedChatKey = chatKey;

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

      <div class="cc-hint" style="margin-bottom:12px">${esc(t("segments.desc"))}</div>
      <div class="cc-card" style="margin-bottom: 12px; padding: 12px;">
        <button id="cc-auto-migrate-btn" class="cc-btn cc-btn-accent" style="width: 100%;">✨ 一键拉取原聊天记忆</button>
      </div>

      <div class="cc-card">
        <div class="cc-card-head"><strong>${esc(t("segments.tokenStats"))}</strong></div>
        <div class="cc-token-grid">
          <div class="cc-token-item"><span>${esc(t("token.summaryText"))}</span><strong id="cc-summary-body-tokens">...</strong></div>
        </div>
        <div id="cc-summary-token-note" class="cc-token-note">${esc(t("segments.tokenLoading"))}</div>
      </div>

      <!-- 🚨 顶栏：搜索框 + 图标组 -->
      <div class="cc-search-bar" style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
        <div style="position: relative; flex: 1;">
            <input id="cc-summary-search" class="cc-input" type="text" placeholder="搜索..." style="width: 100%; padding-right: 24px;">
            <i id="cc-clear-search" class="fa-solid fa-circle-xmark" style="position: absolute; right: 8px; top: 50%; transform: translateY(-50%); cursor: pointer; opacity: 0; transition: opacity 0.2s; font-size: 14px;"></i>
        </div>
        <button id="cc-summary-search-prev" class="cc-btn cc-btn-sm" title="上一个"><i class="fa-solid fa-chevron-up"></i></button>
        <button id="cc-summary-search-next" class="cc-btn cc-btn-sm" title="下一个"><i class="fa-solid fa-chevron-down"></i></button>
        <span id="cc-summary-search-count" class="cc-search-count" style="font-size: 12px; opacity: 0.6;"></span>

        <!-- 🚨 撤销、重做、保存 -->
        <button class="cc-btn cc-btn-sm" id="cc-undo-btn" title="撤销"><i class="fa-solid fa-rotate-left"></i></button>
        <button class="cc-btn cc-btn-sm" id="cc-redo-btn" title="重做"><i class="fa-solid fa-rotate-right"></i></button>
        <button class="cc-btn cc-btn-sm" id="cc-save-icon-btn" title="保存修改"><i class="fa-regular fa-floppy-disk"></i></button>
      </div>

      <!-- 🚨 输入框 + 右上角锁头 -->
      <div class="cc-card cc-ta-wrap" style="position: relative;">
        <textarea id="cc-cumulative-summary" class="cc-textarea" style="min-height:320px; border:none; border-radius:14px; width:100%; box-sizing:border-box; padding-top: 30px;" readonly>${esc(summary || "")}</textarea>

        <!-- 锁头按钮 -->
        <div id="cc-lock-btn" style="position: absolute; top: 10px; right: 45px; cursor: pointer; z-index: 10; color: #888; font-size: 16px; transition: color 0.3s;">
            <i id="cc-lock-icon" class="fa-solid fa-lock"></i>
        </div>
      </div>

      <!-- 🚨 底部功能按钮（删掉了没用的修正楼层） -->
      <div class="cc-actions" style="display: flex; gap: 8px; margin-top: 8px;">
        <button class="cc-btn" id="cc-cumulative-reset" title="恢复默认"><i class="fa-solid fa-clock-rotate-left"></i></button>
        <button class="cc-btn cc-btn-accent" id="cc-cumulative-fuse" ${isFusing ? "disabled" : ""} style="flex: 1;">${esc(isFusing ? t("segments.fusing") : t("segments.fuse"))}</button>
        <button class="cc-btn" id="cc-cumulative-clear" title="清空全部"><i class="fa-regular fa-trash-can"></i></button>
      </div>`;

    const textarea = root.querySelector("#cc-cumulative-summary");
    textarea.dataset.savedValue = summary;
    if (unsavedEditors.has(chatKey))
        textarea.value = unsavedEditors.get(chatKey);

    bindActions(root);
    bindSearch(root);
    enhanceAllTextareas();

    // 🚨 终极一键继承 (必须放在 refreshSegmentsPanel 内部！)
    root.querySelector("#cc-auto-migrate-btn")?.addEventListener(
        "click",
        async () => {
            const runtime = getAutomationRuntime();
            if (!runtime) return notify("error", "插件未就绪");

            // 1. 暴力抹杀一切底层脏状态
            const config = runtime.state();
            if (config) {
                config.paused = false;
                config.reason = "";
                config.status = "idle";
                config.pending = null;
                config.journal = null;
            }

            const currentSummary = getCumulativeSummary();
            const ctx =
                window.parent?.SillyTavern?.getContext() ||
                window.SillyTavern?.getContext();
            const oldData = ctx?.chatMetadata?.extensions?.chat_compactor;

            let migratedText = currentSummary;

            // 2. 【核心洗白】防重标记 memoirDataVersion: 4
            if (
                migratedText &&
                migratedText.trim() &&
                config.memoirDataVersion !== 4
            ) {
                migratedText = migratedText.replace(
                    /\(楼\s*(\d+)\s*-\s*(\d+)\)/g,
                    (match, start, end) => {
                        const startNum = Number(start);
                        const endNum = Number(end);
                        // 是 0 就跳过，绝对不重复减
                        if (startNum === 0) return match;
                        // 全部减 1，统一对齐
                        return `(楼 ${Math.max(0, startNum - 1)}-${Math.max(0, endNum - 1)})`;
                    },
                );
                config.memoirDataVersion = 4;
            }

            // 3. 如果当前是空分支，去旧档拉取并统一减 1
            if (
                (!currentSummary || !currentSummary.trim()) &&
                oldData &&
                oldData.cumulativeSummary
            ) {
                migratedText = oldData.cumulativeSummary;
                const newTarget = runtime.host.identity();

                // 旧档区间数组减 1 并洗白
                oldData.approvedRanges?.forEach((r) => {
                    r.startMes = Math.max(0, r.startMes - 1);
                    r.endMes = Math.max(0, r.endMes - 1);
                    r.startFloor = r.startMes;
                    r.endFloor = r.endMes;
                    r.chatKey = newTarget.key;
                    if (r.title) {
                        r.title = r.title.replace(
                            /\(楼\s*(\d+)\s*-\s*(\d+)\)/g,
                            `(楼 ${r.startMes}-${r.endMes})`,
                        );
                    }
                    r.sourceHash = "";
                });

                // 旧档文本统一减 1
                migratedText = migratedText.replace(
                    /\(楼\s*(\d+)\s*-\s*(\d+)\)/g,
                    (match, start, end) => {
                        const startNum = Number(start);
                        const endNum = Number(end);
                        if (startNum === 0) return match;
                        return `(楼 ${Math.max(0, startNum - 1)}-${Math.max(0, endNum - 1)})`;
                    },
                );

                const store = ensureChatStore();
                if (store) {
                    store.cumulativeSummary = migratedText;
                    if (oldData.approvedRanges)
                        store.approvedRanges = oldData.approvedRanges;
                }
                config.memoirDataVersion = 4;
            }

            if (!migratedText || !migratedText.trim()) {
                return notify("warning", "没有找到任何旧记忆数据。");
            }

            try {
                // 4. 存盘
                saveCumulativeSummary(migratedText);
                // 🐼 终极补丁：强行把当前洗白后的文本和区间设置为“基准快照”，这样撤销按钮才有东西可回退！
                const store = ensureChatStore();
                if (store) {
                    store.approvedBaselineSummary = migratedText;
                    store.approvedBaselineRanges = structuredClone(
                        store.approvedRanges || [],
                    );
                }

                const mainTextarea = document.getElementById(
                    "cc-cumulative-summary",
                );
                if (mainTextarea) {
                    mainTextarea.value = migratedText;
                    mainTextarea.dataset.savedValue = migratedText;
                }
                refreshSegmentsPanel();

                notify("success", "🎉 记忆清洗完毕！所有段落楼层已完美对齐！");
            } catch (e) {
                console.error(e);
                notify("error", "强行保存失败: " + e.message);
            }
        },
    );
}
function bindActions(root) {
    const ta = root.querySelector("#cc-cumulative-summary");
    bindTokenStats(root, ta);

    // 🚨 锁头交互逻辑
    const lockBtn = root.querySelector("#cc-lock-btn");
    const lockIcon = root.querySelector("#cc-lock-icon");
    let isLocked = true;

    lockBtn?.addEventListener("click", () => {
        if (isLocked) {
            isLocked = false;
            ta.removeAttribute("readonly");
            lockIcon.className = "fa-solid fa-lock-open cc-unlock-anim";
            setTimeout(() => {
                lockIcon.classList.remove("cc-unlock-anim");
                lockIcon.style.color = "";
            }, 300);
            ta.focus();
        } else {
            isLocked = true;
            ta.setAttribute("readonly", "readonly");
            lockIcon.className = "fa-solid fa-lock";
            lockIcon.style.color = "";
        }
    });

    ta.addEventListener("click", (e) => {
        if (isLocked) {
            e.preventDefault();
            lockIcon.classList.add("cc-lock-active");
            setTimeout(() => lockIcon.classList.remove("cc-lock-active"), 300);
        }
    });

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

    // 🚨 历史栈（限制 3 步）
    let historyStack = [ta.value];
    let historyIndex = 0;
    const pushHistory = (val) => {
        if (val === historyStack[historyIndex]) return;
        historyStack = historyStack.slice(0, historyIndex + 1);
        historyStack.push(val);
        if (historyStack.length > 4) {
            historyStack.shift();
        } else {
            historyIndex++;
        }
    };

    root.querySelector("#cc-undo-btn")?.addEventListener("click", () => {
        if (historyIndex > 0) {
            historyIndex--;
            ta.value = historyStack[historyIndex];
            isLocked = false;
            ta.removeAttribute("readonly");
            lockIcon.className = "fa-solid fa-lock-open";
        }
    });

    root.querySelector("#cc-redo-btn")?.addEventListener("click", () => {
        if (historyIndex < historyStack.length - 1) {
            historyIndex++;
            ta.value = historyStack[historyIndex];
            isLocked = false;
            ta.removeAttribute("readonly");
            lockIcon.className = "fa-solid fa-lock-open";
        }
    });

    ta.addEventListener("input", () => {
        pushHistory(ta.value);
    });

    // 🚨 3. 真正的保存按钮（只保留这一个！）
    root.querySelector("#cc-save-icon-btn")?.addEventListener(
        "click",
        async () => {
            if (!(ta instanceof HTMLTextAreaElement)) return;
            try {
                await withManualOperation(
                    async () => {
                        saveCumulativeSummary(ta.value);
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        ta.dataset.savedValue = ta.value;
                        unsavedEditors.delete(getCurrentChatKey());
                        void renderTokenStats(root, ta.value);

                        // 🚨 保存后自动上锁
                        isLocked = true;
                        ta.setAttribute("readonly", "readonly");
                        lockIcon.className = "fa-solid fa-lock";
                        lockIcon.style.color = "";

                        notify("success", t("toast.cumulativeSaved"));
                    },
                    { invalidate: true },
                );
            } catch (e) {
                notify("error", translateOperationError(e));
            }
        },
    );

    // 下面保留原版的恢复默认、清空、融合按钮

    // 下面保留原版的恢复默认、清空、融合按钮
    root.querySelector("#cc-cumulative-reset")?.addEventListener(
        "click",
        async () => {
            try {
                await withManualOperation(
                    async () => {
                        const bl = getApprovedBaselineSummary();
                        if (ta instanceof HTMLTextAreaElement) ta.value = bl;
                        saveCumulativeSummary(bl);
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
            if (!globalThis.confirm?.(t("toast.confirmClearAll"))) return;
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
                        clearAllApprovedSummaries();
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
            try {
                await withManualOperation(
                    async () => {
                        const si = Number(
                            root.querySelector("#cc-fuse-start")?.value || 0,
                        );
                        const ei = Number(
                            root.querySelector("#cc-fuse-end")?.value || 0,
                        );
                        fuseSelection = {
                            start: si > 0 ? String(si) : "",
                            end: ei > 0 ? String(ei) : "",
                        };
                        isFusing = true;
                        refreshSegmentsPanel();
                        notify("info", t("toast.fusionStarted"));
                        const result = await runFusionCompression({
                            startIndex: si > 0 ? si : null,
                            endIndex: ei > 0 ? ei : null,
                        });
                        await syncInjectionPrompt();
                        refreshInjectionDepthControl();
                        refreshStatusPanel();
                        if (result.localFallbackUsed)
                            notify("warning", t("toast.fusionFallbackUsed"));
                        else if (result.emptyRetryUsed)
                            notify("success", t("toast.fusionDoneAfterRetry"));
                        else notify("success", t("toast.fusionDone"));
                    },
                    { invalidate: true },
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
