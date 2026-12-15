/**
 * 传输层重试：只给“再试一次很可能就成”的错误第二次机会。
 *
 * 为什么单独分一层：空回重试解决的是“模型回了、但内容是空的”，
 * 传输层的问题（超时、断流、429、5xx）压根走不到那一步 —— 错误直接抛出去了。
 *
 * 原则：
 * - 只重试一次。偶发问题能救，“API 本身不行”救不了，多试只是让用户干等。
 * - 判定不了的一律不重试。宁可快速失败，也不要放大请求量。
 * - 等待期间必须能被打断（用户点停止 / 切聊天）。
 */

const NETWORK_HINTS =
    /failed to fetch|network ?error|network request failed|load failed|econnreset|etimedout|enotfound|eai_again|socket hang up|err_network|err_internet_disconnected/i;

const DEFAULT_DELAY_MS = 2000;

/**
 * 判断一个请求错误值不值得再试一次。
 * @returns {{retryable: boolean, reason: string}}
 */
export function classifyTransportError(error) {
    if (!error) return { retryable: false, reason: "unknown" };

    if (error.name === "AbortError") {
        return { retryable: false, reason: "aborted" };
    }

    const code = String(error.code || "");
    const status = Number(error.status) || 0;
    const text = String(error.message || error || "");

    // 配置不全：重试一百次也一样
    if (code === "provider-incomplete") {
        return { retryable: false, reason: "provider-incomplete" };
    }
    // 酒馆把上游错误塞在 200 的 body 里，多半是 key / 参数问题
    if (code === "relay-upstream") {
        return { retryable: false, reason: "upstream" };
    }

    // 🚨 超时不重试。
    // 这个码的来历是「跑满 120 秒一个字都没吐」，不是「几秒内被拒」。
    // 再给一次机会等于再等 120 秒，而生成层总预算只有 150 秒（2.15.11）——
    // 首试已经吃掉 120 秒，重试注定在 30 秒处被总预算掐断，白等还可能换来一次暂停。
    // 真正值得重试的是 429 / 5xx / 网络瞬断：它们通常几秒内就失败，剩下 120 秒够用。
    if (code === "timeout") return { retryable: false, reason: "timeout" };
    if (code === "relay-empty") return { retryable: true, reason: "relay-empty" };
    if (code === "relay-http") {
        return {
            retryable: status === 429 || status >= 500,
            reason: `http-${status || "?"}`,
        };
    }

    // 直连模式只把状态码写进 message：Custom provider failed: 503 ...
    const direct = text.match(/Custom provider failed:\s*(\d{3})/i);
    if (direct) {
        const parsed = Number(direct[1]);
        return {
            retryable: parsed === 429 || parsed >= 500,
            reason: `http-${parsed}`,
        };
    }

    if (NETWORK_HINTS.test(text)) {
        return { retryable: true, reason: "network" };
    }

    return { retryable: false, reason: "unknown" };
}

/** 可中断的等待：signal 一响立刻返回 false，不用等满 */
function wait(ms, signal) {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve(false);
            return;
        }
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolve(value);
        };
        const timer = setTimeout(() => finish(true), ms);
        const onAbort = () => finish(false);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * 跑一次；失败且判定可重试时，等一会儿再跑一次。
 *
 * @param {(attempt: number) => Promise<any>} task 真正干活的那次请求
 * @param {{signal?: AbortSignal, delayMs?: number, onRetry?: Function}} options
 */
export async function withTransportRetry(
    task,
    { signal, delayMs = DEFAULT_DELAY_MS, onRetry } = {},
) {
    try {
        return await task(1);
    } catch (error) {
        const verdict = classifyTransportError(error);
        if (!verdict.retryable || signal?.aborted) {
            throw error;
        }
        const waited = await wait(delayMs, signal);
        if (!waited || signal?.aborted) {
            throw error;
        }
        onRetry?.(error, verdict);
        return await task(2);
    }
}