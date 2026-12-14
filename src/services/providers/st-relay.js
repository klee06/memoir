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

async function requestHeaders() {
    // 动态导入：无头测试环境没有 /scripts/extensions.js，静态导入会直接炸
    const { getRequestHeaders } = await import("/scripts/extensions.js");
    return typeof getRequestHeaders === "function"
        ? getRequestHeaders()
        : { "Content-Type": "application/json" };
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