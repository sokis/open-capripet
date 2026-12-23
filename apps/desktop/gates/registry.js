// gates/registry.js — 门禁注册表：flag → 运行函数与自动退出预算。
// main.js 只调用 registerGates/activeGates/autoExitBudget，不再自己维护两份清单。
//
// 说明：`--gate-assistant` 在 assistant/host.js 里自行注册（需要宿主依赖注入），
// `--gate-roam/physics/awareness/motion` 由 host/ui.js 处理，都不在这里 dispatch；
// 它们的预算只保留在 BUDGETS 里，否则手动取证会被 8s 默认值掐断。
"use strict";

const path = require("path");
const { setGateContext, gateCtx } = require("./context.js");

const GATES = [
  ["motion-visual", () => require("./motion-visual.js").runMotionVisualGate()],
  ["visual", () => require("./visual.js").runVisualGate()],
  ["feel", () => require("./feel.js").runFeelGate()],
  ["sprites", () => require("./sprite.js").runSpriteGate()],
  ["facing", () => require("./facing.js").runFacingGate()],
  ["scene", () => require("./scene.js").runSceneGate()],
  ["gait", () => require("./gait.js").runGaitGate()],
  ["swim", () => require("./swim.js").runSwimGate()],
  ["view", () => require("./view.js").runViewGate()],
  ["mood", () => require("./mood.js").runMoodGate()],
  ["locomotion", () => require("./locomotion.js").runLocomotionGate()],
  ["tray", () => require("./tray.js").runTrayGate()],
  ["settings", () => require("./settings.js").runSettingsGate()],
  ["pack", () => require("./pack.js").runPackGate()],
  ["env", () => require("./env.js").runEnvGate()],
  ["extensions", () => require("./extensions.js").runExtensionsGate()],
  ["traits", () => require("./traits.js").runTraitsGate()],
  ["persona", () => require("./persona.js").runPersonaGate()],
  ["env-content", () => require("./env-content.js").runEnvContentGate()],
  ["weather-fx", () => require("./weather-fx.js").runWeatherFxGate()],
  ["skin-hotswap", () => require("./skin-hotswap.js").runSkinHotswapGate()],
  ["viewport", () => require("./viewport.js").runViewportGate()],
  ["telemetry", () => require("./telemetry.js").runTelemetryGate()],
  ["pet-drive", () => require("./pet-drive.js").runPetDriveGate()],
  ["chat", () => require("./chat.js").runChatGate()],
  ["kernel", () => require("./kernel.js").runKernelGate()],
  ["plugins", () => require("./plugins.js").runPluginsGate()],
  ["plugin-dev", () => require("./plugin-dev.js").runPluginDevGate()],
  ["plugin-settings", () => require("./plugin-settings.js").runPluginSettingsGate()],
  ["interactions", () => require("./interactions.js").runInteractionsGate()],
  ["drives", () => require("./drives.js").runDrivesGate()],
  ["intent", () => require("./intent.js").runIntentGate()],
  ["world", () => require("./world.js").runWorldGate()],
  ["loop", () => require("./loop.js").runLoopGate()],
  ["onboard", () => require("./onboard.js").runOnboardGate()],
  ["memory", () => require("./memory.js").runMemoryGate()],
  ["bot", () => require("./bot.js").runBotGate()],
  ["bot-contrib", () => require("./bot-contrib.js").runBotContribGate()],
  ["plugin-author", () => require("./plugin-author.js").runPluginAuthorGate()],
  ["ring", () => require("./ring.js").runRingGate()],
  ["stage", () => require("./stage.js").runStageGate()],
  ["companion", () => require("./companion.js").runCompanionGate()],
  ["body", () => require("./body.js").runBodyGate()],
  ["b1", () => require("./b1.js").runB1Gate()],
  ["b1-admin", () => require("./b1-admin.js").runB1AdminGate()],
  ["b1-tail", () => require("./b1-tail.js").runB1TailGate()],
  ["w3", () => require("./w3.js").runW3Gate()],
  ["bubble", () => require("./bubble.js").runBubbleGate()],
  // G0 一次性技术探针：不进 gate:all，也不随应用包交付。
  ["bubble-g0", () => require("./bubble-g0.js").runBubbleG0Gate()],
  ["bubble-g2", () => require("./bubble-g2.js").runBubbleG2Gate()],
  ["bubble-g3", () => require("./bubble-g3.js").runBubbleG3Gate()],
  ["bubble-g4", () => require("./bubble-g4.js").runBubbleG4Gate()],
  // 截图工具，不是契约门禁
  ["traymenu", () => require("./skin-hotswap.js").runTrayMenuShot()],
];

// 自动退出预算：与 apps/desktop/gate-contract.json 的 budgets 一致（有测试对账）。
// 键名不带 --gate- 前缀；assistant 与 legacy 取证门禁的预算也留在这里。
const BUDGETS = {
  view: 18000, scene: 13000, gait: 30000,
  swim: 11000, tray: 13000, assistant: 150000,
  facing: 10000, traymenu: 11000, roam: 19000,
  physics: 11000, awareness: 11000, motion: 9000,
  mood: 16000, locomotion: 30000, sprites: 14000,
  feel: 22000, visual: 90000, 'motion-visual': 20000, 'bubble-g0': 150000, 'bubble-g2': 30000, 'bubble-g3': 30000, 'bubble-g4': 30000,
  settings: 12000, pack: 60000, env: 90000, extensions: 90000,
  'plugin-settings': 90000,
  'plugin-author': 90000,
  traits: 90000, persona: 150000, 'env-content': 150000, 'weather-fx': 60000, 'skin-hotswap': 120000, kernel: 15000, viewport: 25000, telemetry: 60000, 'pet-drive': 60000, chat: 90000, plugins: 90000, 'plugin-dev': 120000, interactions: 60000, drives: 90000, intent: 45000, world: 60000, loop: 120000, onboard: 60000, memory: 45000, bot: 120000, 'bot-contrib': 90000, ring: 60000, stage: 15000, companion: 90000, body: 90000, b1: 120000, 'b1-admin': 120000, 'b1-tail': 120000, w3: 120000, bubble: 120000,
};

// 需要真实包/情境/插件环境的门禁：不能强制 capricorn 基线，也不能清空 envs。
const PERMISSIVE_GATES = ["pack", "traits", "persona", "weather-fx", "skin-hotswap", "kernel", "plugins", "plugin-dev", "plugin-settings", "plugin-author", "interactions", "drives", "loop", "extensions", "ring", "body", "b1", "b1-admin", "b1-tail", "w3"];

const flagOf = (name) => `--gate-${name}`;

function activeGates(argv) {
  return GATES.map(([name]) => name).filter((name) => argv.includes(flagOf(name)));
}

// onCrash(flag, message) 由 main.js 注入；测试直接 require 时没有 Electron app。
function registerGates(argv, onCrash) {
  for (const [name, run] of GATES) {
    const flag = flagOf(name);
    if (!argv.includes(flag)) continue;
    try {
      run();
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      if (onCrash) {
        onCrash(flag, message);
        return;
      } else {
        console.error(`[gate] ${flag} crash ${message}`);
        process.exit(1);
      }
    }
  }
}

// 扫描全部预算键（含 assistant 与 legacy 取证门禁），取本次命中里的最长上限。
function autoExitBudget(argv) {
  const used = Object.entries(BUDGETS)
    .filter(([name]) => argv.includes(flagOf(name)))
    .map(([, ms]) => ms);
  return used.length ? Math.max(...used) : 8000;
}

// 门禁实现在仓库里、不属于生产 .app；由 src/hostkit/gate-suite.js 仅在验收运行时
// 经 PET_GATE_ROOT 指向本目录后加载。loadGate 给需要注入宿主的特殊门禁（assistant）用。
function loadGate(name) {
  return require(path.join(__dirname, name));
}

module.exports = {
  GATES, BUDGETS, PERMISSIVE_GATES, registerGates, activeGates, autoExitBudget,
  setGateContext, gateCtx, loadGate,
};
