import { test } from "node:test";
import assert from "node:assert/strict";
import { isEmptyOutputError } from "../src/services/retry-policy.js";
import { relayChatCompletion } from "../src/services/providers/st-relay.js";
import { runStSummaryProvider } from "../src/services/providers/st-provider.js";
import { runCustomSummaryProvider } from "../src/services/providers/custom-provider.js";

// ---------- 空回判定 ----------

test("no message generated 算空回", () => {
    assert.equal(isEmptyOutputError(new Error("No message generated")), true);
    assert.equal(isEmptyOutputError(new Error("no message generated")), true);
});

test("code 是 empty-response 也算空回（message 是中文）", () => {
    const error = Object.assign(new Error("接口返回了空内容"), { code: "empty-response" });
    assert.equal(isEmptyOutputError(error), true);
});

test("原有过滤类关键词仍然保留", () => {
    for (const text of [
        "content filter",
        "content_filter",
        "filtered by provider",
        "moderation blocked",
        "safety policy",
        "refused to answer",
    ]) {
        assert.equal(isEmptyOutputError(new Error(text)), true, text);
    }
});

test("传输层错误不算空回", () => {
    assert.equal(isEmptyOutputError(Object.assign(new Error("总结接口请求失败（503）"), { code: "relay-http", status: 503 })), false);
    assert.equal(isEmptyOutputError(Object.assign(new Error("timeout"), { code: "timeout" })), false);
    assert.equal(isEmptyOutputError(null), false);
    assert.equal(isEmptyOutputError(undefined), false);
});

// ---------- 转发请求头 ----------

function withPatchedFetch(handler, run) {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url, init });
        return handler(url, init);
    };
    return Promise.resolve(run(calls)).finally(() => {
        globalThis.fetch = original;
    });
}

const okJson = (body) => ({
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify(body),
    json: async () => body,
});

test("转发请求带上 context 给的请求头（含 CSRF 令牌）", async () => {
    const context = (globalThis.__memoirContext ||= {});
    context.getRequestHeaders = () => ({
        "Content-Type": "application/json",
        "X-CSRF-Token": "token-abc",
    });
    await withPatchedFetch(
        () => okJson({ choices: [{ message: { content: "ok" } }] }),
        async (calls) => {
            await relayChatCompletion({
                apiBase: "https://example.test/v1",
                apiKey: "key",
                model: "m",
                messages: [{ role: "user", content: "hi" }],
                maxTokens: 100,
            });
            const headers = calls[0].init.headers;
            assert.equal(headers["X-CSRF-Token"], "token-abc");
            assert.equal(headers["Content-Type"], "application/json");
        },
    );
    delete context.getRequestHeaders;
});

test("取不到请求凭证时抛 relay-no-csrf，而不是发一个必然被拒的请求", async () => {
    const context = (globalThis.__memoirContext ||= {});
    delete context.getRequestHeaders;
    await withPatchedFetch(
        () => okJson({}),
        async (calls) => {
            await assert.rejects(
                () =>
                    relayChatCompletion({
                        apiBase: "https://example.test/v1",
                        model: "m",
                        messages: [{ role: "user", content: "hi" }],
                    }),
                (error) => error.code === "relay-no-csrf",
            );
            assert.equal(calls.length, 0, "拿不到凭证就不该发请求");
        },
    );
});

// ---------- 主 API 输出长度兜底 ----------

function withGenerateRaw(impl, run) {
    const context = (globalThis.__memoirContext ||= {});
    const original = context.generateRaw;
    context.generateRaw = impl;
    return Promise.resolve(run()).finally(() => {
        if (original === undefined) delete context.generateRaw;
        else context.generateRaw = original;
    });
}

const fakeRequest = (maxTokens) => ({
    maxTokens,
    promptBundle: { userPrompt: "u", systemPrompt: "s" },
});

test("配置为 0 时兜底 4000，不再吃酒馆的 300", async () => {
    let seen = null;
    await withGenerateRaw(
        async (args) => {
            seen = args;
            return "正文";
        },
        () => runStSummaryProvider(fakeRequest(0)),
    );
    assert.equal(seen.responseLength, 4000);
});

test("配置了值就用配置值", async () => {
    let seen = null;
    await withGenerateRaw(
        async (args) => {
            seen = args;
            return "正文";
        },
        () => runStSummaryProvider(fakeRequest(6500)),
    );
    assert.equal(seen.responseLength, 6500);
});

// ---------- 直连空正文 ----------

test("直连返回空正文时抛 empty-response，不当成功", async () => {
    await withPatchedFetch(
        () => okJson({ choices: [{ message: { content: "   " } }] }),
        async () => {
            await assert.rejects(
                () =>
                    runCustomSummaryProvider(fakeRequest(100), {
                        settings: {
                            independentApiConfig: {
                                transport: "direct",
                                apiUrl: "https://example.test/v1",
                                apiKey: "k",
                                model: "m",
                            },
                        },
                    }),
                (error) => error.code === "empty-response",
            );
        },
    );
});

test("直连有正文时正常返回", async () => {
    await withPatchedFetch(
        () => okJson({ choices: [{ message: { content: "  一段总结  " } }] }),
        async () => {
            const result = await runCustomSummaryProvider(fakeRequest(100), {
                settings: {
                    independentApiConfig: {
                        transport: "direct",
                        apiUrl: "https://example.test/v1",
                        apiKey: "k",
                        model: "m",
                    },
                },
            });
            assert.equal(result.archiveSummary, "一段总结");
        },
    );
});