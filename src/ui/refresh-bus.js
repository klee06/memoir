/**
 * 面板刷新总线：避免 status-panel / segments-panel / duplicate-panel 互相 import 成环。
 */

const listeners = new Set();
const healthListeners = new Set();

export function onRefresh(callback) {
    if (typeof callback === "function") listeners.add(callback);
}

export function requestRefresh() {
    for (const callback of listeners) {
        try {
            callback();
        } catch (error) {
            console.warn("【Memoir】刷新面板失败", error);
        }
    }
}

/**
 * 只重绘体检那一段。
 *
 * 状态区（「有变动」胶囊等）和体检读的是同一批区间，但状态区是随时重绘的，
 * 体检却要等总结区整体重绘——而整体重绘在"总结框有焦点 / 有未保存改动 / 开着全屏编辑"
 * 时会主动跳过。结果就是正文改了、胶囊亮了、体检还停在"通过"。
 * 这里单独开一条通道，只替换 .cc-health，不碰输入框。
 */
export function onHealthRefresh(callback) {
    if (typeof callback === "function") healthListeners.add(callback);
}

export function requestHealthRefresh() {
    for (const callback of healthListeners) {
        try {
            callback();
        } catch (error) {
            console.warn("【Memoir】刷新体检失败", error);
        }
    }
}