import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureAutomation, compactDraft, summarySnapshot, sameSummary, appendSummaryToStore } from "../src/state/automation-store.js";

test("new and copied chats default to manual without inherited permission", () => {
    const store = { cumulativeSummary: "keep", unknown: 7 };
    assert.equal(ensureAutomation(store, "a").mode, "manual");
    store.automation.mode = "auto-approve";
    store.automation.journal = { id: "previous" };
    assert.equal(ensureAutomation(store, "b").mode, "manual");
    assert.equal(store.automation.journal, null);
    assert.equal(store.cumulativeSummary, "keep");
    assert.equal(store.unknown, 7);
});
test("空 chatKey 不许把存档重置成出厂默认", () => {
    // 没选聊天 / 刚点开另一份聊天的半路上，identity 拿不到 key，这里会收到 ""。
    // 以前这条判成「不属于本聊天」，把真实的 mode / pending / journal 整份改写成
    // manual + null；调用方紧跟着存一次盘，待审草稿就凭空没了。
    const store = {
        automation: {
            schemaVersion: 1,
            ownerChatKey: "a",
            mode: "draft",
            batchSize: 2,
            keepRecent: 1,
            paused: false,
            pending: { id: "draft-1", chatKey: "a", range: { startFloor: 0, endFloor: 1 } },
            journal: { taskId: "t", phase: "saved" },
        },
    };
    const config = ensureAutomation(store, "");
    assert.equal(config.mode, "draft");
    assert.equal(config.batchSize, 2);
    assert.equal(config.pending?.id, "draft-1");
    assert.equal(config.journal?.phase, "saved");
    // 归属也不能被空 key 改写
    assert.equal(store.automation.ownerChatKey, "a");
});
test("归属还没补的老存档：空 key 不写空归属，真 key 到了再补", () => {
    const store = { automation: { schemaVersion: 1, mode: "manual" } };
    ensureAutomation(store, "");
    assert.ok(!store.automation.ownerChatKey, "空 key 不许写进存档");
    ensureAutomation(store, "a");
    assert.equal(store.automation.ownerChatKey, "a");
});
test("unknown schema fails closed and is not overwritten", () => {
    const store = { automation: { schemaVersion: 99, ownerChatKey: "a", mode: "auto-approve", future: true } };
    assert.equal(ensureAutomation(store, "a").reason, "unsupported-state");
    assert.equal(store.automation.schemaVersion, 99);
});
test("compact pending output never persists request credentials", () => {
    const draft = compactDraft({ id: "d", chatKey: "a", request: { apiKey: "secret" },
        range: { startMes: 0, endMes: 1 }, response: { archiveSummary: "body" },
        providerInfo: { model: "model", fallbackReason: "secret" } });
    assert.equal(JSON.stringify(draft).includes("secret"), false);
    assert.equal(draft.response.archiveSummary, "body");
});
test("task id is an idempotency key and snapshots detect later edits", () => {
    const store = {};
    const draft = { id: "d", range: { startMes: 0, endMes: 1 }, sourceHash: "h", response: { archiveSummary: "body" } };
    assert.equal(appendSummaryToStore(store, draft, "t"), true);
    assert.equal(appendSummaryToStore(store, draft, "t"), false);
    assert.equal(store.approvedRanges.length, 1);
    const snap = summarySnapshot(store);
    store.cumulativeSummary += "edit";
    assert.equal(sameSummary(store, snap), false);
});
