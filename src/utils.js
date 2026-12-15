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

// toast 语义色：深色底用亮一档，浅色底用压深一档，两种背景下都够对比。
// error 这一对跟面板里的 --sev 对齐（深色 #f08a84 / 浅色 #b8443f）：
// 弹窗和面板同时出现时，两处红不能是两个红。
const TOAST_ACCENT = {
    info: { dark: "#3b82f6", light: "#2563eb" },
    warning: { dark: "#f59e0b", light: "#d97706" },
    error: { dark: "#f08a84", light: "#b8443f" },
    success: { dark: "#22c55e", light: "#16a34a" },
};

function toastPalette(type) {
    if (type === "warning" || type === "error" || type === "success") {
        return type;
    }
    return "info";
}

/**
 * 提示条跟随面板主题。
 *
 * panel 在 applyTheme() 里把当前配色（已解析成实色）塞进来——不从 DOM 读
 * `--cc-*`，因为那几个变量只写在 dialog 元素上，而 toast 平时挂在 body，
 * 继承不到；苹果糖这类插件自定义主题也不在酒馆的 `--SmartTheme*` 里。
 * 没塞过（面板还没挂载）时退回下面那组固定色，保证首屏的提示条也有底色。
 */
let toastTheme = null;

/**
 * `auto` 主题（跟随酒馆）的两条特殊处理：
 * - raw 里留着原始的 `var(...)` 字符串，出提示条时现算一次——用户换酒馆主题
 *   不会触发 memoir 的 applyTheme，只在挂载时算一次的话颜色会一直停在旧主题；
 * - 算出来的颜色可能带 alpha（主题色可自定义），渐变叠在聊天背景上会半透明，
 *   所以底板另给一层实色，渐变只作为 background-image 压在上面。
 */
export function setToastTheme(palette) {
    if (!palette || !palette.bg) {
        toastTheme = null;
        return;
    }
    toastTheme = {
        bg: palette.bg,
        surface: palette.surface || palette.bg,
        border: palette.border || "",
        text: palette.text || "",
        auto: palette.auto === true,
        raw: palette.raw && typeof palette.raw === "object" ? palette.raw : null,
    };
}

/** 拉一个离屏探针，让浏览器把 `var(...)` 算成实色；失败就返回原值 */
function probeColor(value) {
    if (!value || !String(value).includes("var(")) return value;
    const doc = globalThis.document;
    if (!doc?.createElement || !doc.body || !globalThis.getComputedStyle) {
        return value;
    }
    const probe = doc.createElement("span");
    probe.style.cssText = `position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;pointer-events:none;color:${value}`;
    doc.body.appendChild(probe);
    const resolved = globalThis.getComputedStyle(probe)?.color || "";
    probe.remove();
    return resolved || value;
}

/** 当前生效的配色：auto 每次现算，其余直接用 panel 塞进来的字面量 */
function activeToastTheme() {
    if (!toastTheme) return null;
    if (!toastTheme.auto || !toastTheme.raw) return toastTheme;
    return {
        ...toastTheme,
        bg: probeColor(toastTheme.raw.bg),
        surface: probeColor(toastTheme.raw.surface || toastTheme.raw.bg),
        border: probeColor(toastTheme.raw.border || ""),
        text: probeColor(toastTheme.raw.text || ""),
    };
}

/** 底色偏浅的判定阈值；`isTavernDarkTheme()` 判的是正文色，两者刻意分开 */
const LIGHT_BG_LUMINANCE = 0.6;

/**
 * 底色算浅还是深：有主题就按实际亮度算，没有才沿用酒馆的深浅判断。
 *
 * 不能只看酒馆主题：面板选苹果糖（浅）时酒馆可能还是深色，两者不一致时
 * 语义色会挑错一档——深色档的红压在奶白底上发灰。
 */
function toastLightBackground(dark) {
    const palette = activeToastTheme();
    const luminance = palette ? colorLuminance(palette.bg) : null;
    if (luminance !== null) return luminance > LIGHT_BG_LUMINANCE;
    return !dark;
}

/** 按当前底色挑语义色，调用方不用再自己拼 dark / light */
export function toastAccentFor(type) {
    const set = TOAST_ACCENT[toastPalette(type)];
    return toastLightBackground(isTavernDarkTheme()) ? set.light : set.dark;
}

/**
 * 爪印：语义色的实心爪，尺寸由调用方给。
 *
 * 以前它是一枚 42px 的水印，单独占卡片右端一格。现在改成塞进 17% 圆底里的
 * 小图标（丙方案）——同样一块面积，圆底把「红 / 绿 / 橙 / 蓝」摊开成一整块，
 * 比一根 4.5px 竖条更容易一眼认出是成功还是失败，也不再需要为短句预留宽度。
 */
function pawSvg(accent, size) {
    return `<svg viewBox="0 0 48 48" aria-hidden="true" style="width:${size}px;height:${size}px;display:block;pointer-events:none"><path d="M24 45 C15.5 45 8 38.6 8 31.2 C8 25.6 11.6 22.2 16.2 22.2 C18.8 22.2 21.4 23.4 24 25.6 C26.6 23.4 29.2 22.2 31.8 22.2 C36.4 22.2 40 25.6 40 31.2 C40 38.6 32.5 45 24 45 Z" fill="${accent}" opacity=".95"></path><circle cx="7.6" cy="17.2" r="4.1" fill="${accent}" opacity=".88"></circle><circle cx="17.6" cy="10.2" r="4.7" fill="${accent}" opacity=".88"></circle><circle cx="30.4" cy="10.2" r="4.7" fill="${accent}" opacity=".88"></circle><circle cx="40.4" cy="17.2" r="4.1" fill="${accent}" opacity=".88"></circle></svg>`;
}

/**
 * 给十六进制色加透明度。
 *
 * 不用 `color-mix()`：那要求 iOS 16.2+，旧机器上会整块变透明，只剩一个孤零零的爪。
 * 这里手算 rgba，所有内核都能吃。
 */
function withAlpha(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * 提示条外壳：一句话的 notify 与带标题的 notifyDetail 共用这一套，
 * 连左边的圆底爪也由这里产出——两边各写一份，迟早改一处忘一处。
 *
 * 尺寸分两档，为的是「手机和电脑看起来是同一个东西」：
 * - compact（单行短提示）：手机圆 22 / 桌面圆 24，配 9px 上下内边距，
 *   整条高度与换版前基本一致（换版前手机约 40px、桌面约 43px）；
 * - 双行（带标题）：手机 26 / 桌面 28，手机上比桌面小一档，窄屏才不显笨。
 *
 * 底色用实色而不是毛玻璃：毛玻璃在任何背景上都会被拉成同一个灰调，
 * 深色主题里跟正文分不开。实色的任务是把卡片从背景里抬起来，深浅两边
 * 靠同一个方向——深色底上比背景亮，浅色底上比背景暗。
 * pointer-events 和各处交互留给调用方自己加，这里只管长相。
 */
export function toastShell({
    dark = true,
    isMobile = false,
    accent = TOAST_ACCENT.info.dark,
    compact = false,
    leadAlign = "center",
} = {}) {
    const fontSize = isMobile ? 12 : 13;
    const circle = compact ? (isMobile ? 22 : 24) : isMobile ? 26 : 28;
    const paw = compact ? (isMobile ? 13 : 14) : isMobile ? 15 : 16;
    const padding = compact
        ? "9px 13px"
        : isMobile
          ? "10px 14px 10px 12px"
          : "11px 16px 11px 14px";
    const radius = isMobile ? 10 : 12;
    const maxWidth = isMobile ? "calc(100vw - 28px)" : "380px";
    // 两端同一个值：手机上要让开状态栏与酒馆顶栏，桌面留同样的呼吸位，
    // 截图对比时不会一个贴顶、一个悬空。
    const top = 56;
    // 底色两档：面板主题在就取面板那套（surface→bg 渐变 + 主题描边），
    // 不在就用这组固定的暖白 / 深蓝——固定档的浅色也必须是暖的，
    // 原来那支冷蓝白（226,235,246）压在糖果主题的暖粉上会发灰，像蒙了脏。
    const light = toastLightBackground(dark);
    const palette = activeToastTheme();
    const themed = palette?.bg;
    // 底板一律给实色，主题渐变作为 background-image 叠在上面：
    // 主题色是用户可自定义的，万一带 alpha（例如 rgba(23,23,23,.72)），
    // 单用一根渐变会让整条半透明、把聊天正文透上来。
    const solidBase = themed
        ? light
            ? "#fffdfb"
            : "#182028"
        : light
          ? "#fdf9f8"
          : "#273240";
    const backgroundImage = themed
        ? `linear-gradient(180deg, ${palette.surface} 0%, ${palette.bg} 100%)`
        : "none";
    const color = (themed && palette.text) || (light ? "#3a2e30" : "#eef2f7");
    const borderColor =
        (themed && palette.border) ||
        (light ? "rgba(170, 135, 140, 0.40)" : "rgba(255, 255, 255, 0.12)");
    const shadow = light
        ? "0 10px 22px rgba(60, 40, 45, 0.16)"
        : "0 12px 30px rgba(0, 0, 0, 0.46)";
    const style = `
        position: fixed;
        top: calc(env(safe-area-inset-top, 0px) + ${top}px);
        left: 50%;
        transform: translateX(-50%);
        /* 必须显式 max-content：只写 left:50% 时，shrink-to-fit 的可用宽度
           只剩半个屏，长一点的失败文案会被挤成四五行窄条。 */
        width: max-content;
        max-width: ${maxWidth};
        z-index: 2147483647 !important;
        display: flex;
        align-items: flex-start;
        gap: ${compact ? 8 : 9}px;
        background-color: ${solidBase};
        background-image: ${backgroundImage};
        color: ${color};
        padding: ${padding};
        border-radius: ${radius}px;
        border: 1px solid ${borderColor};
        box-shadow: ${shadow};
        font-family: inherit;
        font-size: ${fontSize}px;
        line-height: 1.5;
        text-align: left;
        overflow: hidden;
        transition: opacity 0.4s;
    `;
    // 常驻条底下还有「查看」按钮，圆跟整块垂直居中会显低，那边传 flex-start。
    const lead = `<span aria-hidden="true" style="position:relative;z-index:2;flex:0 0 ${circle}px;width:${circle}px;height:${circle}px;align-self:${leadAlign};border-radius:999px;display:flex;align-items:center;justify-content:center;background:${withAlpha(accent, 0.17)}">${pawSvg(accent, paw)}</span>`;
    return { style, lead };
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

/**
 * 把「酒馆反向代理预设」和「API 钥匙库」并成一个平铺列表。
 *
 * 两边不是同一份数据：酒馆的预设存在 settings.json 的 proxies 里，钥匙库的完整
 * 库在 extension_settings.apiVault.profiles 里，只有挂了 proxyRef 的那几条才被
 * 它写进 proxies。合并时以酒馆的在前（那是真正在用的），钥匙库的补在后面。
 *
 * 去重按「地址 + 密钥」同时相同，只留先出现的那条：同一个站点配两把不同的 key
 * 是两条，不能合并；而钥匙库写进 proxies 的那几条会被读到两次，必须并成一条。
 *
 * 钥匙库里没有地址的条目不列（memoir 拼不出请求），只计数，交给上层提示。
 */
export function mergeProxySources({
    proxies = [],
    vaultProfiles = [],
    vaultSuffix = " (vault)",
} = {}) {
    const items = [];
    const seen = new Set();
    const stats = { proxy: 0, vault: 0, skipped: 0 };

    const normalizeUrl = (url) =>
        String(url || "")
            .trim()
            .toLowerCase()
            .replace(/\/+$/, "");
    const identity = (url, key) => `${normalizeUrl(url)}\n${String(key || "").trim()}`;
    const push = (item) => {
        const id = identity(item.url, item.key);
        if (seen.has(id)) {
            return false;
        }
        seen.add(id);
        items.push(item);
        return true;
    };

    for (const { proxy, index } of filterStProxies(proxies)) {
        const url = String(proxy?.url || "").trim();
        const key = String(proxy?.password || "").trim();
        const name = String(proxy?.name || "").trim() || url || `#${index + 1}`;
        const added = push({
            value: `p:${index}`,
            source: "proxy",
            name,
            url,
            key,
            model: String(proxy?.model || "").trim(),
        });
        if (added) {
            stats.proxy += 1;
        }
    }

    for (const profile of Array.isArray(vaultProfiles) ? vaultProfiles : []) {
        const id = String(profile?.id || "").trim();
        const url = String(profile?.url || "").trim();
        if (!id || !url) {
            stats.skipped += 1;
            continue;
        }
        const added = push({
            value: `v:${id}`,
            source: "vault",
            name: String(profile?.name || "").trim() || url,
            url,
            key: String(profile?.key || "").trim(),
            model: String(profile?.model || "").trim(),
        });
        if (added) {
            stats.vault += 1;
        }
    }

    // 只有真撞名才加后缀，列表默认保持干净。撞名后再撞就补序号。
    const used = new Set();
    for (const item of items) {
        let label = item.name;
        if (used.has(label) && item.source === "vault") {
            let round = 0;
            do {
                round += 1;
                label = `${item.name}${vaultSuffix}${round > 1 ? ` (${round})` : ""}`;
            } while (used.has(label));
        }
        used.add(label);
        item.label = label;
    }

    return { items, stats, total: items.length };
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
    const accent = toastAccentFor(type);
    // 手机端单独一套尺寸：15px 在窄屏上太大，内边距也会把短句撑成胖块
    const isMobile =
        globalThis.matchMedia?.("(max-width: 720px)")?.matches ?? false;

    const shell = toastShell({ dark, isMobile, accent, compact: true });
    toast.style.cssText = `${shell.style} pointer-events: none;`;
    // 圆底爪代替了原来的 4.5px 左侧竖条：同一个语义色，面积更大更好认
    toast.innerHTML = `${shell.lead}<span style="position:relative;z-index:2;flex:1;min-width:0">${message}</span>`;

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
    const accent = toastAccentFor(type);

    const isMobile =
        globalThis.matchMedia?.("(max-width: 720px)")?.matches ?? false;

    // 常驻条（timeout 0）底下还有「查看」「关闭」，圆跟整块居中会显低，
    // 让它贴顶对齐；一次性的状态条居中最自然。
    const shell = toastShell({
        dark,
        isMobile,
        accent,
        compact: false,
        leadAlign: Number(timeout) > 0 ? "center" : "flex-start",
    });
    toast.style.cssText = `${shell.style} pointer-events: auto; cursor: pointer;`;

    const content = document.createElement("span");
    content.style.cssText = "position:relative;z-index:2;flex:1;min-width:0";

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
    // 圆底爪对常驻条同样保留：少了它，左边会空一块，像缺了图标
    toast.insertAdjacentHTML("afterbegin", shell.lead);
    toast.appendChild(content);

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
