// plugins/examples.js — 随包示例插件发现（从 main.js 迁出，行为不变）。
"use strict";
const { findRepoRoot } = require("../hostkit/repo-root");

function createExamplesApi(deps) {
  const { path, fs, inspectDirectory } = deps;

// ---------- 示例插件 ----------
// 打包后位于 app/plugins/{builtin,examples}；开发态回退到仓库 plugins/{builtin,examples}。
function pluginRepoCandidates(kind) {
  const bundled = deps.path.join(__dirname, "..", "..", "plugins", kind);
  const repo = findRepoRoot(__dirname);
  const out = [bundled];
  if (repo) out.push(deps.path.join(repo, "plugins", kind));
  return out;
}

function builtinPluginsRoot() {
  const candidates = pluginRepoCandidates("builtin");
  return candidates.find((p) => deps.fs.existsSync(p)) || null;
}

function examplesRoot() {
  const candidates = pluginRepoCandidates("examples");
  return candidates.find((p) => deps.fs.existsSync(p)) || null;
}

function listExamples() {
  const root = examplesRoot();
  if (!root) return [];
  const out = [];
  for (const name of deps.fs.readdirSync(root)) {
    const dir = deps.path.join(root, name);
    try {
      if (!deps.fs.statSync(dir).isDirectory()) continue;
      const inspected = deps.inspectDirectory(dir);
      out.push({
        id: inspected.manifest.id,
        name: inspected.manifest.name,
        description: inspected.manifest.description || "",
        permissions: inspected.manifest.permissions,
        dir,
      });
    } catch {
      /* 坏示例不阻塞列表 */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

function findExample(id) {
  return listExamples().find((item) => item.id === id) || null;
}

  return { builtinPluginsRoot, examplesRoot, listExamples, findExample };
}

module.exports = { createExamplesApi };
