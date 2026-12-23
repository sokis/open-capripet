// voice/tts.js — 本机语音输出：系统 say。新朗读会打断上一句。
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const { loadVoiceConfig } = require("./config.js");

const MAX_TEXT = 500;

function createTts({ userData, log = () => {} }) {
  const configFile = path.join(userData, "agent", "voice.json");
  let current = null;

  function stop() {
    if (!current) return;
    try { current.kill("SIGTERM"); } catch { /* ignore */ }
    current = null;
  }

  function speak(text, opts = {}) {
    const t = String(text == null ? "" : text).trim().slice(0, MAX_TEXT);
    if (!t) return { ok: false, error: "E_VOICE_EMPTY" };
    const cfg = loadVoiceConfig(configFile);
    const voice = typeof opts.voice === "string" && opts.voice ? opts.voice : cfg.voice;
    const rate = Number.isFinite(opts.rate) ? Math.round(opts.rate) : cfg.rate;
    const args = ["-v", voice, "-r", String(rate)];
    // output 模式只写文件不发声（门禁用）；生产不传 output。
    if (opts.output) args.push("-o", String(opts.output));
    // `--` 结束选项：模型给的文本即使以 `-` 开头也只能作为朗读内容，不能被 say 当成选项。
    args.push("--", t);
    stop();
    try {
      const child = spawn("say", args, { stdio: "ignore" });
      current = child;
      child.on("exit", () => { if (current === child) current = null; });
      child.on("error", (e) => log(`[voice] say 失败：${e.message}`));
    } catch (e) {
      log(`[voice] say 启动失败：${e.message}`);
      return { ok: false, error: "E_VOICE_TTS" };
    }
    return { ok: true, voice, rate };
  }

  return { speak, stop, configFile };
}

module.exports = { createTts, MAX_TEXT };
