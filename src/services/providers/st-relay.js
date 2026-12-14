/**
 * 经酒馆服务端转发请求。
 *
 * 为什么需要它：浏览器直连第三方 API 时，手机端（尤其是 Termux 里的浏览器壳）
 * 会被 CORS / 混合内容 / 证书链卡住，表现就是 "failed to fetch"——但站点其实是好的。
 * 酒馆自己就带着服务端，走 /api/backends/chat-completions/* 由后端发请求，
 * 浏览器只跟同源的酒馆说话，就不会有 CORS 问题。
 *
 * 这里只做"发请求 + 尽量解析 JSON"，具体业务语义交给调用方。
 */

const RELAY_GENERATE = "/api/backends/chat-completions/generate";
const RELAY_STATUS = "/api/backends/chat-completions/status";

/**
 * 取酒馆的请求头（含 CSRF 令牌）。
 *
 * 以前这里从 extensions.js 解构 getRequestHeaders —— 那个模块从来没导出过它，
 * 解构出来永远是 undefined，于是请求静默地少了 X-CSRF-Token，
 * 被酒馆的 csrfSync 全数拒成 403。
 *
 * 现在按酒馆给扩展的公开接口取，两条独立路径：
 *   1. getContext().getRequestHeaders()  ← st-context.js 提供给扩展的上下文
 *   2. /script.js 的 getRequestHeaders   ← 换版本后的备用入口
 * 两条都不通就明确报错，不再发一个注定被拒的请求。
 * 注意：绝不能自己去 fetch /csrf-token —— 那会覆盖 session 里的令牌，
 * 把酒馆自己和其它标签页一起搞成 403。
 */
async function contextRequestHeaders() {
    // 动态导入：无头测试环境没有这两个模块，静态导入会直接炸
    try {
        const mod = await import("/scripts/extensions.js");
        const ctx = typeof mod.getContext === "function" ? mod.getContext() : null;
        if (ctx && typeof ctx.getRequestHeaders === "function") {
            const headers = ctx.getRequestHeaders();
            if (headers && typeof headers === "object") return headers;
        }
    } catch {
        // 走备用入口
    }
    try {
        const mod = await import("/script.js");
        if (typeof mod.getRequestHeaders === "function") {
            const headers = mod.getRequestHeaders();
            if (headers && typeof headers === "object") return headers;
        }
    } catch {
        // 两条都不通
    }
    return null;
}

async function requestHeaders() {
    const headers = await contextRequestHeaders();
    if (headers) return headers;
    throw Object.assign(
        new Error("取不到酒馆的请求凭证（CSRF 令牌），这次请求没有发出去"),
        { code: "relay-no-csrf" },
    );
}

async function postJson(path, payload, { signal } = {}) {
    const headers = await requestHeaders();
    const response = await fetch(path, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
    });
    const text = await response.text();
    let data = null;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            data = null;
        }
    }
    return { response, text, data };
}

/**
 * 生成一次 chat completion。返回和浏览器直连同形状的 choices 数组，
 * 让上层不用关心到底走的是哪条路。
 */
export async function relayChatCompletion({ apiBase, apiKey, model, messages, maxTokens, temperature = 0.2 }, { signal } = {}) {
    const payload = {
        chat_completion_source: "custom",
        custom_url: apiBase,
        model,
        messages,
        temperature,
        stream: false,
        ...(maxTokens > 0 ? { max_tokens: maxTokens } : {}),
        // 酒馆对 custom 源不读 body 里的 key，只能塞进额外请求头。
        // 这个字段是 YAML，值加引号，避免 key 里出现冒号、井号时被解析坏
        ...(apiKey ? { custom_include_headers: `Authorization: "Bearer ${apiKey}"` } : {}),
    };

    const { response, text, data } = await postJson(RELAY_GENERATE, payload, { signal });

    if (!response.ok) {
        const detail = data?.error?.message || text || response.statusText;
        throw Object.assign(
            new Error(`总结接口请求失败（${response.status}）：${String(detail).slice(0, 300)}`),
            { code: "relay-http", status: response.status },
        );
    }

    // 酒馆在上游报错时仍然回 200，把错误塞在 body.error 里
    const upstreamError = data?.error?.message || (data?.error ? String(data.error) : "");
    if (upstreamError) {
        throw Object.assign(new Error(`总结接口返回错误：${upstreamError.slice(0, 300)}`), {
            code: "relay-upstream",
            status: response.status,
        });
    }

    if (!data) {
        throw Object.assign(new Error("总结接口没有返回可解析的内容"), { code: "relay-empty" });
    }

    return data;
}

/** 用酒馆后端去拉 /models，同样绕开 CORS。 */
export async function relayModelList({ apiBase, apiKey }, { signal } = {}) {
    const payload = {
        chat_completion_source: "custom",
        custom_url: apiBase,
        ...(apiKey ? { custom_include_headers: `Authorization: "Bearer ${apiKey}"` } : {}),
    };
    const { response, text, data } = await postJson(RELAY_STATUS, payload, { signal });
    if (!response.ok) {
        const detail = data?.error?.message || text || response.statusText;
        throw new Error(`拉取模型列表失败（${response.status}）：${String(detail).slice(0, 200)}`);
    }
    return data;
}