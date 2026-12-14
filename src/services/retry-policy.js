/**
 * 空回判定：模型回了、但没拿到可用正文。
 *
 * 总结和融合以前各抄一份同样的正则，很容易一边改了另一边忘。放这里统一维护。
 *
 * 和传输层重试（transport-retry.js）是两件事：
 * - 传输层管"再试一次网络会不会通"（超时 / 断流 / 429 / 5xx）
 * - 这里管"通了但内容是空的"，走的是强化重试 + 本地兜底
 * 混在一起会让重试次数翻倍，别合并。
 *
 * "no message generated" 是酒馆 generateRaw 在正文被清空时抛的原话
 * （script.js cleanUpMessage 返回空串那条路径），必须认，
 * 否则主 API 模式的空回既不重试也不兜底，直接把英文报错甩给用户。
 */
const EMPTY_OUTPUT_PATTERN =
    /empty|no message generated|content[_ -]?filter|filtered|moderation|safety|policy|blocked|refus/;

export function isEmptyOutputError(error) {
    // 同时看 code 和 message：直连通道抛的是中文说明 + code: "empty-response"，
    // 只读 message 会把英文关键词漏掉。
    const text = [error?.code, error?.message, error]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
    return EMPTY_OUTPUT_PATTERN.test(text);
}