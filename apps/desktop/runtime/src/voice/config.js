// voice/config.js — 语音配置：<userData>/agent/voice.json。
"use strict";
const fs = require("fs");

const DEFAULTS = Object.freeze({
  voice: "Tingting",
  rate: 180,
  whisperBin: "",
  modelPath: "",
  autoRead: false,
});

function loadVoiceConfig(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { raw = {}; }
  const pick = (key, fallback) =>
    (typeof raw[key] === "string" && raw[key].trim() ? raw[key].trim() : fallback);
  const rate = Number.isFinite(raw.rate) && raw.rate >= 80 && raw.rate <= 400
    ? Math.round(raw.rate) : DEFAULTS.rate;
  return {
    voice: pick("voice", DEFAULTS.voice),
    rate,
    whisperBin: pick("whisperBin", DEFAULTS.whisperBin),
    modelPath: pick("modelPath", DEFAULTS.modelPath),
    autoRead: raw.autoRead === true,
  };
}

module.exports = { DEFAULTS, loadVoiceConfig };
