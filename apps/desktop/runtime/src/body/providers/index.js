// body/providers/index.js — 五个 host provider 的固定登记顺序（快照可重复）。
// 新增 host 能力 = 在对应 provider 里加一条记录；不在这里或别处集中写能力清单。
"use strict";

const pet = require("./pet.js");
const assistant = require("./assistant.js");
const memory = require("./memory.js");
const workspace = require("./workspace.js");
const platform = require("./platform.js");

/** 顺序固定：pet → assistant → memory → workspace → platform。 */
const HOST_PROVIDERS = [pet, assistant, memory, workspace, platform].map((entry) => ({
  ...entry.provider,
  capabilities: entry.capabilities,
}));

module.exports = { HOST_PROVIDERS };
