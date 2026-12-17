import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 2.15.25：待审时面板的「下一批」不许再说「可以开始」；
// 楼层检查收尾也不许再冒充 scheduled（真实模式可能是草稿或自动）。
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const ui = await read("src/ui/automation-ui.js");
const app = await read("src/core/app.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("待审时 next 行只说在等确认，不再说可以开始", () => {
    const at = ui.indexOf("function renderNextLine(");
    assert.ok(at > 0, "找不到 renderNextLine");
    // 截到下一个函数声明为止：写死字符数会在函数变长时悄悄截断（2.15.27 就踩过）
    const end = ui.indexOf("\nfunction ", at + 10);
    const body = ui.slice(at, end > 0 ? end : at + 9000);
    const pendingAt = body.indexOf("isAwaitingReview(config, chatKey)");
    const readyAt = body.indexOf('t("automation.nextReady")');
    assert.ok(pendingAt > 0, "renderNextLine 里要按凭证判断待审");
    assert.ok(readyAt > pendingAt, "待审分支必须排在「可以开始」之前，否则两句话仍然打架");
    const pendingBody = body.slice(pendingAt, readyAt);
    assert.ok(pendingBody.includes("return"), "待审分支要提前收尾，不能掉进 ready 分支");
    assert.ok(
        pendingBody.includes("automation.nextPending"),
        "待审分支用自己的文案，不要复用 ready 的胶囊",
    );
    assert.ok(
        pendingBody.includes("nextLineChatKey = chatKey"),
        "待审分支也要记下当前聊天，换聊天时才擦得掉",
    );
});

test("nextPending 中英齐备且没有占位符", () => {
    assert.equal(zh["automation.nextPending"], "等你确认这份草稿");
    assert.equal(en["automation.nextPending"], "waiting for you to confirm the draft");
});

test("丢弃 / 采用之后，「可以开始」后面不再挂假的待审原因", () => {
    // lastSkip 是上一次 execute() 的残留。丢弃重来或确认采用之后凭证已经清空，
    // 这一分钟里若还把它当成拦截原因，面板就会又写出「可以开始 · 有一份待确认的草稿」。
    const at = ui.indexOf("function renderNextLine(");
    const end = ui.indexOf("\nfunction ", at + 10);
    const body = ui.slice(at, end > 0 ? end : at + 9000);
    const caseAt = body.indexOf('case "ready"');
    const suppressAt = body.indexOf('skip?.code === "pending"');
    const printAt = body.indexOf('t("automation.nextReady")');
    assert.ok(caseAt > 0 && suppressAt > caseAt, "挡掉的原因要在 ready 分支里算");
    assert.ok(printAt > suppressAt, "先算出干净的 note，再拼这一行");
    assert.ok(
        body.includes("const skip = runtime?.lastSkip;"),
        "先取一份 lastSkip 再用，别在表达式里重复读",
    );
    const pendingAt = body.indexOf("isAwaitingReview(config, chatKey)");
    assert.ok(
        pendingAt > 0 && pendingAt < suppressAt,
        "待审分支仍在前面：真有草稿时连区间一起显示",
    );
});

test("检查收尾不再冒充 scheduled，半自动报 manual-mode", () => {
    assert.ok(
        !app.includes("check end result=scheduled"),
        "scheduled 会与真实模式打架，已废弃",
    );
    assert.ok(app.includes('console.log("【Memoir】check end result=manual-mode")'));
    assert.ok(app.includes("decideCheckAction(latest, { manualConfirmed })"));
    assert.ok(
        app.includes("manualConfirmed = false;"),
        "新窗口要清掉上一次窗口的存疑读数",
    );
});
