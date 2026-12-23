// voice/stt.js — 语音识别：检测本机 whisper，转写用户录音。
// 未安装时只返回状态，不阻断聊天；安装指引见 docs/agent/README.md。
"use strict";
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadVoiceConfig } = require("./config.js");

const CANDIDATES = ["whisper-cli", "whisper", "mlx_whisper"];
const MAX_WAV_BYTES = 8 * 1024 * 1024;

function which(bin) {
  return new Promise((resolve) => {
    execFile("which", [bin], (err, stdout) => {
      const found = !err && stdout ? stdout.trim() : "";
      resolve(found || "");
    });
  });
}

function createStt({ userData, log = () => {} }) {
  const configFile = path.join(userData, "agent", "voice.json");

  async function detect() {
    const cfg = loadVoiceConfig(configFile);
    if (cfg.whisperBin) {
      const found = await which(cfg.whisperBin);
      if (found) return { whisper: true, bin: found, modelPath: cfg.modelPath };
    }
    for (const bin of CANDIDATES) {
      const found = await which(bin);
      if (found) return { whisper: true, bin: found, modelPath: cfg.modelPath };
    }
    return { whisper: false, bin: "", modelPath: cfg.modelPath };
  }

  async function status() {
    const found = await detect();
    return { ok: true, tts: true, whisper: found.whisper, whisperBin: found.bin, modelPath: found.modelPath };
  }

  /** 转写一段 WAV（base64）。未安装或没配置模型时返回明确错误码。 */
  async function transcribeBase64(base64) {
    const raw = String(base64 || "");
    if (!raw) return { ok: false, code: "E_VOICE_EMPTY" };
    const buf = Buffer.from(raw, "base64");
    if (!buf.length) return { ok: false, code: "E_VOICE_EMPTY" };
    if (buf.length > MAX_WAV_BYTES) return { ok: false, code: "E_VOICE_LARGE" };
    const found = await detect();
    if (!found.whisper) return { ok: false, code: "E_VOICE_NO_STT" };
    if (!found.modelPath) return { ok: false, code: "E_VOICE_NO_MODEL" };

    const file = path.join(os.tmpdir(), `xpet-voice-${process.pid}-${Date.now()}.wav`);
    try {
      fs.writeFileSync(file, buf, { mode: 0o600 });
      const args = found.bin.endsWith("mlx_whisper")
        ? [file, "--model", found.modelPath, "--language", "zh", "--output-format", "txt"]
        : ["-m", found.modelPath, "-f", file, "-l", "zh", "-nt"];
      const out = await new Promise((resolve, reject) => {
        execFile(found.bin, args, { timeout: 60000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
          if (err) return reject(Object.assign(new Error(stderr || err.message), { code: "E_VOICE_STT" }));
          resolve(String(stdout || ""));
        });
      });
      const text = out.replace(/\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
      return { ok: true, text };
    } catch (e) {
      log(`[voice] 转写失败：${e.message}`);
      return { ok: false, code: e.code || "E_VOICE_STT" };
    } finally {
      try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
    }
  }

  return { detect, status, transcribeBase64, configFile };
}

module.exports = { createStt, CANDIDATES };
