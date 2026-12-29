"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createTts } = require("../../src/voice/tts.js");
const { createStt } = require("../../src/voice/stt.js");
const { loadVoiceConfig } = require("../../src/voice/config.js");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
}

test("voice.json 字段收敛", () => {
  const dir = tmpDir();
  const file = path.join(dir, "voice.json");
  assert.equal(loadVoiceConfig(file).voice, "Tingting");
  fs.writeFileSync(file, JSON.stringify({ voice: "Meijia", rate: 999, whisperBin: 5 }), "utf8");
  const cfg = loadVoiceConfig(file);
  assert.equal(cfg.voice, "Meijia");
  assert.equal(cfg.rate, 180);
  assert.equal(cfg.whisperBin, "");
});

test("TTS 用 output 模式写出音频文件（不发声）", async () => {
  const dir = tmpDir();
  const out = path.join(dir, "out.aiff");
  const tts = createTts({ userData: dir, log: () => {} });
  const r = tts.speak("你好", { output: out });
  assert.equal(r.ok, true);
  const deadline = Date.now() + 15000;
  // say 是异步写文件的：先出现零字节文件，写完才超过阈值。
  while (Date.now() < deadline && (!fs.existsSync(out) || fs.statSync(out).size <= 1024)) {
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  assert.equal(fs.existsSync(out), true, "say 没有产出文件");
  assert.ok(fs.statSync(out).size > 1024, "音频文件过小");
});

test("空文本不朗读", () => {
  const tts = createTts({ userData: tmpDir(), log: () => {} });
  assert.equal(tts.speak("   ").ok, false);
});

test("STT 未安装时给出明确状态与错误码", async () => {
  const stt = createStt({ userData: tmpDir(), log: () => {} });
  const st = await stt.status();
  assert.equal(st.ok, true);
  assert.equal(st.tts, true);
  if (!st.whisper) {
    const empty = await stt.transcribeBase64("");
    assert.equal(empty.code, "E_VOICE_EMPTY");
    const buf = Buffer.from("not a wav").toString("base64");
    const r = await stt.transcribeBase64(buf);
    assert.ok(["E_VOICE_NO_STT", "E_VOICE_STT"].includes(r.code), r.code);
  }
});

test("自动朗读默认关闭，可持久化开关并出现在 voice.status", async () => {
  const { createVoice } = require("../../src/voice/index.js");
  const dir = tmpDir();
  const v = createVoice({ userData: dir, log: () => {} });
  assert.equal(v.autoRead(), false);
  assert.equal((await v.status()).autoRead, false);
  const r = v.setAutoRead(true);
  assert.equal(r.ok, true);
  assert.equal(r.autoRead, true);
  assert.equal(v.autoRead(), true);
  assert.equal((await v.status()).autoRead, true);
  assert.equal(v.setAutoRead(false).autoRead, false);
});
