/**
 * 统一确认框：替代 native confirm()。
 *
 * 外观跟面板里的 cc-modal 是同一套：直接使用 --cc-* 变量（挂在 #cc-modal 里继承主题），
 * 圆角、边框、背景都对齐，手机上不再弹系统灰框。
 *
 * 用法：if (!(await confirmAction({ title, message, danger }))) return;
 */

import { t } from "../i18n.js";

const LAYER_ID = "cc-confirm-layer";

export function confirmAction({
    title = "",
    message = "",
    okLabel = "",
    cancelLabel = "",
    danger = false,
} = {}) {
    return new Promise((resolve) => {
        document.getElementById(LAYER_ID)?.remove();

        // 挂在面板里才能拿到当前主题的变量；面板没开才退回 body
        const host = document.getElementById("cc-modal") || document.body;

        const layer = document.createElement("div");
        layer.id = LAYER_ID;
        layer.className = "cc-confirm-layer";

        const card = document.createElement("div");
        card.className = "cc-confirm-card";
        card.setAttribute("role", "dialog");
        card.setAttribute("aria-modal", "true");

        const heading = document.createElement("div");
        heading.className = "cc-confirm-title";
        heading.textContent = title;

        const body = document.createElement("div");
        body.className = "cc-confirm-body";
        // 用 textContent 写入：多行会保留换行，正文里带尖括号也不会被当成标签
        body.textContent = message;

        const actions = document.createElement("div");
        actions.className = "cc-confirm-actions";

        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "cc-btn";
        cancel.dataset.confirm = "cancel";
        cancel.textContent = cancelLabel || t("common.cancel");

        const ok = document.createElement("button");
        ok.type = "button";
        ok.className = `cc-btn ${danger ? "cc-btn-danger" : "cc-btn-accent"}`;
        ok.dataset.confirm = "ok";
        ok.textContent = okLabel || t("common.ok");

        actions.append(cancel, ok);
        if (title) card.append(heading);
        card.append(body, actions);
        layer.append(card);

        let settled = false;
        const close = (value) => {
            if (settled) return;
            settled = true;
            document.removeEventListener("keydown", onKey, true);
            layer.remove();
            resolve(value);
        };
        const onKey = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(false);
            } else if (event.key === "Enter") {
                event.preventDefault();
                close(true);
            }
        };

        layer.addEventListener("click", (event) => {
            if (event.target === layer) {
                close(false);
                return;
            }
            const button = event.target?.closest?.("[data-confirm]");
            if (!button) return;
            close(button.dataset.confirm === "ok");
        });

        document.addEventListener("keydown", onKey, true);
        host.appendChild(layer);
        // 默认落在「取消」上：手滑回车也不会直接执行
        cancel.focus();
    });
}