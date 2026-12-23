// repo-root.js — 开发态从宿主源码爬到仓库根（打包态不走这里）。
"use strict";
const path = require("path");
const fs = require("fs");

/**
 * 自 fromDir 向上找同时带 pnpm-workspace.yaml 与 packs/ 的目录。
 * 避免手写 ../../.. 层数，宿主再迁一层也不会静默指错。
 */
function findRepoRoot(fromDir) {
  let dir = path.resolve(fromDir);
  for (let i = 0; i < 12; i++) {
    if (
      fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) &&
      fs.existsSync(path.join(dir, "packs"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

module.exports = { findRepoRoot };
