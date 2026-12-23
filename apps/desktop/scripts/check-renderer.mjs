#!/usr/bin/env node
// check-renderer.mjs — renderer 的依赖方向与边界守门（只做结构检查，不执行浏览器代码）。
//
// 规则（见 docs/architecture/repo-layout.md 的 runtime/src 源码边界）：
// 1. renderer 手写 JS 的静态 import 必须是相对路径，并且落在 renderer 内（或生成物
//    apps/desktop/runtime/dist/vendor/renderer/）。
// 2. renderer/runtime/ 只能依赖 runtime、capabilities；不能反向 import 顶层面板脚本。
// 3. renderer 模块图不允许循环依赖（2026-12-18 基线为 0）。
// 生成物在源码树外的 dist/vendor/，是叶子，不属于手写图；这里不解析它们。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const RENDERER = join(ROOT, "apps/desktop/runtime/src/renderer");
const GENERATED_RENDERER = join(ROOT, "apps/desktop/runtime/dist/vendor/renderer");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "assets") walk(file, out);
    } else if (entry.name.endsWith(".js")) out.push(file);
  }
  return out;
}

const rel = (file) => relative(RENDERER, file).split(sep).join("/");
const files = walk(RENDERER);
const graph = new Map(files.map((file) => [rel(file), []]));
const problems = [];

for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  for (const stmt of source.statements) {
    if (!(ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt))) continue;
    if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    if (!spec.startsWith(".")) {
      problems.push(`${rel(file)}: 非相对 import「${spec}」；renderer 只能 import 自身或 vendor`);
      continue;
    }
    const target = resolve(dirname(file), spec);
    if (!existsSync(target)) {
      problems.push(`${rel(file)}: import 目标不存在「${spec}」`);
      continue;
    }
    if (target.startsWith(GENERATED_RENDERER + sep)) continue; // 生成物是叶子，不进入手写模块图
    if (!target.startsWith(RENDERER + sep)) {
      problems.push(`${rel(file)}: import 越出 renderer（只能额外指向 dist/vendor/renderer）「${spec}」`);
      continue;
    }
    const targetRel = rel(target);
    const fromDir = rel(file).split("/").slice(0, -1).join("/");
    if (fromDir === "runtime" || fromDir.startsWith("runtime/")) {
      if (!["runtime", "capabilities"].includes(targetRel.split("/")[0])) {
        problems.push(`${rel(file)}: runtime 不得依赖顶层面板「${targetRel}」`);
      }
    }
    graph.get(rel(file)).push(targetRel);
  }
}

// 3) 循环依赖（DFS 三色；发现 back-edge 就把栈上的环打印出来）
const color = new Map();
const stack = [];
const cycles = [];
function visit(node) {
  color.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) || []) {
    const c = color.get(next) || 0;
    if (c === 0) visit(next);
    else if (c === 1) {
      const i = stack.indexOf(next);
      cycles.push([...stack.slice(i), next].join(" → "));
    }
  }
  stack.pop();
  color.set(node, 2);
}
for (const node of graph.keys()) if (!color.get(node)) visit(node);

for (const cycle of cycles) problems.push(`renderer 循环依赖：${cycle}`);

if (problems.length) {
  console.error("[renderer] 依赖边界守门失败：");
  for (const p of [...new Set(problems)]) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[renderer] PASS（${files.length} 个模块，${[...graph.values()].reduce((n, v) => n + v.length, 0)} 条内部依赖，0 环）`);
