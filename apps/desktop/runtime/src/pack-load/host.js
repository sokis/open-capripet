// pack-host.js — 宠物包宿主：加载/校验/合成/协议/切换/回退/情境轮询。
// 主进程只消费这里的结果；渲染器只通过 petpack://active/ 读有效配置与素材。
const fs = require("fs");
const path = require("path");
const {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
} = require("./constants");
const { buildRingCatalog } = require("../host/ring-catalog.js");
const {
  readIdentity,
  normalizeIdentityValue,
  applyIdentity: applyIdentityToConfig,
} = require("./identity.js");

class PackHost {
  constructor(opts) {
    ensureCore();
    for (const key of ["builtinRoot", "userRoot"]) {
      if (typeof opts[key] !== "string" || !opts[key]) {
        throw new Error(`PackHost 缺少必填选项 ${key}（目录路径）`);
      }
    }
    for (const key of ["getState", "patchState"]) {
      if (typeof opts[key] !== "function") {
        throw new Error(`PackHost 缺少必填选项 ${key}（函数）`);
      }
    }
    if (opts.envRoots !== undefined && !Array.isArray(opts.envRoots)) {
      throw new Error("PackHost 选项 envRoots 必须是目录字符串数组");
    }
    for (const root of opts.envRoots || []) {
      if (typeof root !== "string" || !root) {
        throw new Error("PackHost 选项 envRoots 的每一项必须是非空目录字符串");
      }
    }
    if (opts.fallbackSvg !== undefined && opts.fallbackSvg !== null && typeof opts.fallbackSvg !== "string") {
      throw new Error("PackHost 选项 fallbackSvg 必须是路径字符串或空");
    }
    this.getWin = opts.getWin;
    this.getState = opts.getState;
    this.patchState = opts.patchState;
    this.log = opts.log || (() => {});
    this.toast = opts.toast || (() => {});
    this.getContext = opts.getContext || (() => ({ now: new Date(), scene: null, weather: [] }));
    this.onConfig = opts.onConfig || (() => {});
    this.onChanged = opts.onChanged || (() => {});
    this.builtinRoot = opts.builtinRoot;
    this.userRoot = opts.userRoot;
    this.envRoots = opts.envRoots || [];
    this.fallbackSvg = opts.fallbackSvg;
    // 剧情进度落盘路径（缺省关闭：旧装配/单元测试不传也能跑）。
    this.storyProgressFile = typeof opts.storyProgressFile === "string" && opts.storyProgressFile
      ? opts.storyProgressFile : null;
    this.emitStoryState = typeof opts.onStoryState === "function" ? opts.onStoryState : null;
    // 内容扩展包（DLC）：未配置时整层关闭，行为与旧版一致。
    if (opts.extensionRoots !== undefined) {
      const ar = opts.extensionRoots;
      if (!ar || typeof ar !== "object") throw new Error("PackHost 选项 extensionRoots 必须是 {builtin,user}");
      for (const key of ["builtin", "user"]) {
        if (ar[key] !== undefined && typeof ar[key] !== "string") {
          throw new Error(`PackHost 选项 extensionRoots.${key} 必须是目录字符串`);
        }
      }
      if (ar.builtin === undefined && ar.user === undefined) {
        throw new Error("PackHost 选项 extensionRoots 至少需要 builtin 或 user 之一");
      }
    }
    if (opts.extensionStoreFile !== undefined && (typeof opts.extensionStoreFile !== "string" || !opts.extensionStoreFile)) {
      throw new Error("PackHost 选项 extensionStoreFile 必须是非空字符串");
    }
    this.extensionRoots = opts.extensionRoots || null;
    this.extensionStoreFile = opts.extensionStoreFile || null;
    this.extensions = [];
    this.extensionErrors = [];
    this.resolver = new coreRef.value.EnvResolver();
    this.bundle = null;
    this.config = null;
    this.manifest = null;
    this.targets = null;
    this.allEnvs = [];
    this.envIssues = [];
    this.sessionDisabled = new Set();
    this.gateContext = null;
    this.readyWaiter = null;
    this.hotswapWaiter = null;
    this.switching = false;
    this.ticking = false;
    this.timer = null;
    this.gateBaseline = false;
    this.failedTargets = new Map();
    this.warned = new Set();
    this.started = false;
  }
  emitChanged() {
    try {
      this.onChanged(this.info());
    } catch (error) {
      this.log(`[pack] onChanged 回调失败：${error.message}`);
    }
  }

  emitConfig() {
    try {
      this.onConfig(this.config, this.info());
    } catch (error) {
      this.log(`[pack] onConfig 回调失败：${error.message}`);
    }
    this.emitChanged();
  }

  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.log(message);
  }

  normalize() {
    if (this.gateBaseline) {
      return {
        activePack: DEFAULT_PACK,
        defaultPack: DEFAULT_PACK,
        packMode: "pinned",
        skinMode: "auto",
        activeSkin: null,
        disabledEnvs: [],
        manualEnv: null,
        lastKnownGoodPack: DEFAULT_PACK,
        lastKnownGoodSkin: null,
        language: null,
      };
    }
    const s = this.getState() || {};
    const validId = (v) => typeof v === "string" && coreRef.value.PACK_ID_PATTERN.test(v);
    let manualEnv = null;
    if (typeof s.manualEnv === "string") {
      if (validId(s.manualEnv)) manualEnv = s.manualEnv;
      else this.warnOnce(`manualEnv:${s.manualEnv}`, `[env] manualEnv 非法，已忽略：${s.manualEnv}`);
    }
    return {
      activePack: validId(s.activePack) ? s.activePack : DEFAULT_PACK,
      defaultPack: validId(s.defaultPack) ? s.defaultPack : DEFAULT_PACK,
      packMode: s.packMode === "auto" ? "auto" : "pinned",
      skinMode: s.skinMode === "pinned" ? "pinned" : "auto",
      activeSkin: validId(s.activeSkin) ? s.activeSkin : null,
      disabledEnvs: Array.isArray(s.disabledEnvs) ? s.disabledEnvs.filter((v) => validId(v)) : [],
      manualEnv,
      lastKnownGoodPack: validId(s.lastKnownGoodPack) ? s.lastKnownGoodPack : DEFAULT_PACK,
      lastKnownGoodSkin: validId(s.lastKnownGoodSkin) ? s.lastKnownGoodSkin : null,
      language: typeof s.language === "string" && /^[a-z]{2}$/.test(s.language) ? s.language : null,
    };
  }
  async init() {
    if (!this.started) {
      await protocol.handle(PROTOCOL, (request) => this.handle(request));
      this.started = true;
    }
    const st = this.normalize();
    const chain = [...new Set([st.activePack, st.lastKnownGoodPack, st.defaultPack, DEFAULT_PACK])];
    let bundle = null;
    let attemptedSkin = null;
    for (const id of chain) {
      try {
        attemptedSkin = id === st.activePack
          ? (st.skinMode === "pinned" ? st.activeSkin : null)
          : (id === st.lastKnownGoodPack ? st.lastKnownGoodSkin : null);
        bundle = this.loadBundle({ pack: id, skin: attemptedSkin });
        break;
      } catch (error) {
        this.log(`[pack] 启动加载 ${id} 失败：${error.message}`);
      }
    }
    if (!bundle) throw new Error("没有可加载的宠物包");
    const effectiveSkin = bundle.skin ? bundle.skin.id : null;
    if (bundle.pack.manifest.id !== st.activePack) {
      // 回退到 lastKnownGood/default 时，把 activeSkin 也写成实际生效值，
      // 避免下次启动继续尝试一个属于旧包、当前无效的皮肤。
      this.patchState({
        activePack: bundle.pack.manifest.id,
        activeSkin: effectiveSkin,
        lastKnownGoodPack: bundle.pack.manifest.id,
        lastKnownGoodSkin: effectiveSkin,
      });
    } else if (attemptedSkin && !bundle.skin) {
      // 包没变但皮肤加载失败：同样把状态对齐到实际生效的基础皮肤。
      this.patchState({ activeSkin: effectiveSkin, lastKnownGoodSkin: effectiveSkin });
    }
    this.install(bundle);
    this.log(`[pack] init pack=${bundle.pack.manifest.id} skin=${effectiveSkin || "-"}`);
  }

  forceCapricornBaseline() {
    this.gateBaseline = true;
    this.allEnvs = [];
    this.envIssues = [];
    this.resolver.reset();
    this.install(this.loadBundle({ pack: DEFAULT_PACK, skin: null }));
  }

  packRoot(id) {
    if (typeof id !== "string" || !coreRef.value.PACK_ID_PATTERN.test(id)) {
      throw new coreRef.value.PackSpecError([coreRef.value.issue("pack", "E_ID", `包 id 非法：${String(id)}`)]);
    }
    for (const root of [this.builtinRoot, this.userRoot]) {
      if (!root || !fs.existsSync(root)) continue;
      let dir;
      try {
        dir = coreRef.value.resolveInside(root, id);
      } catch {
        continue;
      }
      if (fs.existsSync(path.join(dir, "pack.json"))) return dir;
    }
    throw new coreRef.value.PackSpecError([coreRef.value.issue("pack", "E_NOT_FOUND", `找不到包 ${id}`)]);
  }

  loadBundle({ pack, skin }) {
    const loaded = coreRef.value.loadPack(this.packRoot(pack), { requireSprites: true });
    if (loaded.manifest.id !== pack) {
      throw new coreRef.value.PackSpecError([
        coreRef.value.issue("pack.id", "E_PACK_ID", `目录名 ${pack} 与 manifest id ${loaded.manifest.id} 不一致`),
      ]);
    }
    let loadedSkin = null;
    let skinError = null;
    if (skin) {
      try {
        loadedSkin = coreRef.value.loadSkin(loaded, skin);
      } catch (error) {
        this.log(`[pack] 皮肤 ${skin} 被拒绝，回退基础皮肤：${error.message}`);
        this.toast(`皮肤 ${skin} 不可用，已回退基础皮肤`);
        loadedSkin = null;
        skinError = error;
      }
    }
    // 内容扩展包：只读加载已启用项；坏包隔离，不阻断基础包。门禁基线不加载扩展。
    const extensions = [];
    const extensionErrors = [];
    if (this.extensionRoots && this.extensionStoreFile && !this.gateBaseline) {
      try {
        const store = coreRef.value.loadExtensionStore(this.extensionStoreFile);
        const result = coreRef.value.loadEnabledExtensions(loaded, this.extensionRoots, store);
        for (const e of result.errors) extensionErrors.push(e);
        const actionIds = new Set(((loaded.actions && loaded.actions.actions) || []).map((a) => a.id));
        const seenExt = new Set();
        for (const ext of result.loaded) {
          if (seenExt.has(ext.id)) continue;
          const clash = ext.actions.actions.find((a) => actionIds.has(a.id));
          if (clash) {
            extensionErrors.push({ id: ext.id, message: `动作 ${clash.id} 与已加载扩展冲突，已跳过` });
            continue;
          }
          for (const a of ext.actions.actions) actionIds.add(a.id);
          seenExt.add(ext.id);
          extensions.push(ext);
        }
      } catch (error) {
        extensionErrors.push({ id: "*", message: error.message });
      }
    }
    return { pack: loaded, skin: loadedSkin, skinError, extensions, extensionErrors };
  }
  install(bundle, { notify = true } = {}) {
    this.bundle = bundle;
    this.extensions = bundle.extensions || [];
    this.extensionErrors = bundle.extensionErrors || [];
    // 情境必须按当前包重新验证：换包后旧情境可能引用新包没有的状态/behavior。
    if (!this.gateBaseline) this.loadEnvs(bundle.pack.manifest);
    // 有效 manifest：基础/皮肤之后叠加各扩展的新增状态。
    let manifest = bundle.skin ? bundle.skin.merged : bundle.pack.sprites;
    for (const ext of this.extensions) {
      manifest = coreRef.value.mergeExtensionManifest(manifest, ext.sprites);
    }
    this.manifest = manifest;
    this.config = this.finalizeConfig(coreRef.value.buildRuntimeConfig(
      this.effectivePackManifest(bundle.pack.manifest),
      this.activeEnvs(),
      this.mergedActions(bundle.pack.actions),
    ));
    this.targets = this.computeTargets();
    if (notify) this.emitConfig();
  }

  /** 用户称呼覆盖（pet-state.json.identity）；空对象表示全部用包默认。 */
  identity() {
    return readIdentity(this.getState() || {});
  }

  /** 包提供的人格默认值；换包后随 bundle 变化。 */
  identityDefaults() {
    const p = this.bundle && this.bundle.pack && this.bundle.pack.manifest
      && this.bundle.pack.manifest.persona;
    return p && typeof p === "object" ? p : {};
  }

  /** 给面板/门的只读视图：生效值 + 用户覆盖 + 包默认。 */
  identityInfo(override) {
    const id = override || this.identity();
    const p = this.identityDefaults();
    const cfg = this.config || {};
    return {
      petName: typeof cfg.petName === "string" && cfg.petName ? cfg.petName : (id.petName || p.name || ""),
      address: typeof cfg.petAddress === "string"
        ? cfg.petAddress
        : (id.address || p.address || ""),
      petNameOverride: id.petName,
      addressOverride: id.address,
      packPetName: p.name || "",
      packAddress: p.address || "",
    };
  }

  applyIdentity(config) {
    return applyIdentityToConfig(config, this.identity(), this.identityDefaults());
  }

  /** install 与 env tick 共用的合成收口，避免情境每秒重建时冲掉称呼。 */
  finalizeConfig(config) {
    return this.applyIdentity(this.applyLanguage(this.attachRing(config)));
  }

  setIdentity(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { ok: false, error: "bad-identity" };
    }
    const next = { ...this.identity() };
    for (const key of ["petName", "address"]) {
      if (!Object.hasOwn(patch, key)) continue;
      const normalized = normalizeIdentityValue(patch[key]);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      if (normalized.value) next[key] = normalized.value;
      else delete next[key];
    }
    this.patchState({ identity: next });
    if (this.config) {
      // 直接套用本次结果：即使宿主处于「门禁不落盘」模式，配置也要立即生效。
      this.config = applyIdentityToConfig(this.config, next, this.identityDefaults());
      this.emitConfig();
    }
    return { ok: true, identity: this.identityInfo(next) };
  }


  /** 星环目录只看基础包 + 当前启用扩展；宿主合成，packages 不感知星环。 */
  attachRing(config) {
    const base = (this.bundle && this.bundle.pack.actions && this.bundle.pack.actions.actions) || [];
    const extensions = (this.extensions || []).map((ext) => ({
      id: ext.id,
      name: ext.manifest && ext.manifest.name,
      actions: (ext.actions && ext.actions.actions) || [],
    }));
    config.ring = buildRingCatalog({ baseActions: base, extensions });
    return config;
  }

  /** 把扩展新增状态并进包 animations，供 buildRuntimeConfig 生成运行时配置。 */
  effectivePackManifest(base) {
    if (!this.extensions.length) return base;
    const animations = { ...base.animations };
    for (const ext of this.extensions) {
      for (const [state, meta] of Object.entries(ext.sprites.states)) {
        animations[state] = {
          fps: meta.fps,
          loop: meta.loop,
          priority: meta.priority,
          facing: meta.facing,
          ...(meta.next ? { next: meta.next } : {}),
          ...(meta.moveSpeed !== undefined ? { moveSpeed: meta.moveSpeed } : {}),
          ...(meta.swim !== undefined ? { swim: meta.swim } : {}),
        };
      }
    }
    return { ...base, animations };
  }

  /** 动作目录：基础包动作在前，扩展追加；id 冲突者已在 loadBundle 跳过。 */
  mergedActions(baseActions) {
    if (!this.extensions.length) return baseActions;
    const actions = [...((baseActions && baseActions.actions) || [])];
    const seen = new Set(actions.map((a) => a.id));
    for (const ext of this.extensions) {
      for (const action of ext.actions.actions) {
        if (seen.has(action.id)) continue;
        seen.add(action.id);
        // extension：来源标记。渲染器据此给「用户主动启用的资料片」更低的自主门槛
        // （基础内容 0.45 无聊才自己演，资料片 0.22 就愿意秀）——用户装了东西要看得见。
        actions.push({ ...action, extension: ext.id });
      }
    }
    return { specVersion: 1, actions };
  }

  /** 按状态定位 sheet 根：扩展新增状态 → 皮肤覆盖 → 基础包。 */
  sheetLocation(state) {
    if (!this.bundle || !this.bundle.pack.sprites) return null;
    const pick = (manifest) =>
      manifest && manifest.sheets && Object.hasOwn(manifest.sheets, state) ? manifest.sheets[state] : null;
    for (const ext of this.extensions) {
      const sheet = pick(ext.sprites);
      if (sheet) return { root: ext.dir, rel: `sprites/${sheet.file}` };
    }
    if (this.bundle.skin) {
      const sheet = pick(this.bundle.skin.sprites);
      if (sheet) return { root: this.bundle.skin.dir, rel: `sprites/${sheet.file}` };
    }
    const baseSheet = pick(this.bundle.pack.sprites);
    if (baseSheet) return { root: this.bundle.pack.root, rel: `sprites/${baseSheet.file}` };
    return null;
  }

  /** 启用/停用扩展后重建 bundle 并整窗重载（状态集合是结构性变化）。 */
  async refreshExtensions() {
    if (!this.bundle) return { ok: false, error: "not-ready" };
    const pack = this.bundle.pack.manifest.id;
    const skin = this.bundle.skin ? this.bundle.skin.id : null;
    const next = this.loadBundle({ pack, skin });
    this.install(next, { notify: false });
    const ok = await this.reloadRenderer();
    this.emitConfig();
    return { ok };
  }

  extensionStore() {
    return this.extensionStoreFile
      ? coreRef.value.loadExtensionStore(this.extensionStoreFile)
      : { version: 1, enabled: [] };
  }

  extensionList() {
    if (!this.extensionRoots) return [];
    return coreRef.value.listExtensions(this.extensionRoots, this.extensionStore());
  }

  /** 单步片长：帧数 / fps + 600ms，夹到 [1200, 6000]。 */
  extensionStepMs(ext, state) {
    const meta = (this.manifest && this.manifest.states && this.manifest.states[state])
      || (ext.sprites && ext.sprites.states ? ext.sprites.states[state] : null);
    const frames = meta && Number.isFinite(meta.frames) && meta.frames > 0 ? meta.frames : 1;
    const fps = meta && Number.isFinite(meta.fps) && meta.fps > 0 ? meta.fps : 12;
    return Math.max(1200, Math.min(12000, Math.round((frames / fps) * 1000) + 600));
  }

  /** 资料片详情：简介、动作清单与播放步骤；未启用返回 not-enabled。 */
  extensionDetail(id) {
    const ext = this.extensions.find((e) => e.id === id);
    if (!ext) return { ok: false, error: "not-enabled" };
    const baseActions = (this.bundle && this.bundle.pack.actions && this.bundle.pack.actions.actions) || [];
    const actions = ext.actions.actions.map((a) => ({ id: a.id, label: a.label, states: [...a.states] }));
    const own = new Map(ext.actions.actions.map((a) => [a.id, a]));
    const lineOf = (action, state) => {
      const lines = action.lines && action.lines[state];
      return Array.isArray(lines) && lines.length ? lines[0] : "";
    };
    let steps;
    if (ext.story) {
      steps = [];
      for (const s of ext.story.steps) {
        const action = own.get(s.action) || baseActions.find((a) => a.id === s.action);
        // 解析不到动作（扩展被停用/损坏）时跳过该步，不让详情整体失败。
        if (!action) continue;
        const state = s.state || action.states[0];
        steps.push({
          action: s.action,
          label: action.label,
          state,
          line: s.line || lineOf(action, state),
          holdMs: s.holdMs || this.extensionStepMs(ext, state),
        });
      }
    } else {
      steps = ext.actions.actions.map((a) => ({
        action: a.id,
        label: a.label,
        state: a.states[0],
        line: lineOf(a, a.states[0]),
        holdMs: this.extensionStepMs(ext, a.states[0]),
      }));
    }
    // 剧情 v2：详情页按「拍」读脚本，进度从剧情库取（v1 的 steps 投影保留给旧调用方）。
    const entry = this.storyLibrary().find((x) => x.owner && x.owner.id === ext.id) || null;
    return {
      ok: true,
      id: ext.id,
      name: ext.manifest.name,
      intro: (ext.story && ext.story.intro)
        || `这套资料片包含 ${actions.length} 个动作，点击下方动作可单独预览。`,
      actions,
      steps,
      storyKey: entry ? entry.key : null,
      story: entry ? {
        title: entry.title || null,
        total: entry.total,
        progress: entry.progress,
        available: entry.available,
        beats: entry.beats.map((b) => ({ id: b.id, lines: b.lines, action: b.action || null, when: b.when || null })),
      } : null,
      storyError: ext.storyError || undefined,
    };
  }

  /** 显式预览一步：只接受本扩展或基础包的动作，禁止任意状态。 */
  extensionPreview(id, payload) {
    const ext = this.extensions.find((e) => e.id === id);
    if (!ext) return { ok: false, error: "not-enabled" };
    const p = payload && typeof payload === "object" ? payload : {};
    const baseActions = (this.bundle && this.bundle.pack.actions && this.bundle.pack.actions.actions) || [];
    const action = [...baseActions, ...ext.actions.actions].find((a) => a.id === p.action);
    if (!action) return { ok: false, error: "bad-action" };
    const state = typeof p.state === "string" && p.state ? p.state : action.states[0];
    if (!action.states.includes(state)) return { ok: false, error: "bad-state" };
    if (!this.config || !this.config.animations[state]) return { ok: false, error: "bad-state" };
    // 按码点截断，避免 emoji 代理对被切一半。
    const line = typeof p.line === "string"
      ? Array.from(p.line.replace(/[\r\n]+/g, " ").trim()).slice(0, 80).join("")
      : "";
    const holdMs = typeof p.holdMs === "number" && Number.isFinite(p.holdMs)
      ? Math.max(800, Math.min(12000, Math.round(p.holdMs)))
      : this.extensionStepMs(ext, state);
    const win = this.getWin();
    if (!win || win.isDestroyed()) return { ok: false, error: "no-window" };
    win.webContents.send("pet:cmd", {
      type: "action", id: action.id, state, freeze: true, holdMs,
      bubble: line || undefined, tone: "curious", instant: true, force: true,
      ignoreBusy: true, source: "story",
    });
    return { ok: true };
  }

  async installExtension(sourceDir) {
    if (!this.extensionRoots || !this.extensionRoots.user || !this.bundle) {
      return { ok: false, error: "extensions-disabled" };
    }
    try {
      const manifest = coreRef.value.installExtension(sourceDir, this.extensionRoots.user, this.bundle.pack);
      return { ok: true, id: manifest.id, extensions: this.extensionList() };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async uninstallExtension(id) {
    if (!this.extensionRoots || !this.extensionRoots.user) {
      return { ok: false, error: "extensions-disabled" };
    }
    const found = coreRef.value.findExtensionDir(this.extensionRoots, id);
    if (!found) return { ok: false, error: "扩展未安装" };
    if (found.builtin) return { ok: false, error: "内置扩展不可卸载，仅可停用" };
    if (this.extensionStoreFile) coreRef.value.setExtensionEnabled(this.extensionStoreFile, id, false);
    try {
      coreRef.value.uninstallExtension(this.extensionRoots.user, id);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    const r = await this.refreshExtensions();
    return { ok: r.ok, extensions: this.extensionList() };
  }
  reloadRenderer() {
    if (this.failNextReload) {           // 门禁注入的一次性失败（见 extension-switch.js）
      this.failNextReload = false;
      this.log("[pack] reload 被注入失败（门禁）");
      return Promise.resolve(false);
    }
    const win = this.getWin();
    if (!win || win.isDestroyed()) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.readyWaiter = null;
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), READY_TIMEOUT_MS);
      this.readyWaiter = { finish };
      try {
        win.webContents.reload();
      } catch {
        finish(false);
      }
    });
  }

  notifyRendererReady(payload) {
    if (!this.readyWaiter || !this.bundle) return;
    // 用运行时配置的状态集合（可能含扩展新增状态），与渲染器实际加载保持一致。
    const states = Object.keys((this.config && this.config.animations) || this.bundle.pack.manifest.animations);
    const frames = (payload && payload.frames) || {};
    const complete = states.every((s) => {
      const sheet = this.manifest && this.manifest.sheets[s];
      return !!sheet && frames[s] === sheet.frames.length;
    });
    const targetSkin = this.bundle.skin ? this.bundle.skin.id : null;
    const identityOk = !!payload &&
      payload.packId === this.bundle.pack.manifest.id &&
      (payload.skinId ?? null) === targetSkin;
    const modeOk = !!payload && (payload.mode === "webgl" || payload.mode === "flat");
    const sourceOk = !!payload && payload.assetSource === "pack";
    this.readyWaiter.finish(complete && identityOk && modeOk && sourceOk);
  }
  async switchTo(target, meta = {}) {
    if (!this.bundle) return { ok: false, error: "not-ready" };
    if (this.switching) return { ok: false, error: "busy" };
    const curPack = this.bundle.pack.manifest.id;
    const curSkin = this.bundle.skin ? this.bundle.skin.id : null;
    const nextPack = target.pack || curPack;
    const nextSkin = target.skin === undefined ? curSkin : target.skin;
    if (nextPack === curPack && nextSkin === curSkin) return { ok: true, noop: true };

    let next;
    try {
      next = this.loadBundle({ pack: nextPack, skin: nextSkin });
    } catch (error) {
      if (meta.envId) {
        this.disableEnvForSession(meta.envId, `在目标包 ${nextPack} 不可用`);
      }
      this.log(`[pack] 切换被拒绝 ${nextPack}/${nextSkin}：${error.message}`);
      this.toast(`切换失败：${error.message.split("\n")[0]}`);
      return { ok: false, error: error.message };
    }

    const prev = this.bundle;
    this.switching = true;
    if (next.skinError && meta.envId) {
      // 情境指定的皮肤对该包无效：回退基础皮肤，并停用该情境，避免每秒重试换肤。
      this.disableEnvForSession(meta.envId, `在目标包 ${nextPack} 的皮肤 ${nextSkin} 不可用`);
    }
    const key = `${nextPack}|${nextSkin ?? ""}`;
    const restore = async (errorCode, logReason, statePatched) => {
      if (statePatched) {
        // patchState 成功后 computeTargets 才抛错时，把状态也写回 prev，避免状态与 bundle 不一致。
        try {
          this.patchState({
            activePack: prev.pack.manifest.id,
            activeSkin: prev.skin ? prev.skin.id : null,
            lastKnownGoodPack: prev.pack.manifest.id,
            lastKnownGoodSkin: prev.skin ? prev.skin.id : null,
          });
        } catch (error) {
          this.log(`[pack] 恢复原状态失败：${error.message}`);
        }
      }
      // 先停用失败情境，再 install(prev)，保证恢复后的 config 不再包含该情境。
      // 恢复过程统一抑制通知，最后由 emitConfig 只发一次。
      if (meta.envId) this.disableEnvForSession(meta.envId, logReason, { toast: true, notify: false });
      try {
        this.install(prev, { notify: false });
      } catch (error) {
        this.log(`[pack] 恢复原包失败：${error.message}`);
      }
      await this.reloadRenderer();
      this.failedTargets.delete(key);
      this.emitConfig();
      return { ok: false, error: errorCode };
    };

    try {
      try {
        this.install(next, { notify: false });
      } catch (error) {
        this.log(`[pack] 安装 ${nextPack}/${nextSkin} 失败：${error.message}`);
        if (!meta.envId) this.toast(`切换失败：${error.message.split("\n")[0]}`);
        return await restore("install-failed", "安装失败", false);
      }
      // 同包换肤走贴图级热换：失败自动回退整窗重载，保持原有事务语义。
      const canHotSwap = nextPack === curPack && nextSkin !== curSkin;
      let ok = null;
      if (canHotSwap) {
        ok = await this.requestSkinHotSwap();
        if (!ok) {
          this.log("[pack] 热换肤失败，回退整窗重载");
          ok = await this.reloadRenderer();
        }
      } else {
        ok = await this.reloadRenderer();
      }
      if (!ok) return await restore("renderer-timeout", "切换超时", false);
      let statePatched = false;
      try {
        this.patchState({
          activePack: next.pack.manifest.id,
          activeSkin: next.skin ? next.skin.id : null,
          lastKnownGoodPack: next.pack.manifest.id,
          lastKnownGoodSkin: next.skin ? next.skin.id : null,
        });
        statePatched = true;
        // 状态写盘后立即按新策略重算 targets，避免 UI/info 到下一 tick 前仍显示旧目标。
        this.targets = this.computeTargets();
      } catch (error) {
        this.log(`[pack] 切换后更新状态/targets 失败：${error.message}`);
        return await restore("state-update-failed", "状态更新失败", statePatched);
      }
      this.failedTargets.delete(key);
      // 事务收尾：只在 bundle/状态/targets 全部就绪后发一次配置与变更事件。
      this.emitConfig();
      const langState = this.normalize();
      if (langState.language && !this.languages().includes(langState.language)) {
        this.toast(`该包不支持 ${langState.language}，暂时使用默认语言（切回支持的包会恢复）`);
      }
      this.log(`[pack] switched pack=${next.pack.manifest.id} skin=${next.skin ? next.skin.id : "-"}`);
      return { ok: true };
    } finally {
      this.switching = false;
    }
  }
  importFrom(sourceDir) {
    if (typeof coreRef.value.isExternalPetDir === "function" && coreRef.value.isExternalPetDir(sourceDir)) {
      const result = coreRef.value.importExternalPack({ sourceDir, destRoot: this.userRoot });
      this.failedTargets.clear();
      this.log(`[pack] imported external pet ${result.id}`);
      this.emitChanged();
      return result.loaded;
    }
    const loaded = coreRef.value.importPack({ sourceDir, destRoot: this.userRoot });
    // 显式导入成功：清冷却，允许立即尝试相关 target。
    this.failedTargets.clear();
    this.log(`[pack] imported ${loaded.manifest.id}`);
    this.emitChanged();
    return loaded;
  }

  async remove(id) {
    if (typeof id !== "string" || !coreRef.value.PACK_ID_PATTERN.test(id)) {
      return { ok: false, error: "包 id 非法" };
    }
    if (id === DEFAULT_PACK || coreRef.value.RESERVED_PACK_IDS.includes(id)) {
      return { ok: false, error: `内置包 ${id} 不允许卸载` };
    }
    if (!fs.existsSync(path.join(this.userRoot, id, "pack.json"))) {
      const builtin = fs.existsSync(path.join(this.builtinRoot, id, "pack.json"));
      return { ok: false, error: builtin ? `内置包 ${id} 不允许卸载` : `包 ${id} 未安装` };
    }
    if (this.bundle && this.bundle.pack.manifest.id === id) {
      const switched = await this.switchTo({ pack: DEFAULT_PACK, skin: null });
      if (!switched.ok) return switched;
    }
    try {
      coreRef.value.uninstallPack({ id, destRoot: this.userRoot });
    } catch (error) {
      const message = error instanceof coreRef.value.PackSpecError
        ? error.issues.map((i) => i.message).join("；")
        : error.message;
      this.log(`[pack] 卸载 ${id} 失败：${message}`);
      return { ok: false, error: message };
    }
    const st = this.normalize();
    const patch = {};
    if (st.defaultPack === id) patch.defaultPack = DEFAULT_PACK;
    if (st.lastKnownGoodPack === id) {
      patch.lastKnownGoodPack = DEFAULT_PACK;
      patch.lastKnownGoodSkin = null;
    }
    if (Object.keys(patch).length) this.patchState(patch);
    // sessionDisabled 存的是情境 id，不是包 id；这里按 override.pack 清理指向被删包的情境。
    for (const { env } of this.allEnvs) {
      if (env.override.pack === id) {
        this.disableEnvForSession(env.id, `指向已卸载的包 ${id}`, { notify: false });
      }
    }
    this.failedTargets.clear();
    this.log(`[pack] removed ${id}`);
    this.emitChanged();
    return { ok: true };
  }
}

Object.assign(
  PackHost.prototype,
  require("./skin.js"),
  require("./env.js"),
  require("./protocol.js"),
  require("./icons.js"),
  require("./interactions.js"),
  require("./actions.js"),
  require("./story.js"),
  require("./extension-switch.js"),
);

module.exports = { PackHost, PROTOCOL, DEFAULT_PACK };
