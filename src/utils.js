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

// toast 语义色：深色底用亮一档，浅色底用压深一档，两种背景下都够对比
const TOAST_ACCENT = {
    info: { dark: "#3b82f6", light: "#2563eb" },
    warning: { dark: "#f59e0b", light: "#d97706" },
    error: { dark: "#ef4444", light: "#dc2626" },
    success: { dark: "#22c55e", light: "#16a34a" },
};

function toastPalette(type) {
    if (type === "warning" || type === "error" || type === "success") {
        return type;
    }
    return "info";
}

/**
 * 提示条进场脉冲：铺一层纯色，只动画它的 opacity，0.8 秒淡到透明后自删。
 *
 * 用真实元素而不是伪元素，是为了颜色走内联（不依赖 CSS 变量在 keyframes 里取值）；
 * 只动 opacity 是为了走合成器，不触发父级 backdrop-filter 重新模糊。
 * 动画一结束就把节点移除，合成层不留在页面上；开了「减少动态效果」时没有
 * animationend 事件，靠定时器兜底清掉。
 */
function mountToastWash(toast, accent, dark) {
    if (!toast || !accent) return;
    const wash = document.createElement("span");
    wash.className = `memoir-toast-wash ${dark ? "cc-wash-strong" : "cc-wash-soft"}`;
    wash.style.background = accent;
    wash.addEventListener("animationend", () => wash.remove(), { once: true });
    toast.insertBefore(wash, toast.firstChild);
    setTimeout(() => wash.remove(), 1400);
}

/**
 * 过滤 SillyTavern 的 proxies 列表：第一项恒为 { name: "None", url: "" } 占位，
 * 还有可能混进空项。返回 [{ proxy, index }]，index 保留原始位置供回填使用。
 */
export function filterStProxies(proxies) {
    return (Array.isArray(proxies) ? proxies : [])
        .map((proxy, index) => ({ proxy, index }))
        .filter(({ proxy }) => {
            const name = String(proxy?.name || "").trim();
            const url = String(proxy?.url || "").trim();
            if (!name && !url) {
                return false;
            }
            return name.toLowerCase() !== "none";
        });
}

/** 从 #hex / rgb() / rgba() 里取感知亮度（0-1），解析不出来返回 null */
export function colorLuminance(raw) {
    const text = String(raw || "").trim();
    if (!text) {
        return null;
    }
    const hex = text.match(/^#([0-9a-f]{3,8})$/i);
    if (hex) {
        let value = hex[1];
        if (value.length === 3) {
            value = value
                .split("")
                .map((ch) => ch + ch)
                .join("");
        }
        if (value.length >= 6) {
            const r = Number.parseInt(value.slice(0, 2), 16);
            const g = Number.parseInt(value.slice(2, 4), 16);
            const b = Number.parseInt(value.slice(4, 6), 16);
            if ([r, g, b].every((n) => Number.isFinite(n))) {
                return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            }
        }
        return null;
    }
    const rgb = text.match(/rgba?\(([^)]+)\)/i);
    if (rgb) {
        const parts = rgb[1]
            .split(/[\s,/]+/)
            .map((item) => Number.parseFloat(item))
            .filter((n) => Number.isFinite(n));
        if (parts.length >= 3) {
            const [r, g, b] = parts;
            return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        }
    }
    return null;
}

/** 酒馆当前是深色还是浅色主题：正文色偏亮说明是深色主题 */
export function isTavernDarkTheme() {
    try {
        const styles = globalThis.getComputedStyle?.(document.documentElement);
        const bodyColor = styles?.getPropertyValue?.("--SmartThemeBodyColor");
        const luminance = colorLuminance(bodyColor);
        if (luminance !== null) {
            return luminance > 0.55;
        }
    } catch {
        // 读不到主题变量就按酒馆默认的深色走
    }
    return true;
}

/**
 * Show a toast notification via SillyTavern's toastr.
 */
export function notify(type, message) {
    // 兼容原有的调用，但用我们自己的高定 DOM
    const toast = document.createElement("div");
    toast.className = "memoir-custom-toast";

    const dark = isTavernDarkTheme();
    const accentKey = toastPalette(type);
    const accent = dark ? TOAST_ACCENT[accentKey].dark : TOAST_ACCENT[accentKey].light;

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
        background: ${dark ? "rgba(24, 26, 32, 0.94)" : "rgba(255, 255, 255, 0.97)"};
        color: ${dark ? "#f2f4f8" : "#1f2328"};
        padding: ${padding};
        border-radius: ${radius}px;
        border: 1px solid ${dark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.08)"};
        box-shadow: ${dark ? "0 8px 24px rgba(0, 0, 0, 0.32)" : "0 8px 24px rgba(0, 0, 0, 0.12)"};
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        font-family: inherit;
        font-size: ${fontSize}px;
        line-height: 1.5;
        text-align: left;
        max-width: ${maxWidth};
        pointer-events: none;
        overflow: hidden;
        transition: opacity 0.4s;
    `;
    // 左侧色条代替整块底色，长文案也不会糊成一片
    toast.innerHTML = `<span style="position:relative;z-index:1;flex:0 0 3px;border-radius:2px;background:${accent}"></span><span style="position:relative;z-index:1;flex:1;min-width:0">${message}</span>`;
    mountToastWash(toast, accent, dark);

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
 * 带标题的两行提示条：和 notify() 同一套外观（毛玻璃 + 左侧色条 + 深浅自适应），
 * 多一行小标题，供「总结进行中 / 成功 / 失败」这类需要说明状态的场景使用。
 *
 * 返回 { element, close }，element 上带 data-toast-title / data-toast-body 便于改写文案。
 */
export function notifyDetail({
    type = "info",
    title = "",
    message = "",
    timeout = 4000,
} = {}) {
    // 自动化可能在无界面/测试环境里跑，提示条渲染不出来也不能把主流程带崩。
    const probe =
        typeof document !== "undefined" &&
        typeof document.createElement === "function"
            ? document.createElement("div")
            : null;
    if (!probe || !probe.style || !probe.dataset) {
        return { element: null, close() {} };
    }

    const toast = document.createElement("div");
    toast.className = "memoir-custom-toast";

    const dark = isTavernDarkTheme();
    const accentKey = toastPalette(type);
    const accent = dark ? TOAST_ACCENT[accentKey].dark : TOAST_ACCENT[accentKey].light;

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
        background: ${dark ? "rgba(24, 26, 32, 0.94)" : "rgba(255, 255, 255, 0.97)"};
        color: ${dark ? "#f2f4f8" : "#1f2328"};
        padding: ${padding};
        border-radius: ${radius}px;
        border: 1px solid ${dark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.08)"};
        box-shadow: ${dark ? "0 8px 24px rgba(0, 0, 0, 0.32)" : "0 8px 24px rgba(0, 0, 0, 0.12)"};
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        font-family: inherit;
        font-size: ${fontSize}px;
        line-height: 1.5;
        text-align: left;
        max-width: ${maxWidth};
        pointer-events: auto;
        cursor: pointer;
        overflow: hidden;
        transition: opacity 0.4s;
    `;

    const bar = document.createElement("span");
    bar.style.cssText = `position:relative;z-index:1;flex:0 0 3px;border-radius:2px;background:${accent}`;

    const content = document.createElement("span");
    content.style.cssText = "position:relative;z-index:1;flex:1;min-width:0";

    const heading = document.createElement("strong");
    heading.dataset.toastTitle = "1";
    heading.style.cssText =
        "display:block;font-size:.92em;font-weight:600;opacity:.68;margin-bottom:2px";
    heading.textContent = title;
    heading.hidden = !title;

    const body = document.createElement("span");
    body.dataset.toastBody = "1";
    body.style.cssText = "display:block;word-break:break-word";
    body.textContent = message;

    content.append(heading, body);
    toast.append(bar, content);
    // 常驻条（timeout 0）不脉冲：它一直挂在屏幕上，没有「刚出现」这回事，
    // 多发一层合成层只是白费电。
    if (Number(timeout) > 0) mountToastWash(toast, accent, dark);

    // 面板开着时挂进 dialog，否则会被遮罩盖住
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

    let remaining = Number(timeout) || 0;
    let startedAt = Date.now();
    let timer = null;
    const close = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        toast.style.opacity = "0";
        setTimeout(() => toast.remove(), 420);
    };
    const start = () => {
        if (!remaining) return;
        startedAt = Date.now();
        timer = setTimeout(close, remaining);
    };
    const pause = () => {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
        remaining -= Date.now() - startedAt;
        if (remaining < 0) remaining = 0;
    };

    toast.addEventListener("mouseenter", pause);
    toast.addEventListener("mouseleave", () => {
        if (remaining > 0) start();
    });
    start();

    return { element: toast, close };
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
