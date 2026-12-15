/**
 * 越界容忍窗口：刷新页面、切主题、改一条正则，酒馆都会重载聊天，
 * 重载中 context.chat 可能只有几层甚至 0 层。这时候已确认区间「落在聊天之外」
 * 是加载没完成，不是内容变了——等它装完就好。
 * 超过这个时长还越界，才认为数据真的对不上（比如手动改了 jsonl 删楼层）。
 */
export const OUT_OF_RANGE_GRACE_MS = 5000;

export function selectAutomaticRange(
    messages,
    ranges,
    config,
    ignoreSymbol,
    options = {},
) {
    if (ranges.some((r) => r.changed || !r.sourceHash))
        return { reason: "source-changed" };
    const { batchSize: size, keepRecent: keep } = config;
    if (
        !Number.isSafeInteger(size) ||
        size < 1 ||
        !Number.isSafeInteger(keep) ||
        keep < 1
    ) {
        return { reason: "invalid-config" };
    }
    const coverage = new Array(messages.length).fill(false);
    let outOfRange = false;

    for (const range of ranges) {
        // 区间字段本身是坏的（不是数字、起点为负、起止颠倒），这种等多久都不会好
        if (
            !Number.isInteger(range.startMes) ||
            !Number.isInteger(range.endMes) ||
            range.startMes < 0 ||
            range.startMes > range.endMes
        ) {
            return { reason: "source-changed" };
        }
        // 只是「暂时」越界：先记下来，等整轮扫完再决定是等还是报错
        if (range.endMes >= messages.length) {
            outOfRange = true;
            continue;
        }
        coverage.fill(true, range.startMes, range.endMes + 1);
    }

    if (outOfRange) {
        const waited = Number(options.outOfRangeWaitedMs) || 0;
        if (waited < OUT_OF_RANGE_GRACE_MS) {
            return { reason: "waiting", outOfRange: true };
        }
        return { reason: "source-changed", outOfRange: true };
    }

    // 🚨 小熊猫：绝对暴力屏蔽第 0 楼！

    let startMes = 0;
    const skipZero = config.skipZeroFloor;

    for (let i = 0; i < coverage.length; i++) {
        if (skipZero && i === 0) {
            continue; // 只要勾选跳过，0楼直接无视
        }
        if (!coverage[i]) {
            startMes = i; // 找到第一个没被覆盖的楼层
            break;
        }
    }

    // 如果没找到起点（比如全都覆盖了），或者只是因为跳过了 0 楼导致的死循环，直接等
    if (
        startMes < 0 ||
        startMes >= coverage.length ||
        (startMes === 0 && skipZero)
    ) {
        return { reason: "waiting" };
    }

    // 计算极限和安全线
    const currentMaxFloor = messages.length - 1;
    const limitMes = startMes + size + keep - 1;

    if (currentMaxFloor < limitMes) {
        return { reason: "waiting" };
    }

    const endMes = startMes + size - 1;

    const coveredNext = coverage.indexOf(true, startMes);
    if (coveredNext >= 0 && coveredNext <= endMes) {
        return { reason: "range-gap" };
    }

    // 🐼 小熊猫最终二改：无条件允许总结包含隐藏/排除的楼层！
    // （原来的拦截逻辑被彻底移除，不通过任何配置，直接放行）

    // 🚨 核心大招：只要你勾选了跳过0楼，并且起点真的是0，强行把起点的索引变成1！
    // 这样外面拿到的 range 里，startMes 和 startFloor 就都是 1 了，就不会去拿0楼了。
    let finalStart = startMes;
    if (config.skipZeroFloor && startMes === 0) {
        finalStart = 1;
    }

    return {
        range: {
            startMes: finalStart, // 这里用 finalStart
            endMes,
            startFloor: finalStart, // 这里也用 finalStart
            endFloor: endMes,
        },
    };
}
/**
 * 只读预测：按当前参数算出「下一批会总结哪几层」，哪怕聊天还没长到那层。
 * 不改变任何状态，也不替代 selectAutomaticRange（那个才是真正的选批入口）。
 * state: ready 可开始 / waiting 还差楼层 / gap 区间内已有总结 /
 *        complete 全部覆盖 / empty 没有消息 / invalid 参数不合法 /
 *        loading 越界但在容忍窗口内（多半是重载还没装完）/ stale 越界已超时
 *
 * options.outOfRangeWaitedMs 与 selectAutomaticRange 共用同一个窗口：
 * 重载聊天时 context.chat 可能只装了几层，那几秒里的「越界」是加载没完成，
 * 不是数据真的对不上。窗口内返回 loading，让面板保持上一帧，不要在加载的一瞬
 * 闪一句「记录超出聊天」。
 */
export function predictNextRange(messages, ranges, config = {}, options = {}) {
    const total = Array.isArray(messages) ? messages.length : 0;
    const size = Number(config.batchSize);
    const keep = Number(config.keepRecent);
    const skipZero = !!config.skipZeroFloor;

    if (!total) return { state: "empty" };
    if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(keep) || keep < 1) {
        return { state: "invalid" };
    }

    const coverage = new Array(total).fill(false);
    // 越界（已确认区间的末尾超出当前聊天长度）不能像以前那样「钳到聊天末尾」当成覆盖：
    // 那会让预测显示「全部已完成」，而 selectAutomaticRange 把它判成越界、等 5 秒
    // 后抛 source-changed 并暂停。两个函数对同一份数据给出相反结论，用户看到的就是
    // 「显示都对，然后突然说总结失败」。这里改成如实的第三个状态。
    let outOfRangeFloor = -1;
    for (const range of ranges || []) {
        const start = Number(range?.startMes);
        const end = Number(range?.endMes);
        if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
        if (end >= total) {
            // 记下最远的越界楼层，提示里要用真实数字（「已记录至第 N 楼」）
            outOfRangeFloor = Math.max(outOfRangeFloor, end);
            continue;
        }
        const from = Math.max(0, start);
        for (let i = from; i <= end; i++) coverage[i] = true;
    }
    if (outOfRangeFloor >= 0) {
        const waited = Number(options.outOfRangeWaitedMs) || 0;
        if (waited < OUT_OF_RANGE_GRACE_MS) return { state: "loading" };
        return { state: "stale", recordedFloor: outOfRangeFloor, total };
    }

    let startMes = -1;
    for (let i = 0; i < total; i++) {
        if (skipZero && i === 0) continue;
        if (!coverage[i]) {
            startMes = i;
            break;
        }
    }
    if (startMes < 0) return { state: "complete" };

    const endMes = startMes + size - 1;
    // 和 selectAutomaticRange 同一条安全线：要给「保留最近原文」留出空间
    const limitMes = startMes + size + keep - 1;
    const missing = Math.max(0, limitMes - (total - 1));

    let gapAt = -1;
    for (let i = startMes; i <= endMes && i < total; i++) {
        if (coverage[i]) {
            gapAt = i;
            break;
        }
    }

    return {
        state: gapAt >= 0 ? "gap" : missing > 0 ? "waiting" : "ready",
        startMes,
        endMes,
        startFloor: startMes,
        endFloor: endMes,
        missing,
        gapAt,
    };
}

export function isAutomaticResultUsable(draft) {
    const body = String(draft?.response?.archiveSummary || "").trim();
    return Boolean(
        body &&
        !draft.response.parseError &&
        !draft.providerInfo?.localFallbackUsed &&
        !draft.providerInfo?.fallbackUsed &&
        !/^(?:i(?:'m| am) sorry|i cannot|i can't|抱歉|对不起|无法(?:提供|协助)|不能(?:提供|协助))/i.test(
            body,
        ),
    );
}

export function automaticProviderReady(settings) {
    // generateRaw cannot isolate cancellation or temporary host parameters on the verified host.
    if (settings.summaryGenerationMode !== "independent-api")
        return "shared-api-unavailable";
    return settings.independentApiConfig?.apiUrl?.trim() &&
        settings.independentApiConfig?.model?.trim()
        ? ""
        : "provider-incomplete";
}
