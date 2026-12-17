import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 2.15.27：
// 1) 生成正在进行时，面板不许再挂「本轮没跑」这类备注（window-timeout 是等自己等出来的）；
// 2) 真失败之后停在「等待新增楼层」时，必须留一个能点的手动重试出口；
// 3) 两条「没跑成」的文案不再用口语化的「忙太久，本轮没跑」。
const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

const ui = await read("src/ui/automation-ui.js");
const app = await read("src/core/app.js");
const zh = JSON.parse(await read("i18n/zh-cn.json"));
const en = JSON.parse(await read("i18n/en-us.json"));

test("生成中不再同时说「本轮没跑」：busy 分支排在所有 skip 备注之前", () => {
    const at = ui.indexOf("function renderNextLine(");
    assert.ok(at > 0, "找不到 renderNextLine");
    const body = ui.slice(at, at + 5000);
    const readyAt = body.indexOf('case "ready"');
    const busyAt = body.indexOf("if (runtime?.busy)");
    const noteAt = body.indexOf("blockNote(skip)");
    const runningAt = body.indexOf('t("automation.nextRunning")');
    assert.ok(readyAt > 0 && busyAt > readyAt, "busy 判断要在 ready 分支里");
    assert.ok(noteAt > busyAt, "busy 分支必须提前收尾，不能掉进备注计算");
    assert.ok(runningAt > busyAt, "运行中这一行用自己的文案，不复用「可以开始」");
});

test("窗口到期只在「不是自己在跑」时才记 window-timeout", () => {
    const at = app.indexOf('automation.noteSkip?.("window-timeout")');
    assert.ok(at > 0, "找不到 window-timeout 的记账点");
    const head = app.slice(Math.max(0, at - 700), at);
    assert.ok(
        head.includes("!automation.busy"),
        "自己这一批在跑的时间窗到期不该记成「没跑」",
    );
});

test("真失败停在等待态时，恢复按钮可用且点下去会收掉失败痕迹", () => {
    assert.ok(
        ui.includes("function retryableFailure(config)"),
        "失败出口要有一份判据，别在按钮和文案里各写一遍",
    );
    const disabledAt = ui.indexOf('byId("resume").disabled');
    assert.ok(disabledAt > 0, "找不到恢复按钮的可用性判断");
    const block = ui.slice(disabledAt, disabledAt + 600);
    assert.ok(
        block.includes("retryableFailure(config)"),
        "没暂停但上次真失败时，恢复按钮要能点（否则只能靠再发一句话）",
    );
    const handlerAt = ui.indexOf('action("resume"');
    assert.ok(handlerAt > 0, "找不到恢复按钮的处理函数");
    const handler = ui.slice(handlerAt, handlerAt + 900);
    assert.ok(
        handler.includes("if (!runtime.state().paused) runtime.state().lastError = null;"),
        "点「再试一次」要把上次的失败痕迹收掉，否则红字和提示像点了没反应",
    );
});

test("失败停在等待态时，next 行给出唯一的手动出口", () => {
    assert.ok(
        ui.includes('t("automation.nextRetry")'),
        "等待态要有可点击的重试提示",
    );
    assert.equal(
        zh["automation.nextRetry"].includes("恢复并检查一批"),
        true,
        "提示里的按钮名要和界面上的一字不差",
    );
    assert.ok(en["automation.nextRetry"].length > 0);
});

test("「没跑成」的文案改成书面表述，不再出现口语化的「本轮没跑」", () => {
    for (const dict of [zh, en]) {
        const all = Object.entries(dict)
            .filter(([key]) => key.startsWith("automation."))
            .map(([, value]) => String(value));
        assert.ok(
            !all.some((value) => value.includes("本轮没跑")),
            "界面文案里不许再出现「本轮没跑」",
        );
        assert.ok(
            !all.some((value) => value.includes("忙太久")),
            "界面文案里不许再出现「忙太久」",
        );
    }
    assert.ok(zh["automation.block.windowTimeout"].includes("未能执行"));
    assert.ok(zh["automation.block.waitingSave"].includes("未能执行"));
    assert.ok(zh["automation.nextRunning"].length > 0);
    assert.ok(en["automation.nextRunning"].length > 0);
});
