import { test } from "node:test";
import assert from "node:assert/strict";
import {
    classifyTransportError,
    withTransportRetry,
} from "../src/services/transport-retry.js";

function makeError({ name, code, status, message } = {}) {
    const error = new Error(message || "boom");
    if (name) error.name = name;
    if (code) error.code = code;
    if (status !== undefined) error.status = status;
    return error;
}

test("超时不重试：120 秒零输出已经是判决，不是抖动", () => {
    const error = makeError({ code: "timeout", message: "总结接口超过 120 秒没有响应" });
    assert.equal(classifyTransportError(error).retryable, false);
    assert.equal(classifyTransportError(error).reason, "timeout");
});

test("429 和 5xx 算可重试", () => {
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 429 })).retryable, true);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 500 })).retryable, true);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 502 })).retryable, true);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 503 })).retryable, true);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 504 })).retryable, true);
});

test("401 / 404 这种立刻失败，重试没意义", () => {
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 401 })).retryable, false);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 404 })).retryable, false);
    assert.equal(classifyTransportError(makeError({ code: "relay-http", status: 400 })).retryable, false);
});

test("服务端 200 但没 body 算可重试", () => {
    assert.equal(classifyTransportError(makeError({ code: "relay-empty" })).retryable, true);
});

test("上游把错误塞在 200 里：不重试", () => {
    const error = makeError({ code: "relay-upstream", status: 200, message: "总结接口返回错误：invalid api key" });
    assert.equal(classifyTransportError(error).retryable, false);
});

test("配置不全不重试", () => {
    assert.equal(classifyTransportError(makeError({ code: "provider-incomplete" })).retryable, false);
});

test("用户主动中止不重试", () => {
    assert.equal(classifyTransportError(makeError({ name: "AbortError" })).retryable, false);
});

test("直连模式从 message 里认状态码", () => {
    const ok500 = makeError({ message: "Custom provider failed: 503 Service Unavailable upstream busy" });
    assert.equal(classifyTransportError(ok500).retryable, true);
    const bad400 = makeError({ message: "Custom provider failed: 400 Bad Request invalid model" });
    assert.equal(classifyTransportError(bad400).retryable, false);
});

test("断网类错误算可重试", () => {
    for (const message of [
        "TypeError: failed to fetch",
        "read ECONNRESET",
        "connect ETIMEDOUT",
        "getaddrinfo ENOTFOUND api.example.com",
        "socket hang up",
    ]) {
        assert.equal(
            classifyTransportError(makeError({ message })).retryable,
            true,
            `${message} 应该可重试`,
        );
    }
});

test("认不出来的错误一律不重试", () => {
    assert.equal(classifyTransportError(makeError({ message: "something weird happened" })).retryable, false);
    assert.equal(classifyTransportError(null).retryable, false);
});

test("可重试时正好请求两次，attempt 依次是 1、2", async () => {
    const attempts = [];
    const result = await withTransportRetry(
        async (attempt) => {
            attempts.push(attempt);
            if (attempt === 1) throw makeError({ code: "relay-empty" });
            return "ok";
        },
        { delayMs: 0 },
    );
    assert.equal(result, "ok");
    assert.deepEqual(attempts, [1, 2]);
});

test("不可重试时一次就抛出来", async () => {
    const attempts = [];
    await assert.rejects(
        () =>
            withTransportRetry(
                async (attempt) => {
                    attempts.push(attempt);
                    throw makeError({ code: "relay-http", status: 401 });
                },
                { delayMs: 0 },
            ),
        /boom/,
    );
    assert.deepEqual(attempts, [1]);
});

test("重试也失败就抛第二次的错，不再往下试", async () => {
    const attempts = [];
    await assert.rejects(
        () =>
            withTransportRetry(
                async (attempt) => {
                    attempts.push(attempt);
                    throw makeError({ code: "relay-http", status: 503, message: `第 ${attempt} 次 503` });
                },
                { delayMs: 0 },
            ),
        /第 2 次 503/,
    );
    assert.deepEqual(attempts, [1, 2]);
});

test("已经中止的 signal 不会再发第二次", async () => {
    const controller = new AbortController();
    controller.abort();
    const attempts = [];
    await assert.rejects(
        () =>
            withTransportRetry(
                async (attempt) => {
                    attempts.push(attempt);
                    throw makeError({ code: "relay-empty" });
                },
                { delayMs: 0, signal: controller.signal },
            ),
        /boom/,
    );
    assert.deepEqual(attempts, [1]);
});

test("等待期间被中止，立刻放弃且不再请求", async () => {
    const controller = new AbortController();
    const attempts = [];
    const run = withTransportRetry(
        async (attempt) => {
            attempts.push(attempt);
            throw makeError({ code: "relay-empty" });
        },
        { delayMs: 5000, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(() => run, /boom/);
    assert.deepEqual(attempts, [1]);
});