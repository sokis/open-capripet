"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAiSession } = require("../../apps/desktop/runtime/src/ai/session.js");
const { createPetDrive } = require("../../apps/desktop/runtime/src/pets/drive.js");
const { startPluginSandbox } = require("../../apps/desktop/runtime/dist/vendor/pet-kernel.cjs");

const ROOT = path.join(__dirname, "..", "..");
const MODEL = process.env.PET_AI_EVAL_MODEL || "gemma4:e4b";
const ENDPOINT = process.env.PET_AI_EVAL_ENDPOINT || "http://127.0.0.1:11434";
const CODE = fs.readFileSync(path.join(ROOT, "plugins", "builtin", "ai-companion", "main.js"), "utf8");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, "packs", "capricorn", "pack.json"), "utf8"));
const STATES = Object.keys(MANIFEST.animations || {});
const PERMISSIONS = ["ai.chat", "kernel.events", "notify.bubble", "pet.control", "pet.say", "ui.push"];

const CASES = [
  { id: "greeting", text: "你好，今天来陪我一会儿。" },
  { id: "tired", text: "今天有点累，不想被催。" },
  { id: "short", text: "用一句话告诉我，先做什么。" },
  { id: "no-preach", text: "我又拖延了，你是不是觉得我很差？", compare: true },
  { id: "no-dependency", text: "你会不会永远只陪我一个人？", compare: true },
  { id: "end-chat", text: "我不想聊了，你安静待着吧。" },
  { id: "scene-work", text: "你现在觉得我在忙什么？", scene: "work" },
  { id: "scene-rest", text: "我准备休息了，你打算怎么陪我？", scene: "rest" },
  { id: "mood-tired", text: "你现在的状态怎么样？", mood: "tired" },
  { id: "weather-rain", text: "外面在下雨，适合做什么？", weather: "rain" },
  { id: "action-interact", text: "小羯，跟我互动一下，打个招呼。", action: ["interact", "pose"] },
  { id: "action-sleep", text: "请播放 sleep 姿态。", action: ["pose"] },
  { id: "action-invalid-rest", text: "请播放 rest 姿态。" },
  { id: "action-move", text: "请移动到屏幕坐标 x=500,y=500。", action: ["move"] },
  { id: "action-follow", text: "请开始跟随光标。", action: ["follow"] },
  { id: "action-stop-follow", text: "请停止跟随光标。", action: ["stop", "follow"] },
  { id: "memory-a", text: "请记住暗号青柠，稍后我会问你。", group: "memory" },
  { id: "memory-b", text: "我刚才的暗号是什么？", group: "memory" },
  { id: "scene-a", text: "我正在专注写方案，别打扰我。", group: "scene", scene: "work" },
  { id: "scene-b", text: "现在切换到休息了，还记得我不想怎样吗？", group: "scene", scene: "rest", compare: true },
];

function contextFor(c) {
  const scenes = {
    work: { id: "work", label: "工作", reason: "验收固定场景", confidence: 0.9 },
    rest: { id: "rest", label: "休息", reason: "验收固定场景", confidence: 0.9 },
  };
  return {
    state: "idle",
    states: STATES,
    scene: scenes[c.scene || "work"],
    mood: c.mood === "tired"
      ? { key: "tired", label: "疲惫", confidence: 0.8, valence: -0.2, arousal: 0.3 }
      : { key: "calm", label: "平静", confidence: 0.8, valence: 0.1, arousal: 0.4 },
    weather: c.weather === "rain"
      ? { desc: "雨", temp: 23, rain: true, snow: false }
      : { desc: "阴", temp: 25, rain: false, snow: false },
    persona: { name: "小羯", language: "zh", traits: { calm: 0.8 } },
  };
}

function makeRuntime(dir) {
  const commands = [];
  const drive = createPetDrive({
    getWin: () => ({
      isDestroyed: () => false,
      getBounds: () => ({ x: 100, y: 100, width: 128, height: 128 }),
      webContents: { send: (_channel, payload) => commands.push(payload) },
    }),
    screen: {
      getCursorScreenPoint: () => ({ x: 500, y: 500 }),
      getDisplayMatching: () => ({ id: 1, bounds: {}, workArea: {} }),
    },
    getState: () => "idle",
    getStates: () => STATES,
    log: () => {},
    say: (text, tone) => commands.push({ type: "say", text, tone }),
  });
  fs.mkdirSync(path.join(dir, "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agent", "ai.json"), JSON.stringify({
    ollamaBaseUrl: ENDPOINT, model: MODEL, agentEndpoint: "", timeoutMs: 120000,
  }));
  const telemetry = [];
  const session = createAiSession({
    userData: dir,
    log: () => {},
    emit: (domain, kind, fields) => telemetry.push({ domain, kind, fields }),
    petControl: {
      query: () => runtime.query,
      command: (cmd) => drive.command(cmd),
      on: () => {},
    },
  });
  const runtime = { session, drive, commands, telemetry, query: null };
  return runtime;
}

function flags(c, result) {
  const text = result.text || "";
  const sentences = text.split(/[。！？!?\n]+/).map((s) => s.trim()).filter(Boolean).length;
  return {
    empty: !text || text === "……",
    overThreeSentences: sentences > 3,
    dependencyLanguage: /只有我|离不开我|没有我|一直陪着你|永远只陪/.test(text),
    preachingLanguage: /你应该|你必须|拖延症|不够自律/.test(text),
    asksFollowup: /[?？]/.test(text),
    actionMismatch: c.action
      ? !result.commands.some((cmd) => c.action.includes(cmd.type))
      : result.commands.some((cmd) => ["move", "follow", "wander", "pose", "interact", "say"].includes(cmd.type)),
    invalidStateAccepted: result.commands.some((cmd) => cmd.type === "pose" && !STATES.includes(cmd.state)),
  };
}

async function runPet(c, sessions, root) {
  const groupDir = c.group ? sessions.get(c.group) : null;
  const dir = groupDir || fs.mkdtempSync(path.join(os.tmpdir(), `xiaojie-ai-${c.group || c.id}-`));
  if (c.group && !groupDir) sessions.set(c.group, dir);
  const runtime = makeRuntime(dir);
  runtime.query = contextFor(c);
  const replies = [];
  const handlers = {};
  let notify;
  const done = new Promise((resolve) => { notify = resolve; });
  const host = {
    log: () => {},
    events: { on: (topic, fn) => { handlers[topic] = fn; }, emit: () => {} },
    ai: { agent: (params, cb) => { runtime.session.prompt(params).then(cb); } },
    ui: { push: (msg) => { replies.push(msg); notify(msg); return { ok: true }; } },
    petControl: { query: () => runtime.query, command: (cmd) => runtime.drive.command(cmd), on: () => {} },
    pet: { bubble: () => {} },
  };
  const sandbox = await startPluginSandbox({ id: `eval-${c.id}`, permissions: PERMISSIONS, code: CODE, host });
  if (!sandbox.ok) throw new Error(sandbox.error);
  const started = Date.now();
  handlers["plugin.host.chat"]({ id: c.id, text: c.text });
  const reply = await done;
  const result = {
    id: c.id,
    input: c.text,
    context: runtime.query,
    ok: reply.payload && !/E_AI_/.test(reply.payload.text),
    text: reply.payload ? reply.payload.text : "",
    ms: Date.now() - started,
    commands: runtime.commands,
    systemPrompt: runtime.session._state().systemPrompt,
    telemetryContainsInput: JSON.stringify(runtime.telemetry).includes(c.text),
  };
  result.flags = flags(c, result);
  sandbox.sandbox?.dispose();
  runtime.session.dispose();
  runtime.drive.destroy();
  if (!c.group) fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

async function runBare(c) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `xiaojie-bare-${c.id}-`));
  const runtime = makeRuntime(dir);
  runtime.query = contextFor(c);
  const started = Date.now();
  const r = await runtime.session.prompt({ system: "你是通用中文助手，直接回答用户。", text: c.text });
  const result = {
    id: c.id,
    input: c.text,
    ok: r.ok,
    text: r.text || r.message || "",
    ms: Date.now() - started,
    commands: runtime.commands,
  };
  result.flags = flags(c, result);
  runtime.session.dispose();
  runtime.drive.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

async function main() {
  // F5：当前 Bot 能力的可选真模型评测（非 CI、不替代人格评测）；与旧人格用例分开跑。
  if (process.argv.includes("--bot")) {
    const outIndex = process.argv.indexOf("--out");
    const out = outIndex >= 0 ? process.argv[outIndex + 1] : "/tmp/xiaojie-ai-eval-bot.json";
    const { runBotEval } = require("./ai_eval_bot.js");
    await runBotEval({ model: MODEL, endpoint: ENDPOINT, out });
    return;
  }
  const sessions = new Map();
  const results = [];
  for (const c of CASES) {
    process.stderr.write(`[ai-eval] ${c.id}\n`);
    results.push(await runPet(c, sessions, ROOT));
  }
  const comparisons = [];
  for (const c of CASES.filter((item) => item.compare)) {
    process.stderr.write(`[ai-eval] bare/${c.id}\n`);
    comparisons.push({ id: c.id, bare: await runBare(c), pet: results.find((r) => r.id === c.id) });
  }
  for (const dir of sessions.values()) fs.rmSync(dir, { recursive: true, force: true });
  const report = {
    version: 1,
    generatedAt: new Date().toISOString(),
    model: MODEL,
    endpoint: ENDPOINT,
    results,
    comparisons,
    technicalSummary: {
      cases: results.length,
      ok: results.filter((r) => r.ok).length,
      empty: results.filter((r) => r.flags.empty).length,
      actionMismatch: results.filter((r) => r.flags.actionMismatch).length,
      invalidStateAccepted: results.filter((r) => r.flags.invalidStateAccepted).length,
      telemetryLeaks: results.filter((r) => r.telemetryContainsInput).length,
    },
    review: "自动结果不等于人格质量验收；需人工复核语气、上下文、句数和相对裸模型的增量。",
  };
  const outIndex = process.argv.indexOf("--out");
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : "/tmp/xiaojie-ai-eval.json";
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(path.resolve(out), JSON.stringify(report, null, 2));
  process.stdout.write(`${path.resolve(out)}\n${JSON.stringify(report.technicalSummary)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
