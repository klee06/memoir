import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/utils.js", import.meta.url), "utf8");
const utils = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);

const { toastShell, setToastTheme, toastAccentFor } = utils;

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

/* ===== 跟随面板主题 ===== */

test("塞了主题就用面板的 surface→bg 渐变，并带上主题描边", () => {
    setToastTheme({
        bg: "#fbf0ef",
        surface: "#fffbfa",
        border: "#efd3d2",
        text: "#3d2a2e",
    });
    const { style } = toastShell({ dark: true, accent: "#b8443f" });
    assert.ok(
        style.includes("linear-gradient(180deg, #fffbfa 0%, #fbf0ef 100%)"),
        "底色要和面板卡片同源",
    );
    assert.ok(style.includes("border: 1px solid #efd3d2"), "浅底必须靠描边立起来");
    assert.ok(style.includes("color: #3d2a2e"), "字色跟着主题，不能深底深字");
    setToastTheme(null);
});

test("没主题时退回暖白 / 深蓝，不再是那支冷蓝白", () => {
    setToastTheme(null);
    const light = toastShell({ dark: false, accent: "#b8443f" }).style;
    const dark = toastShell({ dark: true, accent: "#f08a84" }).style;
    assert.ok(light.includes("background-color: #fdf9f8"), "浅色档已换成暖白");
    assert.equal(light.includes("226, 235, 246"), false, "冷蓝白必须消失");
    assert.ok(dark.includes("background-color: #273240"), "深色档保持深蓝");
    // 无主题时不该有渐变层，底板本身就是最终颜色
    assert.ok(light.includes("background-image: none"));
});

test("主题带 alpha 也只影响渐变层，底板永远不透明", () => {
    setToastTheme({
        bg: "rgba(23, 23, 23, 0.72)",
        surface: "rgba(35, 45, 57, 0.72)",
        border: "#3f607f",
        text: "#edf6ff",
    });
    const { style } = toastShell({ dark: true, accent: "#f08a84" });
    // 底板是实色，聊天正文不会透过提示条
    assert.ok(style.includes("background-color: #182028"));
    assert.ok(style.includes("background-image: linear-gradient"));
    setToastTheme(null);
});

test("auto 主题缺 DOM 时不炸，仍给出可用的实色底板", () => {
    setToastTheme({
        bg: "var(--SmartThemeBlurTintColor, #182028)",
        surface: "var(--SmartThemeBlurTintColor, #232d39)",
        border: "var(--SmartThemeBorderColor, #435366)",
        text: "var(--SmartThemeBodyColor, #eef3f7)",
        auto: true,
        raw: {
            bg: "var(--SmartThemeBlurTintColor, #182028)",
            surface: "var(--SmartThemeBlurTintColor, #232d39)",
        },
    });
    const { style } = toastShell({ dark: true, accent: "#f08a84" });
    assert.ok(style.includes("background-color:"), "底板必须存在");
    setToastTheme(null);
});

test("语义色按实际底色亮度挑，不只看酒馆深浅", () => {
    // 面板选浅色主题时酒馆可能还是深色，此时该用压深的那一档
    setToastTheme({ bg: "#fffbfa", surface: "#ffffff", border: "#efd3d2" });
    assert.equal(toastAccentFor("error"), "#b8443f", "浅底要用压深的红");
    setToastTheme({ bg: "#0d1721", surface: "#152534", border: "#3f607f" });
    assert.equal(toastAccentFor("error"), "#f08a84", "深底要用提亮的红");
    assert.equal(
        toastAccentFor("nonsense"),
        toastAccentFor("info"),
        "未知类型按 info 走",
    );
    setToastTheme(null);
});