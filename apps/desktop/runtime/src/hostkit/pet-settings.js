// core/pet-settings.js — 桌宠侧设置的单源写入。
// 托盘与面板（宠物页）都走这里：改值、落盘、副作用、推送给渲染器只发生一次。
"use strict";

const PET_SETTING_KEYS = new Set([
  "alwaysOnTop", "clickThrough", "quiet", "roam", "threeD",
  "micro", "aware", "tech", "monitor", "hud", "autoPanel", "ringOnDoubleClick",
  "petSizeUnlimited",
]);

// 选项型设置（不是开关）：值是枚举字符串，落盘后要额外下发给渲染器。
const PET_CHOICE_SETTINGS = { tempoPreset: ["calm", "normal", "lively"] };

/** 把节奏档位推给渲染器（切档要立刻生效，不只是下次启动）。 */
function pushTempo(deps, preset) {
  if (deps.win && !deps.win.isDestroyed()) {
    deps.win.webContents.send("pet:cmd", { type: "tempo", preset });
  }
}

function applyPetSetting(deps, key, value) {
  if (PET_CHOICE_SETTINGS[key]) {
    const allowed = PET_CHOICE_SETTINGS[key];
    const v = String(value || "");
    if (!allowed.includes(v)) return { ok: false, error: "bad-value" };
    deps.settings[key] = v;
    deps.saveState({ settings: deps.settings });
    if (key === "tempoPreset") pushTempo(deps, v);
    deps.pushSettings();
    return { ok: true };
  }
  if (!PET_SETTING_KEYS.has(key)) return { ok: false, error: "unknown-setting" };
  deps.settings[key] = !!value;
  if (key === "alwaysOnTop" && deps.win) {
    deps.win.setAlwaysOnTop(deps.settings[key], deps.platform.alwaysOnTopLevel());
  }
  if (key === "monitor" && !deps.settings[key] && deps.win) {
    deps.win.webContents.send("sys:stats", { cpu: 0, mem: null, disk: null, busy: false, off: true });
  }
  deps.saveState({ settings: deps.settings });
  deps.pushSettings();
  return { ok: true };
}

module.exports = { PET_SETTING_KEYS, PET_CHOICE_SETTINGS, applyPetSetting, pushTempo };
