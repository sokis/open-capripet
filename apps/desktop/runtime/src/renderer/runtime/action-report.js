// runtime/action-report.js — 终态/本地微反应的统一记账出口。
//
// 与 intent.js 的 remember 分开：remember 记「提交了一个 Intent」（INTENT_COUNT +1，
// 门禁用它验 exactly-once）；这里记「这条 Intent 收尾了 / 一次本地微反应发生了」，
// 进 INTENT_LOG 与宿主账本，但不增加「提交数」。
import { state } from "./state.js";

export function reportTerminal(result) {
  state.INTENT_LOG.push(result);
  while (state.INTENT_LOG.length > 32) state.INTENT_LOG.shift();
  state.LAST_TERMINAL = result;
  try {
    if (window.petAPI && typeof window.petAPI.reportActionResult === "function") {
      window.petAPI.reportActionResult(result);
    }
  } catch { /* 宿主账本失败不能阻断动作收尾 */ }
  return result;
}
