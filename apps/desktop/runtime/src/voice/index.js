// voice/index.js — 语音原语聚合：TTS 给插件/面板，STT 只给面板 IPC。
"use strict";
const fs = require("fs");
const path = require("path");
const { createTts } = require("./tts.js");
const { createStt } = require("./stt.js");
const { loadVoiceConfig } = require("./config.js");

function createVoice({ userData, log = () => {} }) {
  const tts = createTts({ userData, log });
  const stt = createStt({ userData, log });
  const autoRead = () => loadVoiceConfig(tts.configFile).autoRead === true;
  function setAutoRead(enabled) {
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(tts.configFile, "utf8")); } catch { raw = {}; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {};
    raw.autoRead = enabled === true;
    try {
      fs.mkdirSync(path.dirname(tts.configFile), { recursive: true });
      fs.writeFileSync(tts.configFile, JSON.stringify(raw, null, 2), "utf8");
    } catch (e) {
      log(`[voice] 保存 autoRead 失败：${e.message}`);
      return { ok: false, error: "E_VOICE_CONFIG" };
    }
    return { ok: true, autoRead: raw.autoRead };
  }
  return {
    speak: (text, opts) => tts.speak(text, opts),
    stop: () => tts.stop(),
    status: async () => ({ ...(await stt.status()), autoRead: autoRead() }),
    transcribe: (base64) => stt.transcribeBase64(base64),
    autoRead,
    setAutoRead,
    configFile: tts.configFile,
  };
}

module.exports = { createVoice };
