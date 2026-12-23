// ai/loader.js — 懒加载打包后的 pi-agent vendor（ESM）。宿主只经它碰 pi 生态。
"use strict";
const path = require("path");
const { pathToFileURL } = require("url");

let cachedPath = "";
let cached = null;

function loadPetAgent(vendorPath) {
  const file = vendorPath || path.join(__dirname, "..", "..", "dist", "vendor", "pi-agent.mjs");
  if (cached && cachedPath === file) return cached;
  cachedPath = file;
  cached = import(pathToFileURL(file).href).catch((e) => {
    cached = null;
    cachedPath = "";
    throw e;
  });
  return cached;
}

module.exports = { loadPetAgent };
