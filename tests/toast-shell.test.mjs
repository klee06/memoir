import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/utils.js", import.meta.url), "utf8");
const utils = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { toastShell } = utils;

test("顶部统一 56px，手机和电脑同一个数", () => {
    for (const isMobile of [true, false]) {
        const { style } = toastShell({ isMobile, accent: "#ef4444" });
        assert.ok(
            style.includes("env(safe-area-inset-top, 0px) + 56px"),
            "位置必须让开状态栏与酒馆顶栏",
        );
    }
});

test("左侧不再有 4.5px 竖条，换成 17% 圆底爪", () => {
    const { lead } = toastShell({ accent: "#ef4444" });
    assert.ok(lead.includes("rgba(239, 68, 68, 0.17)"), "圆底是同色 17%");
    assert.ok(lead.includes("border-radius:999px"), "圆底要圆");
    assert.ok(lead.includes("<svg"), "圆里要有爪");
    assert.equal(/4\.5px/.test(source.split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*")).join("\n")), false, "源码里不该再有 4.5px 竖条");
});

test("手机比桌面小一档，两端比例一致", () => {
    const mobile = toastShell({ isMobile: true, accent: "#22c55e", compact: true });
    const desktop = toastShell({ isMobile: false, accent: "#22c55e", compact: true });
    assert.ok(mobile.lead.includes("width:22px"), "单行圆手机 22px");
    assert.ok(desktop.lead.includes("width:24px"), "单行圆桌面 24px");
    const mobile2 = toastShell({ isMobile: true, accent: "#22c55e", compact: false });
    const desktop2 = toastShell({ isMobile: false, accent: "#22c55e", compact: false });
    assert.ok(mobile2.lead.includes("width:26px"), "双行圆手机 26px");
    assert.ok(desktop2.lead.includes("width:28px"), "双行圆桌面 28px");
});

test("常驻条可以要求圆贴顶对齐", () => {
    const { lead } = toastShell({ accent: "#3b82f6", leadAlign: "flex-start" });
    assert.ok(lead.includes("align-self:flex-start"));
});

test("非法色值不炸，原样退回", () => {
    const { lead } = toastShell({ accent: "var(--x)" });
    assert.ok(lead.includes("var(--x)"));
    assert.ok(lead.includes("<svg"));
});