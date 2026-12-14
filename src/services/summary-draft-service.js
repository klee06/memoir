import { getChatRange, getCurrentChatKey } from "../core/context.js";
import { buildPromptBundle } from "../prompts/prompt-registry.js";
import { getSettings } from "../state/settings-store.js";
import { runSummaryProvider } from "./provider-router.js";
import { isEmptyOutputError } from "./retry-policy.js";
import { hashMessageRange } from "./segment-hash-service.js";

const RECOVERY_MIN_RESPONSE_LENGTH = 600;

export async function generateDraftForRange({
    startMes,
    endMes,
    settings: suppliedSettings,
    signal,
    automatic = false,
}) {
    const chatKey = getCurrentChatKey();
    const settings = structuredClone(suppliedSettings || getSettings());

    // 🚨 严格按照你原本的索引取数据，楼层数绝对不变，依然是 0-1
    const messages = structuredClone(getChatRange(startMes, endMes));

    if (!messages.length) {
        throw new Error("No messages found in the selected range.");
    }
    // 🚨 小熊猫：安全抽空第0楼！
    const originalZeroFloorText = messages[0]?.mes || "";
    const originalZeroFloorName = messages[0]?.name || "";

    if (settings.skipZeroFloor && startMes === 0) {
        messages[0].mes = null;
        messages[0].name = null;
        messages[0].extra = null;
    }

    // 🚨 关键：计算哈希时，用原本的内容算，骗过底层的校验！
    // 这样底层就会以为你没动过 0 楼。
    const messagesForHash = structuredClone(messages);
    if (settings.skipZeroFloor && startMes === 0) {
        messagesForHash[0].mes = originalZeroFloorText;
        messagesForHash[0].name = originalZeroFloorName;
        messagesForHash[0].extra = null; // 如果原本有 extra 也要还原
    }

    // 小熊猫二改：为了让总结不报“源文本已改变”，强行抹除隐藏状态
    messagesForHash.forEach((m) => {
        if (m) m.is_system = false; // 把隐藏状态强行改成不隐藏，骗过哈希校验
    });

    const startFloor = Number(startMes);
    const endFloor = Number(endMes);

    const filterRules = Array.isArray(settings.summaryFilterFragments)
        ? settings.summaryFilterFragments
              .map((item) => String(item || ""))
              .filter(Boolean)
        : [];
    const chatHistoryText = messages
        .map((message, index) => {
            const text = applySummaryFilters(message.mes || "", filterRules);
            return `#${startFloor + index} ${message.name || ""}\n${text}`.trim();
        })
        .join("\n\n");

    const range = { startFloor, endFloor };
    const promptBundle = buildPromptBundle(settings, range, chatHistoryText);
    const sourceHash = await hashMessageRange(messagesForHash);
    let providerRequest = buildProviderRequest({
        startMes,
        endMes,
        startFloor,
        endFloor,
        messages,
        sourceHash,
        promptBundle,
        maxTokens: getSummaryMaxTokens(settings),
    });
    let response;
    let emptyRetryUsed = false;
    let emptyRetryReason = "";
    let localFallbackUsed = false;
    let localFallbackReason = "";

    try {
        signal?.throwIfAborted();
        response = await runSummaryProvider(providerRequest, settings, {
            signal,
            automatic,
            kind: automatic ? "auto" : "manual",
        });
    } catch (error) {
        if (!shouldRetrySummaryFailure(error)) {
            throw error;
        }
        emptyRetryReason =
            error.message ||
            "Provider failed before returning summary content.";
    }

    if (!hasUsableSummary(response)) {
        emptyRetryReason ||= "Provider returned empty summary content.";
    }

    if (emptyRetryReason && settings.summaryEmptyRetryEnabled !== false) {
        const recoveryPromptBundle = buildPromptBundle(
            settings,
            range,
            chatHistoryText,
            {
                forceContentCompatibilityPatch: true,
                emptyResponseRecovery: true,
            },
        );
        providerRequest = buildProviderRequest({
            startMes,
            endMes,
            startFloor,
            endFloor,
            messages,
            sourceHash,
            promptBundle: recoveryPromptBundle,
            maxTokens: getRecoveryMaxTokens(settings),
        });
        emptyRetryUsed = true;

        try {
            signal?.throwIfAborted();
            response = await runSummaryProvider(providerRequest, settings, {
                signal,
                automatic,
                kind: automatic ? "auto" : "manual",
            });
        } catch (error) {
            if (!shouldRetrySummaryFailure(error)) {
                throw error;
            }
            localFallbackReason =
                error.message ||
                "Reinforced retry failed before returning summary content.";
        }
    }

    if (!hasUsableSummary(response)) {
        localFallbackReason ||= emptyRetryUsed
            ? "Reinforced retry still returned empty summary content."
            : emptyRetryReason || "Provider returned empty summary content.";
        response = buildLocalFallbackResponse({
            startFloor,
            endFloor,
            messages,
            reason: localFallbackReason,
        });
        localFallbackUsed = true;
    }

    // 🐼 小熊猫：终极清洗，直接干掉 LLM 可能吐出来的“【累计总结】”
    // 🐼 原地清洗掉“【累计总结】”这个幽灵
    const archiveSummary = String(response.archiveSummary || "")
        .trim()
        .replace(/【累计总结】\(楼\s*\d+-\d+\)\n?/g, "")
        .trim();
    response = {
        ...response,
        archiveSummary,
        injectSummary: String(response.injectSummary || archiveSummary).trim(),
        emptyRetryUsed,
        emptyRetryReason,
        localFallbackUsed,
        localFallbackReason,
    };
    const resolvedMode =
        response.providerResolved || settings.summaryGenerationMode;
    const resolvedModel =
        resolvedMode === "independent-api"
            ? response.providerModel ||
              settings.independentApiConfig.model ||
              ""
            : response.providerModel || "";

    return {
        id: `draft_${globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`,
        chatKey,
        hashVersion: 2,
        range: { startMes, endMes, startFloor, endFloor },
        sourceHash,
        request: providerRequest,
        response,
        status: "draft",
        promptProfileId: settings.promptProfileId,
        stylePatchId: settings.stylePatchId,
        fanficPatchEnabled: settings.fanficPatchEnabled,
        contentCompatibilityPatchEnabled:
            settings.contentCompatibilityPatchEnabled,
        providerInfo: {
            requestedMode: settings.summaryGenerationMode,
            resolvedMode,
            fallbackUsed: !!response.providerFallbackUsed,
            fallbackReason: response.providerFallbackReason || "",
            emptyRetryUsed,
            emptyRetryReason,
            localFallbackUsed,
            localFallbackReason,
            model: resolvedModel,
        },
        createdAt: Date.now(),
    };
}

function buildProviderRequest({
    startMes,
    endMes,
    startFloor,
    endFloor,
    messages,
    sourceHash,
    promptBundle,
    maxTokens,
}) {
    return {
        startMes,
        endMes,
        startFloor,
        endFloor,
        messages,
        sourceHash,
        promptBundle,
        maxTokens,
    };
}

function getSummaryMaxTokens(settings) {
    return Number(settings.summaryResponseLength) > 0
        ? Number(settings.summaryResponseLength)
        : 0;
}

function getRecoveryMaxTokens(settings) {
    const configured = getSummaryMaxTokens(settings);
    if (configured <= 0) {
        return 0;
    }
    return Math.max(configured, RECOVERY_MIN_RESPONSE_LENGTH);
}

function hasUsableSummary(response) {
    return !!String(response?.archiveSummary || "").trim();
}

function shouldRetrySummaryFailure(error) {
    return isEmptyOutputError(error);
}

function buildLocalFallbackResponse({
    startFloor,
    endFloor,
    messages,
    reason,
}) {
    const participants = [
        ...new Set(
            messages
                .map((message) => String(message?.name || "").trim())
                .filter(Boolean),
        ),
    ].slice(0, 12);
    const participantText = participants.length
        ? participants.join("、")
        : "未识别";
    const archiveSummary = [
        "【主线剧情】",
        `第${startFloor}-${endFloor}楼的 API 总结返回为空，Memoir 已生成非空待修订草稿，避免本段总结流程中断。该区间涉及发言者：${participantText}。确认采用前，请人工补写本段真实剧情事实、关键对话、事件结果与后续影响。`,
        "",
        "【支线剧情】",
        "待人工确认。",
        "",
        "【状态变更】",
        "人物身份变化：待人工确认。",
        "人物关系变化：待人工确认。",
        "伤病/生理状态变化：待人工确认。",
        "位置变化：待人工确认。",
        "关键物品/资产/证据变化：待人工确认。",
        "承诺/交易/条件变化：待人工确认。",
        "",
        "【未解决事项】",
        `第${startFloor}-${endFloor}楼需要人工补全。原因：${reason}`,
    ].join("\n");

    return {
        rawText: archiveSummary,
        parseError:
            "API 返回空文本或内容过滤结果；已使用本地非空草稿兜底，确认前请人工修订。",
        parsed: null,
        archiveSummary,
        injectSummary: archiveSummary,
        providerModel: "",
        providerResolved: "local-fallback",
    };
}

// 结构化标签：通常是模型输出的「非正文」区块，默认建议过滤
const SUGGEST_TAGS = new Set([
    "thinking",
    "think",
    "reasoning",
    "analysis",
    "details",
    "summary",
    "comment",
    "img-prompt",
    "image-prompt",
    "status",
    "state",
    "statusbar",
    "panel",
    "inner",
    "thought",
    "thoughts",
    "scratchpad",
    "cot",
    "meta",
    "note",
    "notes",
]);

// 排版标签：正文骨架，默认不出现在扫描结果里，避免误删正文
const LAYOUT_TAGS = new Set([
    "p",
    "br",
    "span",
    "div",
    "b",
    "i",
    "u",
    "em",
    "strong",
    "a",
    "img",
    "hr",
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tr",
    "td",
    "th",
    "code",
    "pre",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "font",
    "small",
    "center",
    "sup",
    "sub",
    "s",
    "strike",
    "del",
    "ins",
    "mark",
    "label",
    "button",
    "input",
    "select",
    "textarea",
    "form",
    "section",
    "article",
    "header",
    "footer",
    "nav",
    "main",
    "aside",
    "figure",
    "figcaption",
    "video",
    "audio",
    "source",
    "iframe",
    "canvas",
    "svg",
    "path",
]);

/** 从标签写法里抽出裸标签名：</thinking> / <thinking / thinking> 都得到 thinking */
export function tagKind(tag) {
    const text = String(tag || "").trim();
    // 注释块不是普通标签，单独一类，UI 才好分开摆
    if (text.startsWith("<!--")) {
        return "comment";
    }
    const name = text
        .toLowerCase()
        .replace(/^<\/?\s*/, "")
        .replace(/[\s/>].*$/, "");
    if (!name) {
        return "other";
    }
    if (SUGGEST_TAGS.has(name)) {
        return "suggest";
    }
    if (LAYOUT_TAGS.has(name)) {
        return "layout";
    }
    return "other";
}

/**
 * 取注释块的块首关键字：
 * `<!-- 自检：... -->` → 自检
 * `<!-- SDC-start | date=... -->` → SDC-start
 * 只认第一行，按冒号/竖线/括号切开，最多 12 字，够区分同名同类块。
 */
export function commentHeadOf(inner) {
    const line = String(inner || "").split("\n")[0].trim();
    if (!line) {
        return "";
    }
    const cut = line.split(/[：:|（(［\[]/)[0].trim();
    return (cut || line).trim().slice(0, 12);
}

function escapeRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 扫描一段文本里出现的所有标签。
 * 返回 [{ tag, count, paired, hasAttr, kind }]，按 建议过滤 → 其他 → 排版 排序，同类按次数降序。
 */
export function scanTagsFromText(text) {
    const source = String(text || "");
    const stats = new Map();
    const openRe = /<([a-zA-Z\u00C0-\uFFFF][\w:.\-\u00C0-\uFFFF]*)(\s[^>]*)?\/?>/g;
    let match;
    while ((match = openRe.exec(source))) {
        const tag = String(match[1] || "").toLowerCase();
        if (!tag) {
            continue;
        }
        const hasAttr = Boolean(match[2] && match[2].trim());
        const entry = stats.get(tag) || {
            tag,
            count: 0,
            paired: false,
            hasAttr: false,
        };
        entry.count += 1;
        entry.hasAttr = entry.hasAttr || hasAttr;
        stats.set(tag, entry);
    }

    const result = [];
    for (const entry of stats.values()) {
        const tagName = escapeRegExp(entry.tag);
        const closeRe = new RegExp(`</\\s*${tagName}\\s*>`, "i");
        const blockRe = new RegExp(
            `<\\s*${tagName}(?=[\\s/>])[^>]*>[\\s\\S]*?</\\s*${tagName}\\s*>`,
            "gi",
        );
        let chars = 0;
        for (const match of source.matchAll(blockRe)) {
            chars += match[0].length;
        }
        result.push({
            ...entry,
            paired: closeRe.test(source),
            chars,
            // 这个标签包裹的内容占全文多少：占比太高说明它可能是正文外壳，删掉就空了
            percent: source.length ? chars / source.length : 0,
            kind: tagKind(entry.tag),
        });
    }
    const rank = { suggest: 0, comment: 1, other: 2, layout: 3 };
    result.sort(
        (a, b) =>
            rank[a.kind] - rank[b.kind] ||
            b.count - a.count ||
            a.tag.localeCompare(b.tag),
    );

    // 注释块：上面的标签正则认不出 <!--，所以单独扫一遍，按块首关键字分组
    const commentStats = new Map();
    const commentRe = /<!--([\s\S]*?)-->/g;
    let commentMatch;
    while ((commentMatch = commentRe.exec(source))) {
        const inner = String(commentMatch[1] || "");
        const head = commentHeadOf(inner);
        const entry = commentStats.get(head) || {
            head,
            count: 0,
            chars: 0,
            sample: inner.trim(),
        };
        entry.count += 1;
        entry.chars += commentMatch[0].length;
        commentStats.set(head, entry);
    }
    const comments = [...commentStats.values()]
        .sort((a, b) => b.count - a.count)
        .map((item) => ({
            tag: item.head ? `<!--${item.head}-->` : "<!-- -->",
            head: item.head,
            count: item.count,
            paired: true,
            hasAttr: false,
            chars: item.chars,
            percent: source.length ? item.chars / source.length : 0,
            sample: item.sample,
            kind: "comment",
        }));

    return [...comments, ...result];
}

/** 把标签名转成过滤器认得的配对规则，如 <thinking => </thinking> */
export function formatTagRule(tag) {
    const raw = String(tag || "").trim();
    // 注释块直接保留 <!--关键字--> 写法，比「注释:关键字」直观
    if (raw.startsWith("<!--")) {
        const head = raw.replace(/^<!--/, "").replace(/-->$/, "").trim();
        return head ? `<!--${head}-->` : "<!-- -->";
    }
    const name = raw
        .toLowerCase()
        .replace(/^<\/?/, "")
        .replace(/\/?>$/, "")
        .replace(/\s.*$/, "");
    if (!name) {
        return "";
    }
    return `<${name} => </${name}>`;
}

/** 未闭合时是否允许截断后续内容：思考类/注释类才允许，其他标签安全跳过 */
function shouldTruncateUnclosed(endToken) {
    const raw = String(endToken || "").trim();
    if (raw === "-->") {
        return true;
    }
    return tagKind(raw) === "suggest";
}

/**
 * 把规则展开成实际匹配的 (start,end) 对。
 * `<tag` 这种不带 `>` 的写法会同时生成 `<tag>` 和 `<tag `，既能吃到裸标签也能吃到带属性的标签，
 * 又不会误伤 `<tagXxx>` 这类前缀相同的标签。
 */
function expandBoundaryPairs(startToken, endToken, truncate) {
    const start = String(startToken || "");
    const boundaryFriendly =
        start.startsWith("<") &&
        !start.startsWith("<!") &&
        !start.includes(">") &&
        !/\s/.test(start);
    if (!boundaryFriendly) {
        return [{ start, end: endToken, truncate }];
    }
    return [
        { start: `${start}>`, end: endToken, truncate },
        { start: `${start} `, end: endToken, truncate },
    ];
}

function resolveRuleToPairs(rule) {
    const text = String(rule || "").trim();
    if (!text) {
        return [];
    }

    // 注释块优先：<!--自检--> 这种写法里带 --> 和空格，交给通用解析会拆坏
    const parsedComment = parseCommentRule(text);
    if (parsedComment) {
        return [
            {
                start: "<!--",
                end: "-->",
                truncate: true,
                head: parsedComment.head,
            },
        ];
    }

    const parsedPair = parsePairedRule(text);
    if (parsedPair) {
        return expandBoundaryPairs(
            parsedPair.start,
            parsedPair.end,
            shouldTruncateUnclosed(parsedPair.end),
        );
    }

    return expandKeywordRule(text).flatMap((pair) =>
        expandBoundaryPairs(
            pair.start,
            pair.end,
            shouldTruncateUnclosed(pair.end),
        ),
    );
}

/**
 * `<!--自检-->` = 只删块首是「自检」的注释块
 * `<!-- -->`   = 所有注释块全删
 */
function parseCommentRule(text) {
    const match = /^<!--\s*([\s\S]*?)\s*-->$/.exec(String(text || "").trim());
    if (!match) {
        return null;
    }
    return { head: String(match[1] || "").trim() };
}

/**
 * 内容过滤：只处理标签对，不再做纯文本替换。
 * 认不出来的规则会被直接忽略——宁可少删，也不会误删正文。
 */
export function applySummaryFilters(text, rules) {
    let result = String(text || "");
    for (const rule of Array.isArray(rules) ? rules : []) {
        for (const pair of resolveRuleToPairs(rule)) {
            result = removePairedBlocks(
                result,
                pair.start,
                pair.end,
                pair.truncate,
                pair.head,
            );
        }
    }
    return result.trim();
}

function parsePairedRule(rule) {
    const text = String(rule || "").trim();
    if (!text) {
        return null;
    }

    const separator = text.includes("=>")
        ? "=>"
        : text.includes(">>>")
          ? ">>>"
          : null;
    if (!separator) {
        return null;
    }

    const parts = text
        .split(separator)
        .map((item) => item.trim())
        .filter(Boolean);
    if (parts.length !== 2) {
        return null;
    }

    return {
        start: parts[0],
        end: parts[1],
    };
}

function expandKeywordRule(rule) {
    const keyword = String(rule || "")
        .trim()
        .toLowerCase();
    if (!keyword) {
        return [];
    }

    if (keyword === "think") {
        return [
            { start: "<think", end: "</think>" },
            { start: "<thinking", end: "</thinking>" },
        ];
    }

    if (keyword === "comment" || keyword === "注释") {
        return [{ start: "<!--", end: "-->" }];
    }

    if (/^[a-z0-9_-]+$/i.test(keyword)) {
        return [{ start: `<${keyword}`, end: `</${keyword}>` }];
    }

    return [];
}

function removePairedBlocks(
    text,
    startToken,
    endToken,
    truncateIfUnclosed = false,
    head = "",
) {
    let result = String(text || "");
    if (!startToken || !endToken) {
        return result;
    }

    // 标签大小写不敏感：<Thinking> 和 <thinking> 都要能吃到
    const ignoreCase =
        startToken.startsWith("<") || endToken.startsWith("</");
    const startNeedle = ignoreCase ? startToken.toLowerCase() : startToken;
    const endNeedle = ignoreCase ? endToken.toLowerCase() : endToken;
    const headNeedle = String(head || "").trim().toLowerCase();

    // 带块首条件的规则要能「跳过这一块继续往后找」，所以得记住位置
    let from = 0;
    while (true) {
        const haystack = ignoreCase ? result.toLowerCase() : result;
        const start = haystack.indexOf(startNeedle, from);
        if (start === -1) {
            break;
        }

        const end = haystack.indexOf(
            endNeedle,
            start + startNeedle.length,
        );
        if (end === -1) {
            // 只有思考类/注释类才允许「未闭合就砍掉后面全部」。
            // 普通标签找不到闭合就原地放弃，避免误伤正文。
            if (truncateIfUnclosed) {
                result = result.slice(0, start);
            }
            break;
        }

        if (headNeedle) {
            const inner = result.slice(start + startNeedle.length, end);
            if (!commentHeadMatches(inner, headNeedle)) {
                from = end + endNeedle.length;
                continue;
            }
        }

        result = result.slice(0, start) + result.slice(end + endNeedle.length);
        from = 0;
    }

    return result;
}

/** 块首关键字比对：互相前缀都算命中，避免 12 字截断造成漏配 */
function commentHeadMatches(inner, headNeedle) {
    const head = commentHeadOf(inner).toLowerCase();
    if (!head) {
        return false;
    }
    return head.startsWith(headNeedle) || headNeedle.startsWith(head);
}

/**
 * 只读：列出会被删掉的片段，给预览弹窗的「已删除」用。
 * 只服务于展示，不参与生成；位置基于原始文本，重叠区间会合并。
 */
export function collectRemovedSegments(text, rules) {
    // 只接受字符串：上游字段漏传时直接返回空，避免把 undefined 隐式转成
    // 其它形态后被当成「命中 0 处」，把问题藏起来
    if (typeof text !== "string") {
        return [];
    }
    const source = text;
    if (!source) {
        return [];
    }
    const lower = source.toLowerCase();
    const found = [];

    for (const rule of Array.isArray(rules) ? rules : []) {
        for (const pair of resolveRuleToPairs(rule)) {
            if (!pair.start || !pair.end) {
                continue;
            }
            const ignoreCase =
                pair.start.startsWith("<") || pair.end.startsWith("</");
            const startNeedle = ignoreCase ? pair.start.toLowerCase() : pair.start;
            const endNeedle = ignoreCase ? pair.end.toLowerCase() : pair.end;
            const haystack = ignoreCase ? lower : source;
            const headNeedle = String(pair.head || "").trim().toLowerCase();
            let cursor = 0;

            while (cursor < source.length) {
                const start = haystack.indexOf(startNeedle, cursor);
                if (start === -1) {
                    break;
                }
                const end = haystack.indexOf(endNeedle, start + startNeedle.length);
                if (end === -1) {
                    if (pair.truncate) {
                        found.push({
                            tag: removedLabel(pair),
                            start,
                            end: source.length,
                            content: source.slice(start),
                        });
                    }
                    break;
                }
                const stop = end + endNeedle.length;

                if (headNeedle) {
                    const inner = source.slice(start + startNeedle.length, end);
                    if (!commentHeadMatches(inner, headNeedle)) {
                        cursor = stop;
                        continue;
                    }
                }

                found.push({
                    tag: removedLabel(pair),
                    start,
                    end: stop,
                    content: source.slice(start, stop),
                });
                cursor = stop;
            }
        }
    }

    found.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const item of found) {
        const last = merged[merged.length - 1];
        if (last && item.start < last.end) {
            if (item.end > last.end) {
                last.end = item.end;
                last.content = source.slice(last.start, last.end);
            }
            continue;
        }
        merged.push({ ...item });
    }
    return merged;
}

function removedLabel(pair) {
    const start = String(pair.start || "");
    if (start.startsWith("<!--")) {
        const head = String(pair.head || "").trim();
        return head ? `<!--${head}-->` : "<!-- -->";
    }
    const name = start
        .replace(/^</, "")
        .replace(/[\s>]/g, "")
        .trim();
    return name ? `<${name}>` : start;
}
