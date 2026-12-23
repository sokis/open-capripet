#!/usr/bin/env node
// 在线 docs/**/*.md 必须登记；设计草案、计划、评审与实施记录不进入正式文档站点。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOC_GROUPS } from "../../docs/.vitepress/docs-manifest.mjs";
import { classifyPaths, loadPolicy } from "../security/check-public-boundary.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DOCS = path.join(ROOT, "docs");
const PUBLIC_POLICY = loadPolicy();
const VALID_STATUS = new Set(["current", "reference"]);
const errors = [];
const registered = new Map();
const counts = { current: 0, reference: 0 };

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".vitepress" || entry.name === "public") return [];
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(absolute);
    return entry.isFile() && entry.name.endsWith(".md") ? [absolute] : [];
  });
}

function checkPublicDocument(file) {
  const repoFile = path.relative(ROOT, file).split(path.sep).join("/");
  const violation = classifyPaths([repoFile], PUBLIC_POLICY)[0];
  if (violation) {
    errors.push(`在线路径未获公开许可：${repoFile}；正式新页面需先评审并更新 tools/security/public-boundary.json`);
  }
}

for (const group of DOC_GROUPS) {
  if (!group.text || !VALID_STATUS.has(group.status)) {
    errors.push(`分组 ${group.text || "(未命名)"} 缺少合法名称或 status`);
  }
  for (const item of group.items || []) {
    if (!item.text || !/^\/[^/]/.test(item.link || "") || item.link.endsWith(".md")) {
      errors.push(`登记项格式非法：${JSON.stringify(item)}`);
      continue;
    }
    if (registered.has(item.link)) {
      errors.push(`重复登记 ${item.link}：${registered.get(item.link).text} / ${item.text}`);
      continue;
    }
    const file = path.join(DOCS, `${item.link.slice(1)}.md`);
    registered.set(item.link, { ...item, file, status: group.status, group: group.text });
    checkPublicDocument(file);
    if (group.status in counts) counts[group.status] += 1;
    if (!fs.existsSync(file)) errors.push(`登记的文件不存在：${path.relative(ROOT, file)}`);
  }
}

const files = walk(DOCS);
const registeredFiles = new Set([...registered.values()].map((item) => item.file));
for (const file of files) {
  if (file === path.join(DOCS, "index.md")) continue;
  if (!registeredFiles.has(file)) {
    errors.push(`未登记的 Markdown：${path.relative(ROOT, file)}；请加入 docs/.vitepress/docs-manifest.mjs`);
    checkPublicDocument(file);
  }
}
if (!fs.existsSync(path.join(DOCS, "index.md"))) errors.push("缺少 Wiki 首页 docs/index.md");

if (errors.length) {
  console.error(`Wiki 登记检查失败（${errors.length} 项）：\n- ${errors.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log(`Wiki 登记检查通过：${files.length} 篇；现行 ${counts.current}，参考 ${counts.reference}，首页 1`);
}
