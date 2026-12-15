import { runStSummaryProvider } from "./providers/st-provider.js";
import { runCustomSummaryProvider } from "./providers/custom-provider.js";
import { isIndependentApiConfigured } from "../state/settings-store.js";
import { recordRequest, currentChatLabel } from "./request-log-service.js";
import { withTransportRetry } from "./transport-retry.js";

function promptCharsOf(request) {
    const bundle = request?.promptBundle || {};
    const system = String(bundle.systemPrompt || "").length;
    const user = String(bundle.userPrompt || "").length;
    return system + user;
}

function modelOf(settings) {
    const mode = settings?.summaryGenerationMode;
    if (mode === "independent-api") {
        return String(settings?.independentApiConfig?.model || "independent-api");
    }
    return "shared-api";
}

/**
 * 唯一的模型出口。这里顺手记一条"最近请求"日志：
 * 只留时间/耗时/模型/字数/成败原因，不留任何正文，失败也照样记。
 *
 * 传输层失败（超时 / 断流 / 429 / 5xx）在这里重试一次：总结、融合、
 * 自动三条链都走这个出口，包在这一层就不用每个调用点各写一遍。
 */
export async function runSummaryProvider(request, settings, options = {}) {
    // 聊天名在这里定下来，一次请求（含重试）用同一个值。
    // 自动总结要跑几十秒到一分多，用户很可能在等待时切到别的聊天，
    // 如果等请求结束再取，标签就会记成别人家的。
    const chat = currentChatLabel();
    return withTransportRetry(
        (attempt) => runSummaryProviderOnce(request, settings, { ...options, attempt, chat }),
        { signal: options.signal },
    );
}

async function runSummaryProviderOnce(
    request,
    settings,
    { signal, automatic = false, kind = "summary", attempt = 1, chat = "" } = {},
) {
    const startedAt = Date.now();
    const base = {
        kind,
        chat,
        model: modelOf(settings),
        promptChars: promptCharsOf(request),
        attempt,
    };

    try {
        const independentMode =
            settings.summaryGenerationMode === "independent-api";
        const independentReady = isIndependentApiConfigured(settings);

        let result;
        if (independentMode && independentReady) {
            const value = await runCustomSummaryProvider(request, {
                settings,
                signal,
            });
            result = {
                ...value,
                providerResolved: "independent-api",
                providerFallbackUsed: false,
            };
        } else if (automatic) {
            throw Object.assign(new Error("provider-incomplete"), {
                code: "provider-incomplete",
            });
        } else {
            const value = await runStSummaryProvider(request);
            result = {
                ...value,
                providerResolved: "shared-api",
                providerFallbackUsed: independentMode && !independentReady,
                providerFallbackReason:
                    independentMode && !independentReady
                        ? "Independent API mode selected but config is incomplete; fell back to shared API."
                        : "",
            };
        }

        recordRequest({
            ...base,
            ok: true,
            ms: Date.now() - startedAt,
            provider: result.providerResolved,
            replyChars: String(result.archiveSummary || "").length,
        });
        return result;
    } catch (error) {
        recordRequest({
            ...base,
            ok: false,
            ms: Date.now() - startedAt,
            code: String(error?.code || "").slice(0, 40) || "error",
            message: error?.message || String(error || ""),
        });
        throw error;
    }
}
