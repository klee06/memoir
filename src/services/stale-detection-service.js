import { getChatMessages, getChatRange, getCurrentChatKey } from "../core/context.js";
import {
    clearApprovedRangeChanged,
    listApprovedRanges,
    markApprovedRangeChanged,
} from "../state/chat-segment-store.js";
import { hashMessageRange, resolveHashVersion } from "./segment-hash-service.js";

export async function syncSegmentStaleState() {
    const chatKey = getCurrentChatKey();
    const ranges = listApprovedRanges();
    // 本轮装载到的楼层数，循环里不再重复取
    const loadedFloors = getChatMessages().length;

    for (const range of ranges) {
        // 聊天还没装载到这一层（刷新页面、切主题、改正则都会重载聊天）：
        // 这时候拿不到消息，但绝不是「内容变了」。跳过这一轮，等装完再判。
        // 以前这里直接标 changed，于是刷新一次就永久挂上「有变动」，
        // 自动总结被自己的标记卡死，用户还得手动点「重新校验」才能解开。
        if (range.endMes >= loadedFloors) continue;

        const currentMessages = getChatRange(range.startMes, range.endMes);
        if (currentMessages.length !== range.endMes - range.startMes + 1) {
            markApprovedRangeChanged(range.id);
            continue;
        }

        const currentHash = await hashMessageRange(currentMessages, resolveHashVersion(range));
        if (getCurrentChatKey() !== chatKey) return;
        if (currentHash !== range.sourceHash) {
            markApprovedRangeChanged(range.id);
            continue;
        }

        if (range.changed) {
            clearApprovedRangeChanged(range.id);
        }
        // 注意：这里不再把旧记录静默升级到 hashVersion 2。
        // v1 指纹已经把 is_system 归一化，隐藏不再造成“有变动”；
        // 悄悄升到 2 会让数据单向依赖新版算法，回退作者版就会全线报错。
    }
}
