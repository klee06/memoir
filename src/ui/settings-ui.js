import { SETTINGS_MOUNT_SELECTOR } from "../constants.js";
import { t } from "../i18n.js";
import { normalizeNonNegativeInteger, notify, mergeProxySources } from "../utils.js";
import { getSafeContext } from "../core/context.js";
import {
    applyApiProfile,
    deleteCurrentApiProfile,
    getSettings,
    listApiProfiles,
    saveActiveApiProfile,
    saveCurrentApiProfile,
    updateIndependentApiConfig,
    updateSettings,
} from "../state/settings-store.js";
import {
    deleteCustomPromptProfile,
    getPromptProfileById,
    getPromptProfileOptions,
    getAllStylePatchOptions,
    getStylePatchText,
    getFanficPatchText,
    getContentCompatibilityPatchText,
    normalizeContentCompatibilityPatchText,
    upsertCustomStylePatch,
    deleteCustomStylePatch,
    STYLE_PATCH_TEXT,
    FANFIC_PATCH_TEXT,
    CONTENT_COMPATIBILITY_PATCH_TEXT,
    upsertCustomPromptProfile,
} from "../prompts/prompt-registry.js";
import { DEFAULT_SETTINGS } from "../state/defaults.js";
import { refreshStatusPanel } from "./status-panel.js";
import { refreshSegmentsPanel } from "./segments-panel.js";
import { bindDraftPanel, fillSuggestedDraftRange } from "./draft-panel.js";
import { isCharacterLayerAvailable, syncInjectionPrompt } from "../services/injection-service.js";
import { refreshInjectionDepthControl } from "./injection-depth-control.js";
import { confirmAction } from "./confirm-dialog.js";
import { openPanel, setTriggerVisible } from "./panel.js";
import { refreshFilterRules } from "./filter-rules-ui.js";

let mounted = false;
const promptEditorState = {
    loadedProfileId: "",
    loadedBuiltIn: false,
    baselineSystemPrompt: "",
    baselineUserTemplate: "",
    dirty: false,
};

/**
 * Load sidebar HTML, populate form fields and bind events.
 */
export async function mountSettingsUi() {
    if (mounted) {
        fillForm();
        return;
    }

    await loadSidebarHtml();
    bindSidebarEvents();
    populatePromptOptions();
    populateApiProfileOptions();
    fillForm();
    bindSettingsEvents();
    bindDraftPanel();

    mounted = true;
}

function populatePromptOptions() {
    const promptSelect = document.getElementById("cc-prompt-profile");
    const styleSelect = document.getElementById("cc-style-patch");

    if (promptSelect) {
        const options = getPromptProfileOptions();
        const builtIn = options.filter((item) => item.builtIn);
        const custom = options.filter((item) => !item.builtIn);

        const groups = [];
        groups.push(
            `<optgroup label="${t("settings.builtInPresets")}">${builtIn
                .map((item) => `<option value="${item.id}">${item.label}</option>`)
                .join("")}</optgroup>`,
        );

        if (custom.length) {
            groups.push(
                `<optgroup label="${t("settings.customPresets")}">${custom
                    .map((item) => `<option value="${item.id}">${item.label}</option>`)
                    .join("")}</optgroup>`,
            );
        }

        promptSelect.innerHTML = groups.join("");
    }

    if (styleSelect) {
        const allPatches = getAllStylePatchOptions();
        const builtIn = allPatches.filter((p) => p.builtIn);
        const custom = allPatches.filter((p) => !p.builtIn);
        const groups = [`<optgroup label="内置">${builtIn.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}</optgroup>`];
        if (custom.length) {
            groups.push(`<optgroup label="自定义">${custom.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}</optgroup>`);
        }
        styleSelect.innerHTML = groups.join("");
    }
}

function populateApiProfileOptions() {
    const select = document.getElementById("cc-api-profile-select");
    if (!select) {
        return;
    }

    select.innerHTML = "";
    select.insertAdjacentHTML("beforeend", `<option value="">${t("settings.apiProfileManual")}</option>`);
    listApiProfiles().forEach((profile) => {
        select.insertAdjacentHTML(
            "beforeend",
            `<option value="${profile.id}">${profile.name}</option>`,
        );
    });
}

function currentTransport() {
    return getValue("cc-provider-transport") === "direct" ? "direct" : "relay";
}

/** 通道/请求方式的显隐与提示：酒馆主 API 不需要填地址密钥 */
function refreshProviderUi() {
    const mode = getValue("cc-provider-mode") || "shared-api";
    const shared = mode === "shared-api";
    const fields = document.getElementById("cc-api-independent-fields");
    if (fields) {
        fields.hidden = shared;
    }
    // 走酒馆主 API 时，选「API 配置」没有任何意义，而且旧逻辑会顺手切通道，
    // 所以这里整块收起，改成一行只读的当前连接信息。
    const profileField = document.getElementById("cc-api-profile-field");
    if (profileField) {
        profileField.hidden = shared;
    }
    const readout = document.getElementById("cc-st-api-readout");
    if (readout) {
        readout.hidden = !shared;
        if (shared) {
            void renderStApiReadout();
        }
    }
    const modeHint = document.getElementById("cc-provider-mode-hint");
    if (modeHint) {
        modeHint.textContent = shared
            ? t("settings.apiSharedHint")
            : t("settings.apiIndependentHint");
    }
    const transportHint = document.getElementById("cc-provider-transport-hint");
    if (transportHint) {
        transportHint.textContent =
            getValue("cc-provider-transport") === "direct"
                ? t("settings.apiTransportDirectHint")
                : t("settings.apiTransportRelayHint");
    }
    // 全自动依赖独立 API，选共享时明确告诉用户而不是让他自己猜
    const saveProfileBtn = document.getElementById("cc-api-profile-save");
    if (saveProfileBtn) {
        saveProfileBtn.textContent = getSettings().currentApiProfileId
            ? t("settings.apiProfileSaveUpdate")
            : t("settings.apiProfileSave");
    }
}

const ST_SOURCE_LABELS = {
    openai: "OpenAI",
    claude: "Claude",
    google: "Google AI Studio",
    makersuite: "Google AI Studio",
    vertexai: "Vertex AI",
    openrouter: "OpenRouter",
    mistralai: "Mistral",
    cohere: "Cohere",
    perplexity: "Perplexity",
    groq: "Groq",
    deepseek: "DeepSeek",
    xai: "xAI",
    custom: "自定义（OpenAI 兼容）",
    ai21: "AI21",
    nlpcloud: "NLP Cloud",
    fireworks: "Fireworks",
    together: "Together",
    infermatic: "Infermatic",
    dreamgen: "DreamGen",
    electronhub: "Electron Hub",
    pollinations: "Pollinations",
    moonshot: "Moonshot",
    minimax: "MiniMax",
    siliconflow: "SiliconFlow",
    zai: "Z.AI",
};

let stReadoutToken = 0;

/** 读酒馆当前的连接来源和模型，读不到就降级成一句「跟随酒馆当前设置」 */
async function renderStApiReadout() {
    const box = document.getElementById("cc-st-api-readout");
    if (!box) {
        return;
    }
    const token = (stReadoutToken += 1);
    let source = "";
    let model = "";
    try {
        const mod = await import("/scripts/openai.js");
        source = String(mod?.chat_completion_source || "");
        try {
            model =
                typeof mod?.getChatCompletionModel === "function"
                    ? String(mod.getChatCompletionModel() || "")
                    : "";
        } catch {
            model = "";
        }
        if (!model) {
            model = String(
                (source === "custom" ? mod?.custom_model : mod?.openai_model) ||
                    "",
            );
        }
    } catch {
        source = "";
    }
    if (token !== stReadoutToken) {
        return;
    }

    box.textContent = "";
    const title = document.createElement("b");
    title.textContent = t("settings.stApiReadoutTitle");
    box.appendChild(title);

    const sourceLabel = source
        ? ST_SOURCE_LABELS[source] || source
        : t("settings.stApiReadoutUnknown");
    const sourceEl = document.createElement("span");
    sourceEl.textContent = sourceLabel;
    box.append(separator(), sourceEl);

    if (model) {
        const modelEl = document.createElement("code");
        modelEl.textContent = model;
        box.append(separator(), modelEl);
    }
}

function separator() {
    const dot = document.createElement("span");
    dot.textContent = "·";
    return dot;
}

/**
 * 取两份预设来源：酒馆反向代理（settings.json 的 proxies）和 API 钥匙库
 * （extension_settings.apiVault.profiles）。后者读不到就当没装，绝不影响前者。
 */
async function loadProxySources() {
    let proxies = [];
    try {
        const mod = await import("/scripts/openai.js");
        proxies = Array.isArray(mod?.proxies) ? mod.proxies : [];
    } catch {
        proxies = [];
    }
    let vaultProfiles = [];
    try {
        const vault = getSafeContext()?.extensionSettings?.apiVault;
        if (Array.isArray(vault?.profiles)) {
            vaultProfiles = vault.profiles;
        }
    } catch {
        vaultProfiles = [];
    }
    return { proxies, vaultProfiles };
}

/**
 * 把酒馆「反向代理预设」和「API 钥匙库」并成一个下拉，选中就回填地址/密钥/名称。
 * 两个来源都读不到就整块禁用并说明缺什么，绝不隐藏成"功能不存在"。
 */
async function populateStProxyOptions() {
    const select = document.getElementById("cc-st-proxy-select");
    const hint = document.getElementById("cc-st-proxy-hint");
    if (!select) {
        return;
    }
    const { proxies, vaultProfiles } = await loadProxySources();
    const merged = mergeProxySources({
        proxies,
        vaultProfiles,
        vaultSuffix: t("settings.apiStProxyVaultSuffix"),
    });

    select.hidden = false;
    if (hint) {
        hint.hidden = false;
    }

    if (!merged.total) {
        // 没装插件时不隐藏这一块，改成明确告诉用户缺什么
        select.disabled = true;
        select.innerHTML = `<option value="">${t("settings.apiStProxyMissing")}</option>`;
        if (hint) {
            hint.textContent = t("settings.apiStProxyMissingHint");
        }
        return;
    }

    select.disabled = false;
    select.innerHTML = `<option value="">${t("settings.apiStProxyNone")}</option>`;
    for (const item of merged.items) {
        select.insertAdjacentHTML(
            "beforeend",
            `<option value="${item.value}">${escapeHtml(item.label)}</option>`,
        );
    }
    if (hint) {
        const parts = [
            t("settings.apiStProxyMergedHint", {
                total: merged.total,
                proxies: merged.stats.proxy,
                vault: merged.stats.vault,
            }),
        ];
        if (merged.stats.skipped) {
            parts.push(
                t("settings.apiStProxySkipped", { count: merged.stats.skipped }),
            );
        }
        hint.textContent = parts.join(" ");
    }
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function fillForm() {
    const settings = getSettings();
    const promptProfile = getPromptProfileById(settings.promptProfileId, settings);
    setChecked("cc-skip-zero-floor", settings.skipZeroFloor);
    setValue("cc-provider-mode", settings.summaryGenerationMode);
    setValue("cc-api-profile-select", settings.currentApiProfileId);
    setValue("cc-provider-model", settings.independentApiConfig.model);
    setValue("cc-provider-url", settings.independentApiConfig.apiUrl);
    setValue("cc-provider-key", settings.independentApiConfig.apiKey);
    setValue(
        "cc-provider-transport",
        settings.independentApiConfig.transport === "direct" ? "direct" : "relay",
    );
    refreshProviderUi();
    void populateStProxyOptions();
    setValue("cc-prompt-profile", settings.promptProfileId);
    setValue("cc-prompt-system", promptProfile.systemPrompt);
    setValue("cc-prompt-user-template", promptProfile.userTemplate);
    setValue("cc-fusion-system", settings.fusionSystemPrompt || "");
    setValue("cc-fusion-user-template", settings.fusionUserTemplate || "");
    setValue("cc-style-patch", settings.stylePatchId);
    setValue("cc-style-patch-text", getStylePatchText(settings.stylePatchId, settings));
    setChecked("cc-fanfic-patch", settings.fanficPatchEnabled);
    setValue("cc-fanfic-patch-text", getFanficPatchText(settings));
    setChecked("cc-content-compatibility-patch", settings.contentCompatibilityPatchEnabled);
    setValue("cc-content-compatibility-patch-text", getContentCompatibilityPatchText(settings));
    setChecked("cc-auto-inject", settings.autoInjectApproved);
    setValue("cc-inject-position", settings.injectionPosition ?? 0);
    setValue("cc-inject-depth-mode", settings.injectionDepthMode ?? "manual");
    setValue("cc-inject-depth", settings.injectionDepth ?? 1);
    setValue("cc-inject-role", settings.injectionRole ?? 0);
    setValue("cc-inject-wrap-tag", settings.injectionWrapTag || "");
    refreshInjectionCompatibility();
    refreshInjectionDepthControl();
    setValue("cc-summary-response-length", settings.summaryResponseLength ?? 0);
    setValue("cc-fusion-response-length", settings.fusionResponseLength ?? 0);
    setChecked("cc-review-reminder", settings.reviewReminderEnabled);
    setValue("cc-fusion-reminder-threshold", settings.fusionReminderThreshold);
    updatePositionHint();
    setValue("cc-default-range-size", settings.defaultRangeSize);
    setValue(
        "cc-summary-filter-fragments",
        Array.isArray(settings.summaryFilterFragments)
            ? settings.summaryFilterFragments.join("\n")
            : "",
    );
    refreshFilterRules();
    setPromptEditorBaseline(promptProfile);
    refreshPromptEditorUi();
}

function bindSettingsEvents() {
        document
            .getElementById("cc-skip-zero-floor")
            ?.addEventListener("change", () => {
                updateSettings({
                    skipZeroFloor: isChecked("cc-skip-zero-floor"),
                });
                notify("success", "设置已保存");
            });
    for (const id of ["cc-review-reminder", "cc-fusion-reminder-threshold"]) {
        document.getElementById(id)?.addEventListener("change", () => {
            const input = document.getElementById("cc-fusion-reminder-threshold");
            if (!input.reportValidity() || !Number.isSafeInteger(Number(input.value))) return;
            updateSettings({ reviewReminderEnabled: isChecked("cc-review-reminder"),
                fusionReminderThreshold: Number(input.value) });
        });
    }
    const syncLiveGenerationSettings = ({ refreshRange = false } = {}) => {
        const settings = getSettings();
        updateIndependentApiConfig({
            model: getValue("cc-provider-model").trim(),
            apiUrl: getValue("cc-provider-url").trim(),
            apiKey: getValue("cc-provider-key").trim(),
            transport: currentTransport(),
        });
        updateSettings({
            summaryGenerationMode: getValue("cc-provider-mode") || settings.summaryGenerationMode,
            summaryResponseLength: normalizeNonNegativeInteger(
                getValue("cc-summary-response-length"),
                settings.summaryResponseLength || 0,
            ),
            fusionResponseLength: normalizeNonNegativeInteger(
                getValue("cc-fusion-response-length"),
                settings.fusionResponseLength || 0,
            ),
            defaultRangeSize: Math.max(
                1,
                normalizeNonNegativeInteger(getValue("cc-default-range-size"), settings.defaultRangeSize || 20),
            ),
            summaryFilterFragments: getValue("cc-summary-filter-fragments")
                .split("\n")
                .map((item) => item.trim())
                .filter(Boolean),
            contentCompatibilityPatchEnabled: isChecked("cc-content-compatibility-patch"),
        });
        refreshStatusPanel();
        if (refreshRange) {
            fillSuggestedDraftRange();
        }
    };

    for (const id of [
        "cc-provider-mode",
        "cc-provider-url",
        "cc-provider-key",
        "cc-provider-model",
        "cc-summary-response-length",
        "cc-fusion-response-length",
        "cc-content-compatibility-patch",
    ]) {
        document.getElementById(id)?.addEventListener("change", () => {
            syncLiveGenerationSettings();
        });
    }

    document.getElementById("cc-model-list")?.addEventListener("change", () => {
        setValue("cc-provider-model", getValue("cc-model-list"));
        syncLiveGenerationSettings();
    });

    document.getElementById("cc-default-range-size")?.addEventListener("change", () => {
        syncLiveGenerationSettings({ refreshRange: true });
    });

    document.getElementById("cc-summary-filter-fragments")?.addEventListener("change", () => {
        syncLiveGenerationSettings();
    });

    // Injection controls — auto-save on change
    for (const id of ["cc-auto-inject", "cc-inject-position", "cc-inject-depth-mode", "cc-inject-depth", "cc-inject-role", "cc-inject-wrap-tag"]) {
        const evType = id === "cc-inject-wrap-tag" ? "change" : "change";
        document.getElementById(id)?.addEventListener(evType, async () => {
            const injectionDepthMode = getValue("cc-inject-depth-mode") === "auto" ? "auto" : "manual";
            const injectionPatch = {
                autoInjectApproved: isChecked("cc-auto-inject"),
                injectionPosition: Number(getValue("cc-inject-position")) || 0,
                injectionDepthMode,
                injectionRole: Number(getValue("cc-inject-role")) || 0,
                injectionWrapTag: getValue("cc-inject-wrap-tag").trim(),
            };
            if (injectionDepthMode === "manual") {
                injectionPatch.injectionDepth = normalizeNonNegativeInteger(getValue("cc-inject-depth"), 1);
            }
            updateSettings(injectionPatch);
            updatePositionHint();
            refreshInjectionDepthControl();
            await syncInjectionPrompt();
            refreshStatusPanel();
            refreshSegmentsPanel();
        });
    }
    // Also update hint on position change
    document.getElementById("cc-inject-position")?.addEventListener("change", updatePositionHint);

    // Style patch — show text on change
    document.getElementById("cc-style-patch")?.addEventListener("change", () => {
        const settings = getSettings();
        settings.stylePatchId = getValue("cc-style-patch");
        updateSettings({ stylePatchId: settings.stylePatchId });
        setValue("cc-style-patch-text", getStylePatchText(settings.stylePatchId, settings));
    });

    // Style patch — save (overwrite current custom patch)
    document.getElementById("cc-style-patch-save")?.addEventListener("click", () => {
        const settings = getSettings();
        const currentId = settings.stylePatchId;
        const isBuiltIn = !!STYLE_PATCH_TEXT.hasOwnProperty(currentId);
        if (isBuiltIn) {
            notify("warning", "内置补丁不能直接覆盖，请使用「另存为」。");
            return;
        }
        try {
            const existing = (settings.customStylePatches || []).find((p) => p.id === currentId);
            upsertCustomStylePatch({ id: currentId, label: existing?.label || currentId, text: getValue("cc-style-patch-text") }, settings);
            updateSettings({});
            notify("success", "风格补丁已保存。");
        } catch (e) { notify("error", e.message); }
    });

    // Style patch — save as new
    document.getElementById("cc-style-patch-save-as")?.addEventListener("click", () => {
        const name = globalThis.prompt?.("请输入新的风格补丁名称");
        if (!name) return;
        try {
            const settings = getSettings();
            const newId = upsertCustomStylePatch({ label: name, text: getValue("cc-style-patch-text") }, settings);
            updateSettings({ stylePatchId: newId });
            populatePromptOptions();
            setValue("cc-style-patch", newId);
            notify("success", `已保存风格补丁：${name}`);
        } catch (e) { notify("error", e.message); }
    });

    // Style patch — delete
    document.getElementById("cc-style-patch-delete")?.addEventListener("click", () => {
        const settings = getSettings();
        const isBuiltIn = !!STYLE_PATCH_TEXT.hasOwnProperty(settings.stylePatchId);
        if (isBuiltIn) { notify("warning", "内置补丁不能删除。"); return; }
        const deleted = deleteCustomStylePatch(settings.stylePatchId, settings);
        updateSettings({});
        populatePromptOptions();
        fillForm();
        if (deleted) notify("info", `已删除风格补丁：${deleted.label}`);
    });

    // Style patch — reset to built-in default
    document.getElementById("cc-style-patch-reset")?.addEventListener("click", () => {
        const settings = getSettings();
        const builtInText = STYLE_PATCH_TEXT[settings.stylePatchId] || "";
        setValue("cc-style-patch-text", builtInText);
        notify("info", "已恢复为内置默认正文。如需保留请点保存。");
    });

    // Fanfic patch — save
    document.getElementById("cc-fanfic-patch-save")?.addEventListener("click", () => {
        updateSettings({ fanficPatchText: getValue("cc-fanfic-patch-text").trim() });
        notify("success", "同人补丁已保存。");
    });

    // Fanfic patch — reset
    document.getElementById("cc-fanfic-patch-reset")?.addEventListener("click", () => {
        updateSettings({ fanficPatchText: "" });
        setValue("cc-fanfic-patch-text", FANFIC_PATCH_TEXT);
        notify("info", "已恢复为内置默认正文。");
    });

    document.getElementById("cc-content-compatibility-patch-save")?.addEventListener("click", () => {
        updateSettings({
            contentCompatibilityPatchEnabled: isChecked("cc-content-compatibility-patch"),
            contentCompatibilityPatchText: normalizeContentCompatibilityPatchText(
                getValue("cc-content-compatibility-patch-text"),
            ),
        });
        notify("success", t("toast.contentCompatibilitySaved"));
        refreshStatusPanel();
    });

    document.getElementById("cc-content-compatibility-patch-reset")?.addEventListener("click", () => {
        updateSettings({
            contentCompatibilityPatchEnabled: true,
            contentCompatibilityPatchText: "",
        });
        setChecked("cc-content-compatibility-patch", true);
        setValue("cc-content-compatibility-patch-text", CONTENT_COMPATIBILITY_PATCH_TEXT);
        notify("info", t("toast.contentCompatibilityReset"));
        refreshStatusPanel();
    });

    // Fusion prompt — save edits
    document.getElementById("cc-fusion-save")?.addEventListener("click", () => {
        updateSettings({
            fusionSystemPrompt: getValue("cc-fusion-system"),
            fusionUserTemplate: getValue("cc-fusion-user-template"),
        });
        notify("success", t("toast.fusionPromptSaved"));
    });

    // Fusion prompt — reset to built-in default
    document.getElementById("cc-fusion-reset")?.addEventListener("click", () => {
        updateSettings({
            fusionSystemPrompt: DEFAULT_SETTINGS.fusionSystemPrompt,
            fusionUserTemplate: DEFAULT_SETTINGS.fusionUserTemplate,
        });
        setValue("cc-fusion-system", DEFAULT_SETTINGS.fusionSystemPrompt);
        setValue("cc-fusion-user-template", DEFAULT_SETTINGS.fusionUserTemplate);
        notify("info", t("toast.fusionPromptReset"));
    });

    document.getElementById("cc-prompt-profile")?.addEventListener("change", async () => {
        const settings = getSettings();
        const nextProfileId = getValue("cc-prompt-profile");
        if (promptEditorState.dirty) {
            const shouldDiscard = await confirmAction({
                message: t("promptNote.discardConfirm"),
                danger: true,
            });
            if (!shouldDiscard) {
                setValue("cc-prompt-profile", promptEditorState.loadedProfileId);
                return;
            }
        }

        const nextProfile = getPromptProfileById(nextProfileId, settings);
        const patch = {};
        patch.promptProfileId = nextProfileId;
        // Restore saved patch state from the profile
        if (!nextProfile.builtIn && nextProfile.stylePatchId !== undefined) {
            patch.stylePatchId = nextProfile.stylePatchId;
        }
        if (!nextProfile.builtIn && nextProfile.fanficPatchEnabled !== undefined) {
            patch.fanficPatchEnabled = nextProfile.fanficPatchEnabled;
        }
        if (!nextProfile.builtIn && nextProfile.contentCompatibilityPatchEnabled !== undefined) {
            patch.contentCompatibilityPatchEnabled = nextProfile.contentCompatibilityPatchEnabled;
        }
        updateSettings(patch);
        populatePromptOptions();
        fillForm();
        refreshStatusPanel();
    });

    document.getElementById("cc-prompt-system")?.addEventListener("input", handlePromptEditorInput);
    document.getElementById("cc-prompt-user-template")?.addEventListener("input", handlePromptEditorInput);

    document.getElementById("cc-api-profile-select")?.addEventListener("change", () => {
        applyApiProfile(getValue("cc-api-profile-select"));
        fillForm();
        refreshStatusPanel();
    });

    // 只刷显隐；持久化交给上面 syncLiveGenerationSettings 的通用循环
    document.getElementById("cc-provider-mode")?.addEventListener("change", () => {
        refreshProviderUi();
    });

    document.getElementById("cc-provider-transport")?.addEventListener("change", () => {
        updateIndependentApiConfig({ transport: currentTransport() });
        refreshProviderUi();
    });

    document
        .getElementById("cc-st-proxy-select")
        ?.addEventListener("change", async (event) => {
            // 选项值是「p:<proxies 下标>」或「v:<钥匙库 id>」，两个来源可能下标撞车，
            // 所以必须带前缀解析，不能像以前那样直接 Number(value)。
            const raw = String(event.target?.value || "");
            if (!raw) {
                return;
            }
            const separator = raw.indexOf(":");
            const kind = separator > 0 ? raw.slice(0, separator) : "";
            const ref = separator > 0 ? raw.slice(separator + 1) : "";
            if (!ref) {
                return;
            }
            const { proxies, vaultProfiles } = await loadProxySources();
            let preset = null;
            if (kind === "p") {
                const index = Number(ref);
                if (!Number.isInteger(index) || index < 0) {
                    return;
                }
                const proxy = proxies[index];
                if (!proxy) {
                    return;
                }
                preset = {
                    name: proxy.name,
                    url: proxy.url,
                    key: proxy.password,
                    model: proxy.model,
                };
            } else if (kind === "v") {
                const profile = vaultProfiles.find(
                    (item) => String(item?.id || "").trim() === ref,
                );
                if (!profile) {
                    return;
                }
                preset = {
                    name: profile.name,
                    url: profile.url,
                    key: profile.key,
                    model: profile.model,
                };
            }
            if (!preset) {
                return;
            }
            const apiUrl = String(preset.url || "").trim();
            const apiKey = String(preset.key || "").trim();
            const model = String(preset.model || "").trim();
            setValue("cc-provider-url", apiUrl);
            if (apiKey) {
                setValue("cc-provider-key", apiKey);
            }
            // 酒馆的 proxies 没有 model 字段，钥匙库的条目才有；模型框已经有值时不覆盖
            const currentModel = String(
                document.getElementById("cc-provider-model")?.value || "",
            ).trim();
            const nextModel = currentModel || model;
            if (nextModel && nextModel !== currentModel) {
                setValue("cc-provider-model", nextModel);
            }
            updateIndependentApiConfig({
                apiUrl,
                ...(apiKey ? { apiKey } : {}),
                ...(nextModel ? { model: nextModel } : {}),
                transport: currentTransport(),
            });

            // 名称也跟着预设走：选完就不用再手打一遍
            const name = String(preset.name || "").trim();
            if (!name) {
                refreshStatusPanel();
                return;
            }
            try {
                saveCurrentApiProfile(name);
                populateApiProfileOptions();
                fillForm();
                notify("success", t("toast.apiProfileImported", { name }));
            } catch (error) {
                notify("error", error.message);
            }
            refreshStatusPanel();
        });

    document.getElementById("cc-api-save")?.addEventListener("click", () => {
        const currentProfileId = getValue("cc-api-profile-select");
        const currentProfile = listApiProfiles().find((profile) => profile.id === currentProfileId) || null;

        updateSettings({
            summaryGenerationMode: getValue("cc-provider-mode") || getSettings().summaryGenerationMode,
        });
        updateIndependentApiConfig({
            model: getValue("cc-provider-model").trim(),
            apiUrl: getValue("cc-provider-url").trim(),
            apiKey: getValue("cc-provider-key").trim(),
            transport: currentTransport(),
        });

        if (!currentProfile) {
            notify("success", t("toast.apiSettingsSaved"));
            refreshStatusPanel();
            return;
        }

        const savedProfile = saveActiveApiProfile();
        populateApiProfileOptions();
        fillForm();
        notify("success", t("toast.apiProfileUpdated", { name: savedProfile?.name || currentProfile.name }));
        refreshStatusPanel();
    });

    document.getElementById("cc-api-profile-save")?.addEventListener("click", () => {
        // 已经选中一个配置时，直接覆盖它；只有在"手动配置"下才需要问名字
        const activeId = getSettings().currentApiProfileId;
        const active = activeId
            ? listApiProfiles().find((profile) => profile.id === activeId) || null
            : null;
        const name = active ? active.name : globalThis.prompt?.(t("apiProfilePrompt"));
        if (!name) {
            return;
        }
        try {
            updateSettings({
                summaryGenerationMode: getValue("cc-provider-mode") || getSettings().summaryGenerationMode,
            });
            updateIndependentApiConfig({
                model: getValue("cc-provider-model").trim(),
                apiUrl: getValue("cc-provider-url").trim(),
                apiKey: getValue("cc-provider-key").trim(),
                transport: currentTransport(),
            });
            saveCurrentApiProfile(name);
            populateApiProfileOptions();
            fillForm();
            notify(
                "success",
                active
                    ? t("toast.apiProfileUpdated", { name })
                    : t("toast.apiProfileSaved", { name }),
            );
            refreshStatusPanel();
        } catch (error) {
            notify("error", error.message);
        }
    });

    document.getElementById("cc-api-profile-delete")?.addEventListener("click", () => {
        const profile = deleteCurrentApiProfile();
        if (!profile) {
            notify("warning", t("toast.apiProfileNone"));
            return;
        }
        populateApiProfileOptions();
        fillForm();
        notify("info", t("toast.apiProfileDeleted", { name: profile.name }));
        refreshStatusPanel();
    });

    document.getElementById("cc-prompt-profile-save")?.addEventListener("click", () => {
        const settings = getSettings();
        const currentProfile = getPromptProfileById(settings.promptProfileId, settings);

        if (currentProfile.builtIn) {
            notify("warning", t("toast.promptBuiltInNoOverwrite"));
            return;
        }

        try {
            upsertCustomPromptProfile(
                {
                    id: currentProfile.id,
                    label: currentProfile.label,
                    systemPrompt: getValue("cc-prompt-system"),
                    userTemplate: getValue("cc-prompt-user-template"),
                    stylePatchId: getValue("cc-style-patch"),
                    fanficPatchEnabled: isChecked("cc-fanfic-patch"),
                    contentCompatibilityPatchEnabled: isChecked("cc-content-compatibility-patch"),
                },
                settings,
            );
            updateSettings({});
            populatePromptOptions();
            fillForm();
            notify("success", t("toast.promptProfileSaved", { name: currentProfile.label }));
        } catch (error) {
            notify("error", error.message);
        }
    });

    document.getElementById("cc-prompt-profile-save-as")?.addEventListener("click", () => {
        const name = globalThis.prompt?.(t("apiProfilePrompt"));
        if (!name) {
            return;
        }

        try {
            const settings = getSettings();
            upsertCustomPromptProfile(
                {
                    label: name,
                    systemPrompt: getValue("cc-prompt-system"),
                    userTemplate: getValue("cc-prompt-user-template"),
                    stylePatchId: getValue("cc-style-patch"),
                    fanficPatchEnabled: isChecked("cc-fanfic-patch"),
                    contentCompatibilityPatchEnabled: isChecked("cc-content-compatibility-patch"),
                },
                settings,
            );
            updateSettings({});
            populatePromptOptions();
            fillForm();
            notify("success", t("toast.promptProfileSaved", { name }));
            refreshStatusPanel();
        } catch (error) {
            notify("error", error.message);
        }
    });

    document.getElementById("cc-prompt-profile-delete")?.addEventListener("click", () => {
        const settings = getSettings();
        const currentProfile = getPromptProfileById(settings.promptProfileId, settings);
        if (currentProfile.builtIn) {
            notify("warning", t("toast.promptBuiltInNoDelete"));
            return;
        }

        const deleted = deleteCustomPromptProfile(currentProfile.id, settings);
        updateSettings({});
        populatePromptOptions();
        fillForm();
        if (deleted) {
            notify("info", t("toast.promptProfileDeleted", { name: deleted.label }));
        }
        refreshStatusPanel();
    });

    document.getElementById("cc-save-settings")?.addEventListener("click", async () => {
        updateIndependentApiConfig({
            model: getValue("cc-provider-model"),
            apiUrl: getValue("cc-provider-url"),
            apiKey: getValue("cc-provider-key"),
            transport: currentTransport(),
        });

        updateSettings({
            summaryGenerationMode: getValue("cc-provider-mode"),
            promptProfileId: getValue("cc-prompt-profile"),
            stylePatchId: getValue("cc-style-patch"),
            fanficPatchEnabled: isChecked("cc-fanfic-patch"),
            contentCompatibilityPatchEnabled: isChecked("cc-content-compatibility-patch"),
            contentCompatibilityPatchText: normalizeContentCompatibilityPatchText(
                getValue("cc-content-compatibility-patch-text"),
            ),
            summaryResponseLength: normalizeNonNegativeInteger(getValue("cc-summary-response-length"), 0),
            fusionResponseLength: normalizeNonNegativeInteger(getValue("cc-fusion-response-length"), 0),
            autoInjectApproved: isChecked("cc-auto-inject"),
            injectionPosition: Number(getValue("cc-inject-position")) || 0,
            injectionDepthMode: getValue("cc-inject-depth-mode") === "auto" ? "auto" : "manual",
            ...(getValue("cc-inject-depth-mode") === "auto"
                ? {}
                : { injectionDepth: normalizeNonNegativeInteger(getValue("cc-inject-depth"), 1) }),
            injectionRole: Number(getValue("cc-inject-role")) || 0,
            injectionWrapTag: getValue("cc-inject-wrap-tag").trim(),
            defaultRangeSize: Number(getValue("cc-default-range-size")) || 20,
            summaryFilterFragments: getValue("cc-summary-filter-fragments")
                .split("\n")
                .map((item) => item.trim())
                .filter(Boolean),
            fusionSystemPrompt: getValue("cc-fusion-system"),
            fusionUserTemplate: getValue("cc-fusion-user-template"),
        });

        await syncInjectionPrompt();
        notify("success", t("toast.settingsSaved"));
        refreshStatusPanel();
        refreshSegmentsPanel();
        fillSuggestedDraftRange();
    });
}

function getValue(id) {
    return document.getElementById(id)?.value ?? "";
}

function setValue(id, value) {
    const element = document.getElementById(id);
    if (element) {
        element.value = value ?? "";
    }
}

function isChecked(id) {
    return !!document.getElementById(id)?.checked;
}

function setChecked(id, value) {
    const element = document.getElementById(id);
    if (element) {
        element.checked = !!value;
    }
}

function handlePromptEditorInput() {
    promptEditorState.dirty =
        getValue("cc-prompt-system") !== promptEditorState.baselineSystemPrompt ||
        getValue("cc-prompt-user-template") !== promptEditorState.baselineUserTemplate;
    refreshPromptEditorUi();
}

function setPromptEditorBaseline(profile) {
    promptEditorState.loadedProfileId = profile.id;
    promptEditorState.loadedBuiltIn = !!profile.builtIn;
    promptEditorState.baselineSystemPrompt = profile.systemPrompt;
    promptEditorState.baselineUserTemplate = profile.userTemplate;
    promptEditorState.dirty = false;
}

function refreshPromptEditorUi() {
    const note = document.getElementById("cc-prompt-editor-note");
    const saveButton = document.getElementById("cc-prompt-profile-save");
    const deleteButton = document.getElementById("cc-prompt-profile-delete");

    if (saveButton) {
        saveButton.disabled = promptEditorState.loadedBuiltIn;
    }

    if (deleteButton) {
        deleteButton.disabled = promptEditorState.loadedBuiltIn;
    }

    if (!note) {
        return;
    }

    note.classList.remove("cc-note-warning", "cc-note-dirty");

    if (promptEditorState.loadedBuiltIn && promptEditorState.dirty) {
        note.textContent = t("promptNote.builtInDirty");
        note.classList.add("cc-note-warning", "cc-note-dirty");
        return;
    }

    if (promptEditorState.loadedBuiltIn) {
        note.textContent = t("promptNote.builtInClean");
        note.classList.add("cc-note-warning");
        return;
    }

    if (promptEditorState.dirty) {
        note.textContent = t("promptNote.customDirty");
        note.classList.add("cc-note-dirty");
        return;
    }

    note.textContent = t("promptNote.customClean");
}

function updatePositionHint() {
    const hint = document.getElementById("cc-inject-position-hint");
    if (!hint) return;
    const pos = getValue("cc-inject-position");
    const map = { "2": t("inject.positionBeforeHint"), "0": t("inject.positionAfterHint"), "1": t("inject.positionChatHint") };
    hint.textContent = map[pos] || "";
}

export function refreshInjectionCompatibility() {
    const positionSelect = document.getElementById("cc-inject-position");
    const characterOption = positionSelect?.querySelector('option[value="0"]');
    const notice = document.getElementById("cc-inject-position-unsupported");
    const unavailable = !isCharacterLayerAvailable();
    const selectedCharacterLayer = String(getSettings().injectionPosition ?? 0) === "0";

    if (characterOption) {
        characterOption.disabled = unavailable;
    }

    if (notice) {
        notice.hidden = !unavailable || !selectedCharacterLayer;
        notice.textContent = unavailable && selectedCharacterLayer
            ? t("inject.positionUnsupported")
            : "";
    }
}

async function loadSidebarHtml() {
    const mountPoint = document.querySelector(SETTINGS_MOUNT_SELECTOR);
    if (!mountPoint) {
        return;
    }
    if (document.getElementById("chat-compactor-sidebar")) {
        return;
    }
    try {
        const url = new URL("../../settings.html", import.meta.url);
        const html = await fetch(url).then((r) => r.text());
        mountPoint.insertAdjacentHTML("beforeend", html);
    } catch {
        // settings.html load failed; sidebar entry won't appear, panel still works
    }
}

function bindSidebarEvents() {
    document.getElementById("cc-open-panel-sidebar")?.addEventListener("click", openPanel);
    document.getElementById("cc-show-trigger")?.addEventListener("change", (e) => {
        setTriggerVisible(e.target.checked);
    });
}
