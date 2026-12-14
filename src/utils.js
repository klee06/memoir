/**
 * Normalize an API base URL to a full chat/completions endpoint.
 * Handles trailing slashes, partial paths, and v1 prefix.
 */
export function normalizeChatCompletionsUrl(apiUrl) {
    let value = String(apiUrl || "").trim();
    if (!value) {
        return value;
    }

    if (!value.endsWith("/")) {
        value += "/";
    }

    if (value.endsWith("/chat/completions/")) {
        return value.replace(/\/$/, "");
    }

    if (value.includes("/chat/completions")) {
        return value;
    }

    if (value.endsWith("/v1/")) {
        return `${value}chat/completions`;
    }

    return `${value}v1/chat/completions`;
}

/**
 * 把用户填的各种写法还原成 API base（不带 /chat/completions）。
 * 经酒馆转发时，酒馆会自己在 base 后面拼 /chat/completions 和 /models，
 * 所以这里必须先把用户填的完整端点削掉，否则会变成 .../chat/completions/chat/completions。
 */
export function stripChatCompletionsSuffix(apiUrl) {
    return String(apiUrl || "")
        .trim()
        .replace(/\/+$/, "")
        .replace(/\/chat\/completions$/i, "")
        .replace(/\/completions$/i, "");
}

/**
 * 经酒馆转发时用的 API base。
 * 先用 normalize 把用户各种写法统一成 .../chat/completions，再削掉尾巴，
 * 这样 base 和原来直连的最终地址永远对齐，不会出现 /v1 漏补或重复拼接。
 */
export function toRelayBase(apiUrl) {
    return normalizeChatCompletionsUrl(apiUrl).replace(/\/chat\/completions$/i, "");
}

/**
 * 去掉模型正文开头重复的总结标题行。
 * 融合压缩或部分模型会把「【累计总结】(楼 x-y)」这类标题一起吐出来，
 * 而调用方已经按记录补了「【第N次总结】(楼 x-y)」，不去掉就会多出一行。
 */
export function stripSummaryHeaderLines(body) {
    const lines = String(body || "")
        .replace(/\r\n/g, "\n")
        .split("\n");
    let index = 0;
    while (index < lines.length && !lines[index].trim()) {
        index++;
    }
    while (
        index < lines.length &&
        /^【\s*(?:累计总结|融合总结|第\s*-?\d+\s*次总结)\s*】/.test(
            lines[index].trim(),
        )
    ) {
        index++;
    }
    while (index < lines.length && !lines[index].trim()) {
        index++;
    }
    return lines.slice(index).join("\n").trim();
}

/**
 * Show a toast notification via SillyTavern's toastr.
 */
export function notify(type, message) {
    // 兼容原有的调用，但用我们自己的高定 DOM
    const toast = document.createElement("div");
    toast.className = "memoir-custom-toast";

    // 根据类型设置颜色
    let bgColor = "#3b82f6"; // 默认蓝
    if (type === "warning") bgColor = "#f59e0b"; // 黄
    if (type === "error") bgColor = "#ef4444"; // 红
    if (type === "success") bgColor = "#22c55e"; // 绿

    // 手机端单独一套尺寸：15px 在窄屏上太大，内边距也会把短句撑成胖块
    const isMobile =
        globalThis.matchMedia?.("(max-width: 720px)")?.matches ?? false;
    const fontSize = isMobile ? 12 : 13;
    const padding = isMobile ? "9px 13px" : "10px 16px";
    const radius = isMobile ? 10 : 12;
    const maxWidth = isMobile ? "calc(100vw - 28px)" : "380px";
    const top = isMobile ? 10 : 18;

    toast.style.cssText = `
        position: fixed;
        top: calc(env(safe-area-inset-top, 0px) + ${top}px);
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647 !important;
        display: flex;
        align-items: stretch;
        gap: 8px;
        background: rgba(24, 26, 32, 0.94);
        color: #f2f4f8;
        padding: ${padding};
        border-radius: ${radius}px;
        border: 1px solid rgba(255, 255, 255, 0.08);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
        font-family: inherit;
        font-size: ${fontSize}px;
        line-height: 1.5;
        text-align: left;
        max-width: ${maxWidth};
        pointer-events: none;
        transition: opacity 0.4s;
    `;
    // 左侧色条代替整块底色，长文案也不会糊成一片
    toast.innerHTML = `<span style="flex:0 0 3px;border-radius:2px;background:${bgColor}"></span><span style="flex:1;min-width:0">${message}</span>`;

    // 挂载并强行置顶
    const dialog = document.getElementById("cc-overlay");
    if (dialog && dialog.open) {
        dialog.appendChild(toast);
        const onDialogClose = () => {
            dialog.removeEventListener("close", onDialogClose);
            if (toast.parentNode === dialog) document.body.appendChild(toast);
        };
        dialog.addEventListener("close", onDialogClose);
    } else {
        document.body.appendChild(toast);
    }

    // 自动消失逻辑
    setTimeout(() => {
        toast.style.opacity = "0";
        setTimeout(() => toast.remove(), 500);
    }, 4000);
}

/**
 * Simple debounce helper.
 */
export function debounce(fn, ms) {
    let timer = null;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), ms);
    };
}

/**
 * Normalize a numeric setting to a non-negative integer.
 */
export function normalizeNonNegativeInteger(value, fallback = 0) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) {
        return fallback;
    }
    return Math.floor(numeric);
}

/**
 * Clamp a numeric setting into a fixed range.
 */
export function clampNumber(value, min, max, fallback = min) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, numeric));
}

/**
 * Fetch available models from an OpenAI-compatible /v1/models endpoint.
 * transport = "relay" 时改由酒馆后端去拉，手机端不会再被 CORS 拦住。
 */
export async function fetchAvailableModels(apiUrl, apiKey, transport = "relay") {
    if (!String(apiUrl || "").trim()) {
        throw new Error("API URL is required.");
    }

    let data;
    if (transport !== "direct") {
        const { relayModelList } = await import("./services/providers/st-relay.js");
        data = await relayModelList({
            apiBase: toRelayBase(apiUrl),
            apiKey,
        });
    } else {
        let url = String(apiUrl || "").trim();
        if (!url.endsWith("/")) {
            url += "/";
        }
        if (url.endsWith("/v1/")) {
            url += "models";
        } else {
            url += "v1/models";
        }

        const headers = { "Content-Type": "application/json" };
        if (apiKey) {
            headers["Authorization"] = `Bearer ${apiKey}`;
        }

        const response = await fetch(url, { method: "GET", headers });
        if (!response.ok) {
            throw new Error(`${response.status}: ${await response.text()}`);
        }
        data = await response.json();
    }

    const models = [];

    if (data?.data && Array.isArray(data.data)) {
        for (const m of data.data) {
            if (m.id) {
                models.push(m.id);
            }
        }
    } else if (Array.isArray(data)) {
        for (const m of data) {
            if (typeof m === "string") {
                models.push(m);
            } else if (m.id) {
                models.push(m.id);
            }
        }
    }

    models.sort((a, b) => a.localeCompare(b));
    return models;
}
