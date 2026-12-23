// 首次引导：六步真实动作巡游；跳过立即收口，完成状态只写一次。
import { state } from "./state.js";
import { dismissBubble, speak } from "./bubble.js";
import { openRing, closeRing } from "../capabilities/ring.js";

export const ONBOARD_STEPS = [
  { text: "我会自己在桌面上溜达啦", ms: 2200 },
  { text: "拖我到任何角落", ms: 2200 },
  { text: "点我一下，有话说", ms: 2200 },
  { text: "双击我，或者右键我，叫出星环", ring: true },
  { text: "光点选动作，再双击收起", ms: 1700 },
  { text: "菜单栏右键我，还有待办和提醒", ms: 2400 },
];
const ONBOARD_RING_MS = 3400;
let running = false;
let skipped = false;
let marked = false;

function finish() {
  if (marked) return;
  marked = true;
  window.petAPI.markOnboarded();
}

export function skipOnboarding() {
  skipped = true;
  if (!running) return false;
  finish();
  dismissBubble({ reason: "onboard-skip" });
  return true;
}

function waitOrSkip(ms) {
  return new Promise((resolve) => {
    const started = performance.now();
    const step = () => {
      if (skipped || performance.now() - started >= ms) return resolve();
      setTimeout(step, 100);
    };
    step();
  });
}

async function demoRingOnce() {
  if (state.RING && state.RING.open) return true;
  const result = await openRing({ force: true, silent: true, demo: true, demoMs: ONBOARD_RING_MS });
  if (!result || !result.ok) return false;
  await waitOrSkip(ONBOARD_RING_MS);
  if (state.RING.open) await closeRing({ skipCooldown: true });
  return true;
}

function waitBubbleHidden(timeoutMs = 3400) {
  const started = performance.now();
  return new Promise((resolve) => {
    const step = () => {
      if (skipped || !state.bubbleEl || !state.bubbleEl.classList.contains("show")) return resolve();
      if (performance.now() - started >= timeoutMs) return resolve();
      setTimeout(step, 120);
    };
    step();
  });
}

export async function runOnboarding() {
  if (running) return false;
  running = true;
  skipped = false;
  marked = false;
  const skip = () => { skipped = true; };
  window.addEventListener("pointerdown", skip, true);
  try {
    for (let i = 0; i < ONBOARD_STEPS.length && !skipped; i++) {
      const step = ONBOARD_STEPS[i];
      speak(step.text, { priority: "interaction", force: true });
      if (!step.ring) { await waitOrSkip(step.ms); continue; }
      await waitBubbleHidden();
      const demoed = await demoRingOnce();
      if (skipped) break;
      i += 1;
      speak(demoed ? ONBOARD_STEPS[i].text : "菜单栏里也能打开星环", { priority: "interaction", force: true });
      await waitOrSkip(ONBOARD_STEPS[i].ms);
    }
  } finally {
    window.removeEventListener("pointerdown", skip, true);
    running = false;
    finish();
  }
  return true;
}
