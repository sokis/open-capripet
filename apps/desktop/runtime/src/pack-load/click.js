// pack/click.js — 包级点击规则执行（从 main.js 迁出，行为不变）。
"use strict";

function createClickApi(deps) {
  const { coreRef } = require("./constants");
  const { gateLog } = deps;


// ---------- 包级互动规则 ----------
function interactionWeather() {
  const b = deps.assistant && deps.assistant.brief ? deps.assistant.brief() : null;
  // 单一真源在 pet-spec 的 ruleWeatherKey：规则词表只有 clear/rain/snow，
  // 雷暴按「在下雨」算、风天按晴天算——这套映射以前是这里的私有实现。
  return coreRef.value.ruleWeatherKey((b && b.weather) || null);
}

function runInteractionClick(state) {
  if (!deps.packHost || !deps.packHost.matchInteraction) return false;
  const b = deps.assistant && deps.assistant.brief ? deps.assistant.brief() : null;
  const rule = deps.packHost.matchInteraction({
    event: "click",
    weather: interactionWeather(),
    scene: b ? b.scene : null,
    state: typeof state === "string" ? state : deps.lastPetState,
    now: new Date(),
  });
  if (!rule) return false;
  const action = rule.do || {};
  gateLog(`[interact] rule=${rule.id} state=${state} weather=${interactionWeather()}`);
  if (action.play && deps.win && !deps.win.isDestroyed()) {
    // 优先按状态找目录动作（互动规则的 play 写的是状态名）；找不到再试同名 id，
    // 都没有才退旧的 interruptible state。渲染器 playAction 负责未知 id / 冷却 / 打断。
    const catalog = (deps.packHost.actions && deps.packHost.actions()) || [];
    const byState = catalog.find((a) => Array.isArray(a.states) && a.states.includes(action.play)) || null;
    const byId = deps.packHost.findAction ? deps.packHost.findAction(action.play) : null;
    const act = byState || byId;
    if (act) {
      deps.win.webContents.send("pet:cmd", {
        type: "action", id: act.id, state: action.play, freeze: true, holdMs: 1200,
        source: "user", bubble: action.bubble || undefined, tone: action.tone || "calm",
      });
    } else {
      deps.win.webContents.send("pet:cmd", {
        type: "state", state: action.play, freeze: true, holdMs: 1200,
        source: "user", interruptible: true, bubble: action.bubble || undefined, tone: action.tone || "calm",
      });
    }
  } else if (action.bubble && deps.win && !deps.win.isDestroyed()) {
    deps.win.webContents.send("assistant:toast", { text: action.bubble, tone: action.tone || "calm" });
  }
  if (action.task && deps.pluginManager && deps.pluginManager.addHostTask) {
    deps.pluginManager.addHostTask(deps.packHost.info().packId, action.task);
  }
  return true;
}

  return { interactionWeather, runInteractionClick };
}

module.exports = { createClickApi };
