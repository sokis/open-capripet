// runtime/overstim.js — 过刺激：驱力负责阈值/恢复，这里只做否决表现。
import { state } from "./state.js";
import { pauseRoam } from "./behavior.js";
import { pick, speak } from "./bubble.js";
import { canInterrupt, setState } from "./machine.js";
import { noteOverstimHit } from "./drives.js";

export function noteOverstim(now) {
  return noteOverstimHit(now);
}

// 拒绝的是「欢呼轮播」：别过脸、不抬心情，可以带一句短拒。
export function refuseOverstim(now) {
  const w = state.P.work;
  const side = w && state.P.x < w.x + w.width / 2 ? "look_left" : "look_right";
  if (canInterrupt(state.state, side)) setState(side, { silent: true });
  const lines = (state.lines && state.lines.refuse) || [];
  const line = lines.length ? pick(lines) : pick(["别戳啦。", "让我缓缓。", "有点烦了。"]);
  if (!state.quiet) speak(line, { priority: "interaction", duringChat: true, force: true });
  pauseRoam(now, 2500);
}
