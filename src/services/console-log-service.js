/**
 * 控制台缓冲：把 console 输出和未捕获异常留在页面里，手机上也能复制出来。
 *
 * 只留 200 条，环形覆盖，正文截到 300 字符；不逐条写 localStorage
 * （一次总结能刷两百行，逐条同步写盘才是会卡的地方）。
 * 只有 error 级和异常另外存 20 条，500 毫秒合并写一次，刷新后还能看到上次崩在哪。
 *
 * 缓冲挂在 globalThis 上而不是模块变量里：酒馆热重载会重新执行入口文件，
 * 模块级的缓冲会变成孤儿，旧包装函数继续往里写、新模块永远读不到。
 */

const BUCKET = "__memoirConsoleLog";
const STORAGE_KEY = "memoir:consoleLog:v1";

export const CONSOLE_MAX = 200;
export const ERROR_PERSIST_MAX = 20;
/**
 * 自己的痕迹单独留一份，不跟别人抢那 200 格。
 *
 * 主缓冲是共用的：别的扩展每秒能刷两行，200 条只够一百秒。真机上就发生过
 * 「该跑没跑」去查日志时，Memoir 自己的 judge / check 一行不剩，全被别人的
 * DOM 日志挤出去了——排查时最需要的恰恰是这段被挤掉的。
 *
 * 所以另开一个只收【Memoir】打点和自家错误的环形（MINE_MAX 条，约十分钟），
 * 主缓冲照旧 200 条不动：`all` 视图仍是原始时间线，"仅插件与错误"则合并两边。
 */
export const MINE_MAX = 120;
const TEXT_MAX = 300;

const LEVEL_TAG = { error: "E", warn: "W", info: "I", debug: "D", log: "L" };

function bucket() {
    const g = globalThis;
    if (!g[BUCKET]) {
        g[BUCKET] = {
            buf: [],
            start: 0,
            // 自家条目的第二份（只收【Memoir】与自家错误），见 MINE_MAX
            mine: [],
            mineStart: 0,
            captured: false,
            listeners: false,
            persistTimer: null,
            restored: false,
        };
    }
    return g[BUCKET];
}

function storage() {
    try {
        return globalThis.localStorage || null;
    } catch {
        return null;
    }
}

function clip(text) {
    const value = String(text ?? "").replace(/\s+/g, " ").trim();
    return value.length > TEXT_MAX ? `${value.slice(0, TEXT_MAX)}…` : value;
}

/**
 * 错误对象要单独摊开：message / stack 都是不可枚举属性，
 * 走 JSON.stringify 只会得到 `{}`，等于什么都没记。
 * 栈只取前 2 行，每条压到 120 字，整行控制在 300 字以内。
 */
function isErrorLike(value) {
    if (!value || typeof value !== "object") return false;
    try {
        const tag = Object.prototype.toString.call(value);
        return tag === "[object Error]" || tag === "[object DOMException]";
    } catch {
        return false;
    }
}

function describeError(error) {
    let name = "Error";
    let message = "";
    try {
        name = String(error.name || "Error");
        message = String(error.message ?? "").trim();
    } catch {
        return `${name}: [unreadable]`;
    }
    const head = message ? `${name}: ${message}` : name;
    let stack = "";
    try {
        stack = typeof error.stack === "string" ? error.stack : "";
    } catch {
        stack = "";
    }
    if (!stack) return head.slice(0, TEXT_MAX);
    const frames = stack
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        // 首行通常是 "Name: message"，前面已经输出了
        .filter((line) => !line.startsWith(head) && line !== name)
        .slice(0, 2)
        .map((line) => (line.length > 120 ? `${line.slice(0, 120)}…` : line));
    return frames.length ? `${head} | ${frames.join(" | ")}` : head;
}

/** 把任意一个 console 参数变成一行可读文本，循环引用不炸 */
export function describe(value) {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    const type = typeof value;
    if (type === "string") return value;
    if (type === "number" || type === "boolean" || type === "bigint")
        return String(value);
    if (type === "function") return `[function ${value.name || "anonymous"}]`;
    if (type === "symbol") return value.toString();
    // 放在 JSON 之前：错误对象没必要白跑一次序列化
    if (isErrorLike(value)) return describeError(value);
    try {
        const seen = new WeakSet();
        const text = JSON.stringify(value, (key, item) => {
            if (typeof item === "object" && item !== null) {
                if (seen.has(item)) return "[circular]";
                seen.add(item);
            }
            if (typeof item === "bigint") return String(item);
            if (typeof item === "function")
                return `[function ${item.name || "anonymous"}]`;
            if (typeof item === "undefined") return "[undefined]";
            return item;
        });
        if (text === undefined) return String(value);
        return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text;
    } catch {
        try {
            return String(value);
        } catch {
            return "[unserializable]";
        }
    }
}

/** 默认档要看的：我们自己的打点、所有错误、两个全局异常 */
export function isImportant(entry) {
    if (!entry) return false;
    if (entry.level === "error") return true;
    if (entry.source === "error" || entry.source === "rejection") return true;
    return String(entry.text || "").startsWith("【Memoir】");
}

function persistErrors() {
    const state = bucket();
    try {
        // 只落自家条目：带【Memoir】前缀的，或者两个全局异常钩子抓到的。
        // 别的扩展 console.error 出来的东西（比如外面常见的 `Error: {}`）
        // 落盘只会在每次刷新后回来占配额，还查不到任何信息。
        const keepMine = (item) =>
            item.source === "error" ||
            item.source === "rejection" ||
            String(item.text || "").startsWith("【Memoir】");
        const errors = snapshot().filter(keepMine).slice(-ERROR_PERSIST_MAX);
        storage()?.setItem(STORAGE_KEY, JSON.stringify(errors));
    } catch {
        /* 存不下就只留内存 */
    }
    state.persistTimer = null;
}

function schedulePersist() {
    const state = bucket();
    if (state.persistTimer != null) return;
    const later = () => {
        // 没有定时器的环境（测试）直接写
        persistErrors();
    };
    try {
        state.persistTimer = setTimeout(later, 500);
        if (state.persistTimer && typeof state.persistTimer.unref === "function")
            state.persistTimer.unref();
    } catch {
        later();
    }
}

function snapshot() {
    const state = bucket();
    const buf = state.buf;
    if (buf.length < CONSOLE_MAX) return buf.slice();
    return buf.slice(state.start).concat(buf.slice(0, state.start));
}

/** 自家那份环形的快照，按旧到新；满了同样从 mineStart 处绕回去 */
function snapshotMine() {
    const state = bucket();
    if (!Array.isArray(state.mine)) state.mine = [];
    const list = state.mine;
    if (list.length < MINE_MAX) return list.slice();
    const start = Number(state.mineStart) || 0;
    return list.slice(start).concat(list.slice(0, start));
}

/** 只被 pushConsoleEntry 调用：进了主缓冲的自家条目，再进一份自家的环形 */
function pushMine(entry) {
    const state = bucket();
    if (!Array.isArray(state.mine)) state.mine = [];
    if (state.mine.length < MINE_MAX) {
        state.mine.push(entry);
        return;
    }
    const start = Number(state.mineStart) || 0;
    state.mine[start] = entry;
    state.mineStart = (start + 1) % MINE_MAX;
}

function restore() {
    const state = bucket();
    if (state.restored) return;
    state.restored = true;
    try {
        const raw = storage()?.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!Array.isArray(parsed) || !parsed.length) return;
        const older = parsed
            .filter((item) => item && typeof item === "object")
            .slice(-ERROR_PERSIST_MAX)
            .map((item) => ({
                t: Number(item.t) || 0,
                level: String(item.level || "error"),
                text: clip(item.text),
                source: String(item.source || "console"),
            }));
        // 刷新的新内容从头开始，恢复的旧记录排在前面
        state.buf = older.slice();
        state.start = 0;
        // 恢复出来的全是我们自己的（落盘前已按前缀筛过），自家的环形也跟着种一份，
        // 否则刷新一次就把上次崩在哪的上下文丢了
        state.mine = older.slice(-MINE_MAX);
        state.mineStart = 0;
    } catch {
        /* 读不出来就当没有 */
    }
}

/**
 * 记一条。
 * @param {{level?: string, text?: string, source?: string, at?: number}} input
 */
export function pushConsoleEntry(input = {}) {
    const state = bucket();
    restore();
    const entry = {
        t: Number(input.at) || Date.now(),
        level: LEVEL_TAG[input.level] ? input.level : "log",
        text: clip(input.text),
        source: String(input.source || "console"),
    };
    if (!entry.text) return null;
    if (state.buf.length < CONSOLE_MAX) {
        state.buf.push(entry);
    } else {
        state.buf[state.start] = entry;
        state.start = (state.start + 1) % CONSOLE_MAX;
    }
    // 自家条目在主缓冲里会被别人的高频日志挤出去，这份是"挤不掉"的备份
    if (isImportant(entry)) pushMine(entry);
    if (isImportant(entry)) schedulePersist();
    return entry;
}

/** 默认只给"看得到问题"的那部分；all 为真时原样全给 */
export function getConsoleLog({ all = false } = {}) {
    restore();
    const list = snapshot();
    if (all) return list.map((item) => ({ ...item }));
    // 主缓冲里现存的 + 自家环形里被挤掉的，按时间合并去重。
    // 同一个 entry 对象同时进两个环，用引用去重最省事，也不用额外算 key。
    const merged = new Set(snapshotMine());
    for (const item of list) {
        if (isImportant(item)) merged.add(item);
    }
    return [...merged]
        .sort((a, b) => Number(a.t) - Number(b.t))
        .map((item) => ({ ...item }));
}

export function consoleStats() {
    restore();
    const list = snapshot();
    return {
        total: list.length,
        // 自家条目的存活数：和 total 一起看，才知道"是不是被挤掉了"
        mine: snapshotMine().length,
        errors: list.filter((item) => item.level === "error").length,
    };
}

export function clearConsoleLog() {
    const state = bucket();
    state.buf = [];
    state.start = 0;
    state.mine = [];
    state.mineStart = 0;
    state.restored = true;
    if (state.persistTimer != null) {
        try {
            clearTimeout(state.persistTimer);
        } catch {
            /* 忽略 */
        }
        state.persistTimer = null;
    }
    try {
        storage()?.removeItem(STORAGE_KEY);
    } catch {
        /* 忽略 */
    }
}

function pad(value, width = 2) {
    return String(value).padStart(width, "0");
}

export function formatConsoleTime(ms) {
    const date = new Date(ms);
    if (!Number.isFinite(date.getTime())) return "--:--:--.---";
    return (
        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
        `.${pad(date.getMilliseconds(), 3)}`
    );
}

/** 复制用：每行「时间 级别 正文」 */
export function formatConsoleLog({ all = false } = {}) {
    return getConsoleLog({ all })
        .map(
            (item) =>
                `${formatConsoleTime(item.t)} ${LEVEL_TAG[item.level] || "L"} ${item.text}`,
        )
        .join("\n");
}

/**
 * 渲染用的折叠：把「连续相邻且级别与正文都一样」的条目并成一条。
 *
 * 只给界面看，缓冲里那 200 条一条都不动——复制诊断拿到的仍是逐条原文，
 * 发出去的是证据，不能是摘要。
 *
 * 三条边界：
 * - 只在相邻条目之间合，中间插了别的行就断开（交错顺序本身是信息）；
 * - 级别不同不合（否则 warn 行会被染成 log 的灰色）；
 * - 首末时间取组内最小/最大，不依赖数组顺序（渲染时整份要反向）。
 *
 * @param {Array<{t:number, level:string, text:string}>} list 按时间升序的条目
 * @returns {Array<{t:number, last:number, level:string, text:string, count:number}>}
 */
export function groupConsoleEntries(list = []) {
    const groups = [];
    let current = null;
    for (const item of Array.isArray(list) ? list : []) {
        if (!item) continue;
        const t = Number(item.t) || 0;
        const level = String(item.level || "log");
        const text = String(item.text ?? "");
        if (
            current &&
            current.level === level &&
            current.text === text
        ) {
            current.count += 1;
            if (t < current.t) current.t = t;
            if (t > current.last) current.last = t;
            continue;
        }
        current = { t, last: t, level, text, count: 1 };
        groups.push(current);
    }
    return groups;
}

/**
 * 拼成一段能直接发给别人的诊断文本。请求那一段由调用方算好传进来，
 * 这里不 import 请求日志，避免两个服务互相依赖。
 */
export function formatDiagnostics({
    version = "",
    header = "",
    chat = "",
    stateText = "",
    requestText = "",
    requestLimit = 0,
    all = false,
} = {}) {
    const stats = consoleStats();
    const shown = getConsoleLog({ all }).length;
    const lines = [];
    // 第一行带聊天名：诊断发出去以后，对方第一眼就知道是哪份存档
    if (version) lines.push(`memoir ${version}${chat ? ` · ${chat}` : ""}`);
    if (header) lines.push(header);
    // 状态快照排在请求之前：它是"当时机器怎么想的"，比事后那几条请求更能定性
    if (stateText) {
        lines.push("—— 状态 ——");
        lines.push(stateText);
    }
    // 条数由调用方传（它才知道请求日志的容量），这里不 import 请求日志，
    // 避免两个服务互相依赖。
    lines.push(requestLimit > 0 ? `—— 请求（最近 ${requestLimit} 次）——` : "—— 请求 ——");
    lines.push(requestText || "（还没有记录）");
    lines.push(
        `—— 控制台（显示 ${shown} 条 / 共 ${stats.total} 条 · 本插件 ${
            stats.mine
        } 条 · ${all ? "全部原文" : "仅插件与错误"} · 其中 ${
            stats.errors
        } 条错误）——`,
    );
    lines.push(formatConsoleLog({ all }) || "（没有记录）");
    return lines.join("\n");
}

/**
 * 装钩子。重复调用（热重载）不会重复包装：标记挂在 console 和 globalThis 上，
 * 旧包装写入的正是同一个全局缓冲，所以新模块照样读得到。
 */
export function installConsoleCapture() {
    const state = bucket();
    const target = globalThis.console;
    if (!target) return false;
    if (target.__memoirCaptured || state.captured) {
        state.captured = true;
        return false;
    }
    restore();
    state.captured = true;
    for (const level of ["log", "info", "warn", "error", "debug"]) {
        const original =
            typeof target[level] === "function" ? target[level] : null;
        if (!original) continue;
        target[level] = function memoirCapturedConsole(...args) {
            // 原函数先跑，酒馆自己的控制台输出不能因为我们而消失
            try {
                original.apply(this, args);
            } catch {
                /* 原生输出失败也不影响记录 */
            }
            try {
                pushConsoleEntry({
                    level,
                    text: args.map((item) => describe(item)).join(" "),
                    source: "console",
                });
            } catch {
                /* 日志绝不能让插件崩 */
            }
        };
        try {
            target[level].__memoirOriginal = original;
        } catch {
            /* 忽略 */
        }
    }
    try {
        target.__memoirCaptured = true;
    } catch {
        /* 忽略 */
    }
    if (!state.listeners && typeof globalThis.addEventListener === "function") {
        state.listeners = true;
        globalThis.addEventListener("error", (event) => {
            try {
                const message =
                    event?.message || event?.error?.message || "unknown error";
                const file = event?.filename
                    ? ` @${String(event.filename).split("/").pop()}:${event.lineno || 0}`
                    : "";
                pushConsoleEntry({
                    level: "error",
                    text: `window.onerror: ${message}${file}`,
                    source: "error",
                });
            } catch {
                /* 忽略 */
            }
        });
        globalThis.addEventListener("unhandledrejection", (event) => {
            try {
                pushConsoleEntry({
                    level: "error",
                    text: `unhandledrejection: ${describe(event?.reason)}`,
                    source: "rejection",
                });
            } catch {
                /* 忽略 */
            }
        });
    }
    return true;
}