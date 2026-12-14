import { getContext } from "/scripts/extensions.js";

/**
 * 酒馆的 openai_max_tokens 是全局设置（默认可能只有 300），generateRaw
 * 不传 responseLength 时就直接吃那个值。推理型模型很容易把预算全烧在
 * 思考上，正文一个字不剩，最后抛 "No message generated"。
 *
 * 所以这里永远给一个值：用户配置了就用配置，没配置就兜底。
 * TempResponseLength 会临时覆盖、结束后自动还原，不影响用户正常聊天。
 */
const FALLBACK_RESPONSE_LENGTH = 4000;

export async function runStSummaryProvider(request) {
    const context = getContext();
    const configured = Number(request.maxTokens);
    const responseLength =
        Number.isFinite(configured) && configured > 0
            ? configured
            : FALLBACK_RESPONSE_LENGTH;
    const rawText = await context.generateRaw({
        prompt: request.promptBundle.userPrompt,
        systemPrompt: request.promptBundle.systemPrompt,
        responseLength,
        trimNames: true,
    });

    const archiveSummary = String(rawText || "").trim();
    return {
        rawText,
        parseError: "",
        parsed: null,
        archiveSummary,
        injectSummary: archiveSummary,
        providerModel: "",
    };
}
