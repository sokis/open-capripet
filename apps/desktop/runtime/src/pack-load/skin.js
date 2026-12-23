// pack/mixin.js — 包宿主方法组（mixin，方法体与原来一致）。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
} = require("./constants");

module.exports = {
languages() {
    const p = this.bundle && this.bundle.pack.manifest.persona;
    if (!p) return [];
    return Array.isArray(p.languages) ? p.languages : [p.language];
  },

effectiveLanguage() {
    const p = this.bundle && this.bundle.pack.manifest.persona;
    if (!p) return "zh";
    const st = this.normalize();
    return st.language && this.languages().includes(st.language) ? st.language : p.language;
  },

applyLanguage(config) {
    if (config) config.language = this.effectiveLanguage();
    return config;
  },

listSkins() {
    if (!this.bundle) return [];
    const dir = path.join(this.bundle.pack.root, "skins");
    let names = [];
    try { names = fs.readdirSync(dir).sort(); } catch { return []; }
    const out = [];
    for (const name of names) {
      const file = path.join(dir, name, "skin.json");
      if (!fs.existsSync(file)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!raw || typeof raw.id !== "string" || !coreRef.value.PACK_ID_PATTERN.test(raw.id) || raw.id !== name) {
          this.warnOnce(`listSkins:${file}`, `[skin] 忽略目录名与 skin.json id 不一致的皮肤：${file}`);
          continue;
        }
        out.push({ id: raw.id, name: raw.name || raw.id, active: !!(this.bundle.skin && this.bundle.skin.id === raw.id) });
      } catch { /* 坏皮肤不阻断列表 */ }
    }
    return out;
  },

setLanguage(code) {
    if (typeof code !== "string" || !this.languages().includes(code)) {
      return { ok: false, error: `当前包不支持语言 ${code}` };
    }
    this.patchState({ language: code });
    if (this.config) this.config.language = code;
    this.emitConfig(); // 内部已含 emitChanged
    return { ok: true };
  },

requestSkinHotSwap() {
    const win = this.getWin();
    if (!win || win.isDestroyed()) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.hotswapWaiter = null;
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), HOTSWAP_TIMEOUT_MS);
      this.hotswapWaiter = { finish };
      try {
        const skinId = this.bundle && this.bundle.skin ? this.bundle.skin.id : null;
        win.webContents.send("skin:hotswap", {
          skinId,
          info: this.info(),
          forceFail: !!this.forceHotswapFail,
        });
      } catch {
        finish(false);
      }
    });
  },

notifyHotSwapResult(payload) {
    if (!this.hotswapWaiter || !this.bundle) return;
    const targetSkin = this.bundle.skin ? this.bundle.skin.id : null;
    const states = Object.keys(this.bundle.pack.manifest.animations);
    const frames = (payload && payload.frames) || {};
    const complete = states.every((state) => {
      const sheet = this.manifest && this.manifest.sheets[state];
      return !!sheet && frames[state] === sheet.frames.length;
    });
    const identityOk = !!payload && payload.ok === true &&
      payload.packId === this.bundle.pack.manifest.id &&
      (payload.skinId ?? null) === targetSkin;
    this.hotswapWaiter.finish(complete && identityOk);
  },
};
