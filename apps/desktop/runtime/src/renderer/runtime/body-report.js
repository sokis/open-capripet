// body-report.js — renderer 侧身体感知上报：真实 state → 白名单 payload → pet:percept。
// 1Hz + 状态/动作/故事变化时立即（签名去重，见 body-report-model.js）。
// 不复用 pet:state 语义，也不走遥测（perf:fps / telemetryEmit）。
import { state } from "./state.js";
import { drivesSnapshot, overstimSnapshot } from "./drives.js";
import { storySnapshot } from "./story.js";
import { buildBodyReport, createBodyReporter } from "./body-report-model.js";

let reporter = null;

/** 启动上报器（index.js 调一次）：build 每帧读真实 store，send 走 preload 的 reportPercept。 */
export function installBodyReporter(opts = {}) {
  const send = typeof opts.send === "function" ? opts.send : (payload) => {
    if (window.petAPI && typeof window.petAPI.reportPercept === "function") window.petAPI.reportPercept(payload);
  };
  reporter = createBodyReporter({
    intervalMs: 1000,
    build: (now) => buildBodyReport(state, now, {
      drives: drivesSnapshot(now),
      overstim: overstimSnapshot(now),
      story: storySnapshot(),
    }),
    send,
  });
  return reporter;
}

/** 主循环每帧调用；未安装 / 不应上报时是 no-op。 */
export function stepBodyReport(now) {
  if (!reporter) return false;
  return reporter.step(now);
}

export function resetBodyReport() {
  if (reporter) reporter.reset();
}
