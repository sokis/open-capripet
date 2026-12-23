// gate-kit.js — 门禁共用小工具。各 gate 原先各自重复声明，现统一在此。
"use strict";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { wait };
