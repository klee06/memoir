import { EXTENSION_ID, READ_TIMEOUT_MS } from "../constants.js";

// 保存后回读校验的最长等待与轮询间隔（毫秒）
const READBACK_TIMEOUT_MS = 1500;
const READBACK_INTERVAL_MS = 120;
// 「等酒馆忙完」的默认兜底时长。调用方会按等待轮次传更细的时长
// （8s → 20s → 45s，见 automation-service 的 idleGuardDelays），
// 这个默认值只给没传 guardMs 的调用方兜底，别再写成 30 秒一把梭。
const IDLE_WAIT_GUARD_MS = 30000;

// 读整份聊天文件的上限由 constants.js 统一定义，分支记忆也用同一个数。

// 页面级"内存可能和磁盘脱节"的信号。
// 只在两种时候置真：页面从后台回到前台、同源其它页面写过 localStorage。
// 一旦置真，下一次取数必须读盘，读成功后自动清掉。
let pageSuspect = true;
let pageHidden = false;
let pageSignalsBound = false;

function bindPageSignals() {
    if (pageSignalsBound) return;
    if (typeof document === "undefined" || !document.addEventListener) return;
    pageSignalsBound = true;
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            pageHidden = true;
        } else if (pageHidden) {
            pageHidden = false;
            pageSuspect = true;
        }
    });
    if (typeof window !== "undefined" && window?.addEventListener) {
        window.addEventListener("storage", () => {
            pageSuspect = true;
        });
    }
}

// Host contracts checked against ST 1.19.0, 06bde939f:
// st-context.js, chats.js hideChatMessageRange, script.js getChat/saveMetadata.
export function getChatIdentity(context) {
    const file = context?.chatId;
    const group = context?.groupId;
    const character = context?.characters?.[context.characterId];
    if (!file || (!group && !character?.avatar)) return null;
    const identity = group
        ? { kind: "group", owner: String(group), file: String(file) }
        : {
              kind: "character",
              owner: character.avatar,
              file: String(file),
              name: character.name,
          };
    return {
        ...identity,
        key: JSON.stringify([identity.kind, identity.owner, identity.file]),
    };
}

export function automationError(code) {
    return Object.assign(new Error(code), { code });
}

export function sourceSignature(messages) {
    return JSON.stringify(
        (messages || []).map((m) => [
            m.is_user === true,
            m.is_system === true,
            m.name || "",
            m.mes || "",
            m.swipe_id ?? 0,
            !!m.extra?.[Symbol.for("ignore")],
        ]),
    );
}

export function visibilitySignature(messages) {
    return JSON.stringify(
        (messages || []).map((m) => [
            m.is_system === true,
            !!m.extra?.[Symbol.for("ignore")],
        ]),
    );
}

export function createAutomationHost({
    getContext,
    isGenerating,
    isSaving = () => false,
    hideRange,
    locks = globalThis.navigator?.locks,
    fetcher = globalThis.fetch,
    // 「酒馆这一轮忙完了」的信号源：优先用事件，别靠每 500ms 敲一次。
    eventSource = null,
    idleEvents = [],
} = {}) {
    const identity = () => getChatIdentity(getContext());
    // 本页最后一次"确认过盘上就是内存"的聊天；key 一变就自动失效。
    let confirmedKey = "";
    const assertCurrent = (target) => {
        if (!target) throw automationError("chat-changed");
        const current = identity();
        if (current && current.key !== target.key) {
            Object.assign(target, current); // 🚨 强行覆盖，绝不抛错
        }
    };

    async function read(target) {
        try {
            const response = await fetcher(
                target.kind === "group"
                    ? "/api/chats/group/get"
                    : "/api/chats/get",
                {
                    method: "POST",
                    cache: "no-store",
                    headers: getContext().getRequestHeaders(),
                    body: JSON.stringify(
                        target.kind === "group"
                            ? { id: target.file }
                            : {
                                  ch_name: target.name,
                                  file_name: target.file,
                                  avatar_url: target.owner,
                              },
                    ),
                    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
                },
            );
            if (!response.ok) throw automationError("read-failed");
            const data = await response.json();
            if (!Array.isArray(data) || !data[0]?.chat_metadata)
                throw automationError("read-failed");
            // 读成功 = 盘上此刻就是内存这一份，记下凭据。
            // 之后的动手前核对可以直接信内存，直到页面离开或换聊天。
            pageSuspect = false;
            confirmedKey = target.key;
            return {
                store: data[0].chat_metadata.extensions?.[EXTENSION_ID] || {},
                messages: data.slice(1),
            };
        } catch (error) {
            // 自家错误码是字符串；DOMException 的 code 是数字 23，不能当自家码透传。
            if (typeof error?.code === "string") throw error;
            // AbortSignal.timeout 抛 TimeoutError（部分环境抛 AbortError）。
            // 不包的话数字码会冒泡成 generation-failed，还会触发收尾的二次读。
            if (error?.name === "TimeoutError" || error?.name === "AbortError") {
                const wrapped = automationError("read-timeout");
                wrapped.cause = error;
                throw wrapped;
            }
            throw error;
        }
    }

    /**
     * 动手前的核对。
     * 上一次读盘之后页面没离开过、聊天也没换，那盘上就是内存这一份，
     * 直接用内存里的对象，不再搬一次整份存档。
     * 其余情况（刚开页面、切了聊天、从后台回来、别的页面写过）一律读盘。
     */
    async function readFresh(target) {
        bindPageSignals();
        const context = getContext();
        const store = context?.chatMetadata?.extensions?.[EXTENSION_ID];
        if (store && target?.key === confirmedKey && !pageSuspect) {
            return {
                store,
                messages: context.chat || [],
                fromMemory: true,
            };
        }
        return read(target);
    }

    /**
     * 只读确认：不写盘，只拿"盘上确实是这样"的证据。
     * 原生 hideChatMessageRange / 原生保存已经落过盘，再写一遍等于把
     * 整份存档（长聊天 26MB）重复压一次磁盘，还会多一次撞上 ST 覆盖校验的机会。
     */
    async function confirm(target, verify) {
        // 回读校验：ST 存盘是异步的，手机 IO 慢时第一次往往读到旧数据。
        // 短暂轮询，既能把"其实存上了"救回来，又不会把"真没存上"当成成功。
        let stored = await read(target);
        if (!verify(stored)) {
            const deadline = Date.now() + READBACK_TIMEOUT_MS;
            while (Date.now() < deadline) {
                await new Promise((resolve) =>
                    setTimeout(resolve, READBACK_INTERVAL_MS),
                );
                try {
                    stored = await read(target);
                } catch {
                    continue;
                }
                if (verify(stored)) break;
            }
        }
        assertCurrent(target);
        if (!verify(stored)) throw automationError("save-unconfirmed");
        return stored;
    }

    async function save(target, verify, { confirmWrite = true } = {}) {
        assertCurrent(target);
        // The native saver can swallow errors. Only a fixed-target readback is evidence.
        try {
            await getContext().saveChat();
        } catch (error) {
            // 原生保存偶尔会抛裸错误（没有 code），这里补一个能读懂的码，
            // 否则外面只能显示"自动操作失败"，看不出是保存这一步挂的。
            const wrapped = automationError("save-failed");
            wrapped.cause = error;
            throw wrapped;
        }
        // 调用方紧跟着自己会读盘（例如 syncDiskThenRead），免掉这次多余的回读。
        if (!confirmWrite) return null;
        return confirm(target, verify);
    }

    return {
        identity,
        assertCurrent,
        read,
        readFresh,
        save,
        confirm,
        // 测试与外部信号用：强制下一次取数走磁盘。
        markSuspect: () => {
            pageSuspect = true;
        },
        context: getContext,
        busy: () => typeof isGenerating !== "function" || isGenerating(),
        /**
         * 等酒馆这一轮忙完，事件驱动，不轮询。
         *
         * 生成一结束酒馆会发 GENERATION_ENDED / GENERATION_STOPPED，随后补一条
         * MESSAGE_RECEIVED；这三个任意一个到，就说明「再判一次」的时机到了。
         * 以前这里靠 500ms × 20 的空转去碰，手机后台会被一直叫醒。
         * 万一事件没来（老版本、异常中断），按 guardMs 自己醒一次，不无限等。
         * 兜底醒和事件醒要区分开：回调带 `{ timedOut: true }` 表示这是兜底自己
         * 醒的，调用方据此决定是「别再等事件了、自己退避」还是「再挂一轮更长的
         * 兜底」。分不开的话，兜底一响就等于消费掉了全部等待轮次。
         *
         * @param {(wake?: {timedOut?: boolean}) => void} callback 可以再判一次时调用
         * @param {{guardMs?: number}} [options] 这一轮的兜底时长
         * @returns {null | (() => void)} 取消函数；null 表示这个宿主不支持事件等待
         */
        whenIdle(callback, { guardMs = IDLE_WAIT_GUARD_MS } = {}) {
            if (
                !eventSource?.on ||
                !eventSource?.removeListener ||
                !idleEvents?.length
            ) {
                return null;
            }
            let done = false;
            let guard = null;
            const wired = [];
            const finish = (wake) => {
                if (done) return;
                done = true;
                if (guard) clearTimeout(guard);
                for (const [type, handler] of wired) {
                    try {
                        eventSource.removeListener(type, handler);
                    } catch {
                        // 事件源被替换时移除失败不影响这一次判定
                    }
                }
                callback(wake);
            };
            for (const type of idleEvents) {
                if (!type) continue;
                const handler = () => finish();
                eventSource.on(type, handler);
                wired.push([type, handler]);
            }
            guard = setTimeout(() => finish({ timedOut: true }), guardMs);
            if (typeof guard?.unref === "function") guard.unref();
            return () => {
                if (done) return;
                done = true;
                if (guard) clearTimeout(guard);
                for (const [type, handler] of wired) {
                    try {
                        eventSource.removeListener(type, handler);
                    } catch {
                        // 同上
                    }
                }
            };
        },
        saving: () => isSaving(),
        capable: () =>
            Boolean(
                identity() &&
                locks?.request &&
                getContext()?.saveChat &&
                getContext()?.getRequestHeaders &&
                typeof globalThis.AbortSignal?.timeout === "function" &&
                typeof hideRange === "function" &&
                typeof isGenerating === "function",
            ),
        async lock(target, action) {
            if (!locks?.request) throw automationError("locks-unavailable");
            return locks.request(
                `memoir:${target.key}`,
                { mode: "exclusive", ifAvailable: true },
                async (lock) => {
                    if (!lock) throw automationError("another-tab");
                    assertCurrent(target);
                    return action();
                },
            );
        },
        async hide(target, indexes, hidden) {
            assertCurrent(target);
            // Batch adjacent indexes; preserve unrelated pre-existing visibility flags.
            const groups = [];
            for (const index of indexes) {
                const last = groups.at(-1);
                if (last && last[1] + 1 === index) last[1] = index;
                else groups.push([index, index]);
            }
            for (const [start, end] of groups) {
                assertCurrent(target);
                await hideRange(start, end, !hidden);
                assertCurrent(target);
            }
        },
    };
}
