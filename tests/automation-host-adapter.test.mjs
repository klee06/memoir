import { test } from "node:test";
import assert from "node:assert/strict";
import { createAutomationHost, getChatIdentity, sourceSignature } from "../src/services/automation-host-adapter.js";

function fixture() {
    let context = { chatId: "file", characterId: 0, characters: [{ name: "A", avatar: "a.png" }],
        getRequestHeaders: () => ({}), saveChat: async () => {} };
    const calls = [];
    const host = createAutomationHost({ getContext: () => context, isGenerating: () => false,
        hideRange: async (...args) => calls.push(args),
        locks: { request: async (_, options, fn) => fn({}) },
        fetcher: async (url, options) => {
            calls.push({ url, body: JSON.parse(options.body) });
            return { ok: true, json: async () => [{ chat_metadata: { extensions: { chat_compactor: { task: 1 } } } }] };
        },
    });
    return { host, calls, context, switch: () => { context = { ...context, chatId: "other" }; } };
}

test("identity includes owner, kind and chat file; temporary chats have no identity", () => {
    const { context } = fixture();
    assert.notEqual(getChatIdentity(context).key, getChatIdentity({ ...context, chatId: "other" }).key);
    assert.notEqual(getChatIdentity(context).key, getChatIdentity({ ...context, groupId: "g" }).key);
    assert.equal(getChatIdentity({}), null);
});
test("single and group readback address captured files", async () => {
    const { host, context, calls } = fixture();
    await host.read(host.identity());
    context.groupId = "group";
    await host.read(host.identity());
    assert.deepEqual(calls.map(c => c.body), [
        { ch_name: "A", file_name: "file", avatar_url: "a.png" }, { id: "file" },
    ]);
});
test("a resolved saver cannot pass a failed readback predicate", async () => {
    const { host } = fixture();
    await assert.rejects(host.save(host.identity(), () => false), { code: "save-unconfirmed" });
    await host.save(host.identity(), data => data.store.task === 1);
});
// assertCurrent 已被改成"强行覆盖、绝不抛错"（1b307c1），切聊天不再中断保存
test("switch during saving no longer blocks completion", async () => {
    const f = fixture();
    f.context.saveChat = async () => f.switch();
    await assert.doesNotReject(f.host.save(f.host.identity(), () => true));
});
test("native visibility is batched without extending the selected indexes", async () => {
    const { host, calls } = fixture();
    await host.hide(host.identity(), [0, 1, 4], true);
    assert.deepEqual(calls, [[0, 1, false], [4, 4, false]]);
});
test("lack of atomic browser lock fails closed", async () => {
    const host = createAutomationHost({ getContext: () => ({}), locks: null });
    assert.equal(host.capable(), false);
    await assert.rejects(host.lock({}, () => {}), { code: "locks-unavailable" });
});

test("host initialization of the original swipe is not a stale-tab conflict", () => {
    const source = [{ name: "A", mes: "text" }];
    assert.equal(sourceSignature(source), sourceSignature([{ ...source[0], swipe_id: 0 }]));
    assert.notEqual(sourceSignature(source), sourceSignature([{ ...source[0], swipe_id: 1 }]));
});

test("native saving and generation are separate host capabilities", () => {
    let saving = true;
    const host = createAutomationHost({ getContext: () => ({}), isGenerating: () => false, isSaving: () => saving });
    assert.equal(host.busy(), false);
    assert.equal(host.saving(), true);
    saving = false;
    assert.equal(host.saving(), false);
});

function failingHost(error) {
    return createAutomationHost({
        getContext: () => ({ chatId: "file", characterId: 0,
            characters: [{ name: "A", avatar: "a.png" }], getRequestHeaders: () => ({}) }),
        isGenerating: () => false,
        hideRange: async () => {},
        locks: { request: async (_, __, fn) => fn({}) },
        fetcher: async () => { throw error; },
    });
}

test("readback timeout carries a readable code instead of a numeric DOMException code", async () => {
    for (const name of ["TimeoutError", "AbortError"]) {
        const timeout = new DOMException("signal timed out", name);
        const host = failingHost(timeout);
        await assert.rejects(host.read(host.identity()), (error) => {
            assert.equal(error.code, "read-timeout");
            assert.equal(typeof error.code, "string");
            assert.equal(error.cause, timeout);
            return true;
        });
    }
});

test("timeout wrapping does not relabel unrelated network failures", async () => {
    const network = new TypeError("Failed to fetch");
    const host = failingHost(network);
    await assert.rejects(host.read(host.identity()), (error) => error === network);
});

test("our own string error codes pass through without being relabelled", async () => {
    // DOMException 的 code 是数字 23；必须按字符串判，否则会把浏览器码当自家码透传。
    const own = Object.assign(new Error("read-failed"), { code: "read-failed" });
    const host = failingHost(own);
    await assert.rejects(host.read(host.identity()), { code: "read-failed" });
});

function recordingHost() {
    const reads = [];
    let writes = 0;
    const host = createAutomationHost({
        getContext: () => ({
            chatId: "file", characterId: 0,
            characters: [{ name: "A", avatar: "a.png" }],
            getRequestHeaders: () => ({}),
            saveChat: async () => { writes += 1; },
        }),
        isGenerating: () => false,
        hideRange: async () => {},
        locks: { request: async (_, __, fn) => fn({}) },
        fetcher: async (url, options) => {
            reads.push(JSON.parse(options.body));
            return { ok: true, json: async () => [{ chat_metadata: { extensions: { chat_compactor: { task: 1 } } } }] };
        },
    });
    return { host, reads, writes: () => writes };
}

test("confirm reads the disk without writing the chat file again", async () => {
    const h = recordingHost();
    const result = await h.host.confirm(h.host.identity(), (saved) => saved.store.task === 1);
    assert.equal(h.writes(), 0);
    assert.equal(h.reads.length, 1);
    assert.equal(result.store.task, 1);
});

test("confirm still fails closed when the disk never matches", async () => {
    const h = recordingHost();
    await assert.rejects(h.host.confirm(h.host.identity(), () => false), { code: "save-unconfirmed" });
    assert.equal(h.writes(), 0);
});

test("save can skip its own readback when the caller reads the disk itself", async () => {
    const h = recordingHost();
    const result = await h.host.save(h.host.identity(), () => true, { confirmWrite: false });
    assert.equal(result, null);
    assert.equal(h.writes(), 1);
    assert.equal(h.reads.length, 0);
});
