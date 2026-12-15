/**
 * 最近请求日志：只记"哪一次、什么时候、用了多久、成没成、为什么失败"，
 * 不保存任何提示词或总结正文（避免占用空间和泄露聊天内容）。
 *
 * 容量 20 条，存在 localStorage（约 3~5KB），手机上也几乎无感；
 * localStorage 不可用（隐私模式/沙箱）时自动退化成纯内存，不报错。
 *
 * 原来是 8 条，实际排查时不够用：一次故障常常横跨「首试 + 重试 + 几轮
 * 自动触发」五次以上请求，8 条会把真正的起点挤出去。20 条能盖住一整轮。
 */

const STORAGE_KEY = "memoir:requestLog:v1";
export const MAX_ENTRIES = 20;

const KIND_LABELS = {
    manual: "手动总结",
    auto: "自动总结",
    fusion: "融合",
    summary: "总结",
};

export function requestKindLabel(kind) {
    const key = String(kind || "").trim();
    return KIND_LABELS[key] || key || "总结";
}

let entries = null;

function getStorage() {
    try {
        return globalThis.localStorage || null;
    } catch {
        return null;
    }
}

function load() {
    if (entries) return entries;
    entries = [];
    try {
        const raw = getStorage()?.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (Array.isArray(parsed)) {
            entries = parsed
                .filter((item) => item && typeof item === "object")
                .slice(-MAX_ENTRIES);
        }
    } catch {
        entries = [];
    }
    return entries;
}

function persist() {
    try {
        getStorage()?.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
        /* 存不下就只留内存，绝不让日志拖垮请求 */
    }
}

function short(text, max = 160) {
    const value = String(text ?? "").replace(/\s+/g, " ").trim();
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * 记一次请求。第一次调用是在请求结束后，参数都由调用方算好。
 * @param {{kind?: string, ok: boolean, ms?: number, model?: string,
 *          provider?: string, code?: string, message?: string,
 *          promptChars?: number, replyChars?: number, attempt?: number,
 *          chat?: string}} input
 */
export function recordRequest(input = {}) {
    const list = load();
    list.push({
        t: Date.now(),
        kind: short(input.kind || "summary", 20),
        chat: short(input.chat || "", 12),
        ok: input.ok === true,
        ms: Math.max(0, Math.round(Number(input.ms) || 0)),
        model: short(input.model || "", 48),
        provider: short(input.provider || "", 20),
        code: short(input.code || "", 40),
        message: short(input.message || "", 160),
        promptChars: Math.max(0, Math.round(Number(input.promptChars) || 0)),
        replyChars: Math.max(0, Math.round(Number(input.replyChars) || 0)),
        attempt: Math.max(1, Math.round(Number(input.attempt) || 1)),
    });
    while (list.length > MAX_ENTRIES) list.shift();
    persist();
}

export function getRequestLog() {
    return load().map((item) => ({ ...item }));
}

/**
 * 当前聊天名。`chatId` 形如「聘江山·前传 - 2026-11-30@01h33m05s948ms」，
 * 取「 - 」前半段就是人认得的那部分。
 *
 * 直接读 globalThis.SillyTavern，不 import core/context.js：那个模块会拖进
 * `/scripts/extensions.js`，而这个 service 现在是零依赖的纯模块，node 里能直接跑。
 */
export function currentChatLabel() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const id = String(ctx?.chatId || "").trim();
        return id ? id.split(" - ")[0].trim() : "";
    } catch {
        return "";
    }
}

/**
 * 8 条里是否混了不同聊天。只有混了才在每行尾巴标名字——
 * 全是同一个聊天时每行重复同一个名字只是噪声，和日期「跨天才加」是同一个道理。
 */
export function hasMultipleChats(list) {
    const names = new Set(
        (Array.isArray(list) ? list : [])
            .map((item) => String(item?.chat || "").trim())
            .filter(Boolean),
    );
    return names.size > 1;
}

export function clearRequestLog() {
    entries = [];
    persist();
}

function pad(value) {
    return String(value).padStart(2, "0");
}

/**
 * 一条请求的时间。跨天时带 MM-DD，否则只给时分秒——
 * 同一份日志里混着昨天和今天的记录时，光看 01:44 排不出先后。
 */
export function formatRequestTime(ms, { withDate = false } = {}) {
    const date = new Date(Number(ms));
    if (!Number.isFinite(date.getTime()))
        return withDate ? "--/-- --:--:--" : "--:--:--";
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    return withDate
        ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
        : time;
}

function dayKey(ms) {
    const date = new Date(Number(ms));
    if (!Number.isFinite(date.getTime())) return "invalid";
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** 给"复制"按钮用的纯文本，行数 ≤ 8，粘给谁都好读 */
export function formatRequestLog(source) {
    const list = Array.isArray(source) ? source : load();
    if (!list.length) return "";
    // 只有跨天才加日期，同一天加日期只是噪声
    const withDate = new Set(list.map((item) => dayKey(item.t))).size > 1;
    // 只有混了不同聊天才标名字，同一个聊天每行重复只是噪声
    const withChat = hasMultipleChats(list);
    return list
        .map((item) => {
            const state = item.ok
                ? "ok"
                : `失败${item.code ? ` ${item.code}` : ""}`;
            const parts = [
                formatRequestTime(item.t, { withDate }),
                requestKindLabel(item.kind),
                `${(item.ms / 1000).toFixed(1)}s`,
            ];
            if (Number(item.attempt) > 1) parts.push("重试");
            if (item.model) parts.push(item.model);
            if (item.promptChars) parts.push(`入 ${item.promptChars} 字`);
            if (item.replyChars) parts.push(`出 ${item.replyChars} 字`);
            parts.push(state);
            if (!item.ok && item.message) parts.push(item.message);
            if (withChat && item.chat) parts.push(item.chat);
            return parts.join(" · ");
        })
        .join("\n");
}