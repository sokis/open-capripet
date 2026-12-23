// pack/mixin.js — 包宿主方法组（mixin，方法体与原来一致）。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
} = require("./constants");

module.exports = {
disableEnvForSession(envId, reason, { toast = false, notify = true } = {}) {
    if (!envId) return;
    this.sessionDisabled.add(envId);
    const message = `情境 ${envId} ${reason}，本会话停用`;
    this.log(`[env] ${message}`);
    if (toast) this.toast(message);
    if (notify) this.emitChanged();
  },

loadEnvs(packManifest) {
    const res = coreRef.value.loadEnvsFrom(this.envRoots, packManifest);
    this.allEnvs = res.envs;
    this.envIssues = res.issues;
    for (const issue of res.issues) this.log(`[env] 跳过 [${issue.code}] ${issue.path}: ${issue.message}`);
  },

activeEnvs() {
    const st = this.normalize();
    const disabled = new Set([...st.disabledEnvs, ...this.sessionDisabled]);
    // manualEnv 是“强制指定”，必须绕过 when 条件；只受 disabled 约束。
    if (st.manualEnv) {
      if (disabled.has(st.manualEnv)) return [];
      const hit = this.allEnvs.find((x) => x.env.id === st.manualEnv);
      this.resolver.reset();
      return hit ? [hit.env] : [];
    }
    const list = coreRef.value.filterEnvs(this.allEnvs.map((x) => x.env), {
      disabled: [...disabled],
    });
    return this.resolver.resolve(list, this.context());
  },

computeTargets() {
    const st = this.normalize();
    return coreRef.value.resolveEnvTargets(this.activeEnvs(), {
      packMode: st.packMode,
      activePack: st.activePack,
      defaultPack: st.defaultPack,
      skinMode: st.skinMode,
      activeSkin: st.activeSkin,
    });
  },

envForTarget(envs, targets) {
    const st = this.normalize();
    const sorted = coreRef.value.sortEnvs(envs);
    for (let i = sorted.length - 1; i >= 0; i--) {
      const env = sorted[i];
      if (st.packMode === "auto" && env.override.pack && env.override.pack === targets.pack) return env.id;
      if (st.skinMode === "auto" && env.override.skin && env.override.skin === targets.skin) return env.id;
    }
    return undefined;
  },

async tick() {
    if (!this.bundle || this.switching || this.ticking) return;
    this.ticking = true;
    try {
      const st = this.normalize();
      const envs = this.activeEnvs();
      const targets = coreRef.value.resolveEnvTargets(envs, {
        packMode: st.packMode,
        activePack: st.activePack,
        defaultPack: st.defaultPack,
        skinMode: st.skinMode,
        activeSkin: st.activeSkin,
      });
      const curPack = this.bundle.pack.manifest.id;
      const curSkin = this.bundle.skin ? this.bundle.skin.id : null;
      if (targets.pack !== curPack || targets.skin !== curSkin) {
        const envId = this.envForTarget(envs, targets);
        const key = `${targets.pack}|${targets.skin ?? ""}`;
        // 非情境目标失败后退避，避免坏包导致每秒 toast/reload 风暴。
        if (!envId && Date.now() - (this.failedTargets.get(key) || 0) < FAILED_TARGET_COOLDOWN_MS) return;
        const result = await this.switchTo({ pack: targets.pack, skin: targets.skin }, { envId });
        if (result.ok) {
          this.failedTargets.delete(key);
          // 换包后情境会按目标包重新校验；若该情境只属于源包，它已从 allEnvs 消失。
          // 此时必须本会话停用，否则下一 tick 回退源包后会再次触发同一换包，形成拉锯。
          if (envId && !this.allEnvs.some((x) => x.env.id === envId)) {
            this.disableEnvForSession(envId, `在目标包 ${targets.pack} 无效`, { toast: true });
          }
        } else if (!envId) {
          this.failedTargets.set(key, Date.now());
          this.log(`[pack] 目标 ${key} 切换失败，${FAILED_TARGET_COOLDOWN_MS / 1000}s 内不再重试`);
        }
        return;
      }
      // 与 install() 走同一条合成路径：情境 tick 每秒重建配置，
      // 若只用基础包 manifest/actions，会把已启用扩展的状态与动作覆盖掉。
      const config = this.finalizeConfig(coreRef.value.buildRuntimeConfig(
        this.effectivePackManifest(this.bundle.pack.manifest),
        envs,
        this.mergedActions(this.bundle.pack.actions),
      ));
      this.targets = targets;
      if (JSON.stringify(config) !== JSON.stringify(this.config)) {
        this.config = config;
        this.emitConfig();
      }
    } catch (error) {
      this.log(`[pack] tick FAIL ${error.message}`);
    } finally {
      this.ticking = false;
    }
  },

start() {
    this.stop();
    this.timer = setInterval(() => { void this.tick(); }, 1000);
  },

stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  },

setGateContext(ctx) { this.gateContext = ctx; },

async setPolicy(patch) { this.failedTargets.clear(); this.patchState(patch); return this.tick(); },

async setManualEnv(id) { this.failedTargets.clear(); this.patchState({ manualEnv: id }); return this.tick(); },

resetSessionDisabled() { this.sessionDisabled.clear(); },

async setDisabledEnvs(ids) { this.failedTargets.clear(); this.patchState({ disabledEnvs: ids }); return this.tick(); },
};
