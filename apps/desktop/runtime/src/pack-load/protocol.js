// pack/mixin.js — 包宿主方法组（mixin，方法体与原来一致）。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
} = require("./constants");

module.exports = {
info() {
    const st = this.normalize();
    const packId = this.bundle ? this.bundle.pack.manifest.id : null;
    return {
      packId,
      skinId: this.bundle && this.bundle.skin ? this.bundle.skin.id : null,
      packName: this.bundle ? this.bundle.pack.manifest.name : null,
      builtin: !!packId && fs.existsSync(path.join(this.builtinRoot, packId, "pack.json")),
      packMode: st.packMode,
      skinMode: st.skinMode,
      activePack: st.activePack,
      activeSkin: st.activeSkin,
      disabledEnvs: st.disabledEnvs,
      manualEnv: st.manualEnv,
      packs: this.listPacks(),
      skins: this.listSkins(),
      envs: this.listEnvs(),
      envIssues: this.envIssues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).slice(0, 20),
      activeEnvIds: this.activeEnvs().map((e) => e.id),
      targets: this.targets,
      language: this.effectiveLanguage(),
      languages: this.languages(),
      identity: this.identityInfo(),
      configVersion: this.config ? this.config.version : null,
    };
  },

listPacks() {
    const out = [];
    // builtin 只表示「来自内置根」；开发态 packs/ 下的 test-pixel 也会被标 builtin，这是预期行为。
    for (const [root, builtin] of [[this.builtinRoot, true], [this.userRoot, false]]) {
      if (!root) continue;
      let names = [];
      try { names = fs.readdirSync(root).sort(); } catch { continue; }
      for (const name of names) {
        const file = path.join(root, name, "pack.json");
        if (!fs.existsSync(file)) continue;
        try {
          const raw = JSON.parse(fs.readFileSync(file, "utf8"));
          if (!raw || typeof raw.id !== "string") continue;
          if (!coreRef.value.PACK_ID_PATTERN.test(raw.id) || raw.id !== name) {
            this.warnOnce(`listPacks:${file}`, `[pack] 忽略目录名与 manifest id 不一致的包：${file}`);
            continue;
          }
          out.push({
            id: raw.id,
            name: raw.name || raw.id,
            version: raw.version || "-",
            builtin,
            active: this.bundle && this.bundle.pack.manifest.id === raw.id,
          });
        } catch { /* 坏包不阻断列表 */ }
      }
    }
    return out;
  },

listEnvs() {
    const st = this.normalize();
    const active = new Set(this.activeEnvs().map((e) => e.id));
    return this.allEnvs.map(({ env }) => ({
      id: env.id,
      name: env.name,
      priority: env.priority,
      manual: st.manualEnv === env.id,
      active: active.has(env.id),
      disabled: st.disabledEnvs.includes(env.id) || this.sessionDisabled.has(env.id),
      overrideKeys: Object.keys(env.override),
    }));
  },

async handle(request) {
    if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
    const url = new URL(request.url);
    // 面板头像走独立 host（petpack://icon/<packId>/…）；active 宿主行为保持不变。
    if (url.hostname === "icon") return this.handleIcon(url);
    if (url.hostname !== "active") return new Response("not found", { status: 404 });
    let rel;
    try {
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    } catch {
      return new Response("bad path", { status: 400 });
    }
    if (!rel) return new Response("not found", { status: 404 });
    if (rel === "config.json") return this.json(this.config);
    if (rel === "sprites/manifest.json") return this.json(this.manifest);
    if (rel === "fallback.svg") {
      return this.fallbackSvg ? this.file(this.fallbackSvg, "image/svg+xml") : new Response("not found", { status: 404 });
    }
    if (rel.startsWith("persona/")) return this.persona(rel.slice("persona/".length));
    const m = /^sprites\/([^/]+)\/([^/]+)$/.exec(rel);
    if (m) return this.sheet(m[1], m[2]);
    return new Response("not found", { status: 404 });
  },


json(value) {
    if (!value) return new Response("not ready", { status: 503 });
    return new Response(JSON.stringify(value), { headers: headers("application/json; charset=utf-8") });
  },

file(abs, type) {
    try {
      const buf = fs.readFileSync(abs);
      return new Response(buf, { headers: headers(type) });
    } catch {
      return new Response("not found", { status: 404 });
    }
  },

sheet(state, file) {
    if (!this.bundle || !this.manifest) return new Response("not found", { status: 404 });
    const sheet = this.manifest.sheets[state];
    if (!sheet || sheet.file !== file) return new Response("not found", { status: 404 });
    try {
      const loc = this.sheetLocation(state);
      if (!loc) return new Response("not found", { status: 404 });
      // sheet 格式跟随 manifest.file：WebP 必须以 image/webp 返回，否则 Chromium 解码失败
      const mime = /\.webp$/i.test(sheet.file) ? "image/webp" : "image/png";
      return this.file(coreRef.value.resolveInside(loc.root, loc.rel), mime);
    } catch {
      return new Response("not found", { status: 404 });
    }
  },

persona(name) {
    if (!this.bundle || !/^[A-Za-z0-9._-]+\.txt$/.test(name)) {
      return new Response("not found", { status: 404 });
    }
    const p = this.bundle.pack.manifest.persona;
    const lang = this.effectiveLanguage();
    const state = name.slice(0, -4);
    const effective = lang === p.language ? name : `${state}_${lang}.txt`;
    const candidates = [];
    // 扩展新增状态的台词；语言回退与基础包一致（先当前语言，再默认语言文件）。
    for (const ext of this.extensions || []) {
      if (!ext.manifest || !ext.manifest.persona) continue;
      candidates.push({ root: ext.dir, rel: `${ext.manifest.persona}/${effective}` });
      if (effective !== name) candidates.push({ root: ext.dir, rel: `${ext.manifest.persona}/${name}` });
    }
    if (this.bundle.skin) {
      candidates.push({
        root: this.bundle.skin.dir,
        rel: `${this.bundle.skin.manifest.persona || "persona"}/${effective}`,
      });
    }
    candidates.push({ root: this.bundle.pack.root, rel: `${p.dir}/${effective}` });
    // 皮肤/包都没有该语言文件时，退回 pack 的默认语言；默认语言本身已在上一候选里。
    if (effective !== name) {
      candidates.push({ root: this.bundle.pack.root, rel: `${p.dir}/${name}` });
    }
    for (const c of candidates) {
      try {
        const abs = coreRef.value.resolveInside(c.root, c.rel);
        if (fs.existsSync(abs)) return this.file(abs, "text/plain; charset=utf-8");
      } catch { /* 继续下一个候选 */ }
    }
    return new Response("not found", { status: 404 });
  },
};
