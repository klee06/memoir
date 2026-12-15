/**
 * 前缀守卫：诊断默认档靠 `isImportant()` 里的 startsWith("【Memoir】")
 * 判断「这行是不是我们自己打的」。写入端一旦写成 `[memoir]` 或者裸
 * `console.error(e)`，这行要么被隐藏，要么混在外来错误里认不出来。
 *
 * 这条测试直接扫源码，把前缀写成一个字面上的硬约束。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));
// 从仓库根扫，别再只扫 src/：入口 index.js 就在根上，写一行 console.error
// 以前的守卫根本看不见。node_modules 和 backups 里是第三方与历史快照，
// 扫进去只会误报。
const SKIP = new Set(["node_modules", "backups", ".git", "tests", "docs", ".github"]);
const CALL = /console\.(error|warn)\s*\(/g;
const PREFIXED = /^(["'`])\s*【Memoir】/;

function walk(dir, out = []) {
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (name.endsWith(".js")) out.push(full);
    }
    return out;
}

function relative(full) {
    return full.slice(REPO.length).replace(/\\/g, "/");
}

function scan() {
    const offenders = [];
    const files = walk(REPO);
    for (const full of files) {
        const text = readFileSync(full, "utf8");
        CALL.lastIndex = 0;
        let match;
        while ((match = CALL.exec(text))) {
            const after = text.slice(CALL.lastIndex, CALL.lastIndex + 160).trimStart();
            if (PREFIXED.test(after)) continue;
            const line = text.slice(0, match.index).split("\n").length;
            offenders.push(`${relative(full)}:${line} console.${match[1]}(...)`);
        }
    }
    return { offenders, count: files.length };
}

test("所有 console.error / console.warn 首参数都带 【Memoir】 前缀", () => {
    const { offenders, count } = scan();
    assert.ok(count > 0, "扫描目录里应该有源码文件");
    assert.deepEqual(offenders, [], `未带前缀的输出：${offenders.join("、")}`);
});

test("源码里不再出现小写的 [memoir] 前缀", () => {
    const hits = [];
    for (const full of walk(REPO)) {
        const text = readFileSync(full, "utf8");
        if (text.includes("[memoir]")) hits.push(relative(full));
    }
    assert.deepEqual(hits, [], `残留小写前缀：${hits.join("、")}`);
});