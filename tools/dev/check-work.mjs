#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALLOWED_DIRECTORIES = new Set([
  "ai",
  "archives",
  "assets",
  "atlas",
  "checkouts",
  "debug",
  "evidence",
  "knowledge",
  "original",
  "portable",
  "raw",
  "tmp",
  "tween",
  "video",
]);

export function inspectWork(directory) {
  if (!fs.existsSync(directory)) return [];
  const errors = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "AGENTS.md" && entry.isFile()) continue;
    if (!entry.isDirectory()) {
      errors.push(`work/ 根目录只允许 AGENTS.md 和分类目录：${entry.name}`);
    } else if (!ALLOWED_DIRECTORIES.has(entry.name)) {
      errors.push(`未登记的 work/ 顶层目录：${entry.name}/；先更新 repo-layout 与本检查`);
    }
  }
  return errors;
}

function main() {
  const directory = path.join(ROOT, "work");
  const errors = inspectWork(directory);
  if (errors.length) {
    console.error(`[work] FAIL\n- ${errors.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  const count = fs.existsSync(directory)
    ? fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length
    : 0;
  console.log(`[work] PASS（${count} 个顶层分类目录）`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
