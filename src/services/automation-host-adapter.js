import { EXTENSION_ID } from "../constants.js";

// 保存后回读校验的最长等待与轮询间隔（毫秒）
const READBACK_TIMEOUT_MS = 1500;
const READBACK_INTERVAL_MS = 120;

// 读整份聊天文件的上限（毫秒）。实测 25MB / 242 楼，手机端一趟 3-8 秒，
// 撞上流式生成还要排队。15 秒太紧，45 秒是留足后的值。
const READ_TIMEOUT_MS = 45_000;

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
} = {}) {
    const identity = () => getChatIdentity(getContext());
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
        save,
        confirm,
        context: getContext,
        busy: () => typeof isGenerating !== "function" || isGenerating(),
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
