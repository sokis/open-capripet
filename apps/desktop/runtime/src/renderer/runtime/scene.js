// runtime/scene.js — Three.js 场景、着色器与雪碧图纹理。

import { state, assetUrl } from "./state.js";
import { loadImage, reloadPersonaLines } from "./media.js";
import { assessFrameQuality, calibrateExternalGait, formatQualityWarnings } from "./frame-quality.js";
import { buildHitMask } from "./hit-mask.js";
import { renderResolution } from "../../../dist/vendor/renderer/pet-render-util.js";

// 单图集：manifest 里同一 asset 键的多个 state 共享同一张整图，只解码一次；
// WeakMap 挂在本次 manifest 对象上，换包/热换肤拿到新 manifest 时会自然重载。
const atlasImages = new WeakMap();

async function atlasImageFor(manifest, st, sheet) {
  const assetKey = sheet.asset;
  if (!assetKey) {
    return loadImage(assetUrl(`sprites/${st}/${sheet.file}`, `assets/sprites/${sheet.file}`));
  }
  let cache = atlasImages.get(manifest);
  if (!cache) {
    cache = new Map();
    atlasImages.set(manifest, cache);
  }
  let pending = cache.get(assetKey);
  if (!pending) {
    pending = loadImage(assetUrl(`sprites/${st}/${sheet.file}`, `assets/sprites/${sheet.file}`));
    cache.set(assetKey, pending);
  }
  return pending;
}

export function sprite() {
  return state.kernel.capabilities.get("sprite.provider") || state.spriteState;
}

export function disposeTex(img) {
  const t = state.texCache.get(img);
  if (t) {
    try { t.dispose(); } catch { /* 已释放 */ }
    state.texCache.delete(img);
  }
}

export function createSpriteProvider(id, manifest) {
  const provider = { id, frames: {}, masks: {}, looks: [], walkLeft: [], quality: null, gaitCalibration: null };
  provider.prepare = async () => {
    const states = Object.keys(state.config.animations);
    const nextFrames = {};
    const nextMasks = {};
    for (const st of states) {
      let list;
      try {
        list = await framesFromAtlas(manifest, st);
      } catch (e) {
        throw new Error(`状态 ${st} 贴图加载失败：${e.message || e}`);
      }
      if (!list.length) throw new Error(`状态 ${st} 没有帧`);
      nextFrames[st] = list;
      nextMasks[st] = buildHitMask(list, state.W, state.H);
    }
    provider.frames = nextFrames;
    provider.masks = nextMasks;
    // 多方向注视帧与 states 共用整图；缺失/失败时不阻断换肤，只是退回普通 idle 帧。
    try {
      provider.looks = await looksFromManifest(manifest);
    } catch (e) {
      console.warn("[pet] look 帧加载失败（注视禁用）：", e);
      provider.looks = [];
    }
    // 向左走优先用原图 running-left 行（官方按左右两行分别绘制）；没有时渲染器照旧镜像 walk。
    try {
      provider.walkLeft = await walkLeftFromManifest(manifest);
    } catch (e) {
      console.warn("[pet] walkLeft 帧加载失败（回退镜像 walk）：", e);
      provider.walkLeft = [];
    }
    provider.quality = assessFrameQuality({ ...nextFrames, walkLeft: provider.walkLeft });
    if (!provider.quality.ok) {
      console.warn("[pet] 素材质量提示：" + formatQualityWarnings(provider.quality));
    }
    provider.gaitCalibration = calibrateExternalGait(
      state.config,
      provider.quality,
      (state.P && state.P.w) || window.innerWidth || 160,
    );
  };
  provider.dispose = () => {
    for (const list of Object.values(provider.frames)) {
      for (const img of list) disposeTex(img);
    }
    for (const look of provider.looks || []) disposeTex(look.img);
    for (const img of provider.walkLeft || []) disposeTex(img);
  };
  return provider;
}

export async function bootKernelPlugins() {
  const overlay = await state.kernel.plugins.activate({
    id: "overlay-weather",
    version: "1.0.0",
    apiVersion: PetKernel.API_VERSION,
    capabilities: ["render.overlay"],
    permissions: ["render.overlay"],
    setup: (ctx) => {
      const sub = ctx.kernel.capabilities.register("render.overlay", {
        id: "weather-fx",
        render: (now, dt, w, h) => state.weatherFX.render(now, dt, w, h),
        dispose: () => state.weatherFX.setWeather(null),
      });
      ctx.onDispose(() => sub.dispose());
    },
  });
  if (!overlay.ok) console.warn("[kernel] overlay 插件激活失败：", overlay.error);
  const spritePlugin = await state.kernel.plugins.activate({
    id: "sprite-core",
    version: "1.0.0",
    apiVersion: PetKernel.API_VERSION,
    capabilities: ["sprite.provider"],
    permissions: ["sprite.provider"],
    setup: (ctx) => {
      const sub = ctx.kernel.capabilities.register("sprite.provider", state.spriteState);
      ctx.onDispose(() => sub.dispose());
    },
  });
  if (!spritePlugin.ok) console.warn("[kernel] sprite 插件激活失败：", spritePlugin.error);
}

export async function hotSwapSkin(payload) {
  try {
    // 门禁专用的回退路径测试钩子；生产不会下发 forceFail
    if (payload && payload.forceFail) throw new Error("forced hotswap failure");
    const manifest = await readAtlasManifest();
    const next = createSpriteProvider(`skin:${(payload && payload.skinId) || "?"}`, manifest);
    const result = await state.kernel.capabilities.replace("sprite.provider", next);
    if (!result.ok) throw new Error(result.error || "贴图替换失败");
    for (const key of Object.keys(state.viewFrames)) delete state.viewFrames[key];
    for (const key of Object.keys(state.viewMasks)) delete state.viewMasks[key];
    await reloadPersonaLines();
    state.HOTSWAP.count += 1;
    state.HOTSWAP.lastAt = Date.now();
    state.HOTSWAP.skinId = payload && payload.skinId ? payload.skinId : null;
    window.petAPI.rendererHotswap?.({
      ok: true,
      packId: state.packInfo ? state.packInfo.packId : null,
      skinId: state.HOTSWAP.skinId,
      frames: Object.fromEntries(Object.entries(sprite().frames).map(([k, v]) => [k, v.length])),
    });
  } catch (error) {
    window.petAPI.rendererHotswap?.({ ok: false, error: String(error && error.message ? error.message : error) });
  }
}

export function texOf(img) {
  let t = state.texCache.get(img);
  if (!t) {
    t = new THREE.Texture(img);
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    state.texCache.set(img, t);
  }
  return t;
}

// 小窗保持原渲染预算；宠物窗口变大时把 drawing buffer 提到设备像素，避免再次被 CSS 拉伸。
export function fitGLResolution() {
  const g = state.GL;
  if (!g || !g.ok || !g.renderer) return;
  const c = state.canvas;
  const res = renderResolution({
    width: c.clientWidth || state.P.w || state.W,
    height: c.clientHeight || state.P.h || state.H,
    logical: state.W,
    dpr: state.DPR,
  });
  g.renderer.setPixelRatio(res.pixelRatio);
  g.renderer.setSize(res.width, res.height, false);
}

export function initGL() {
  if (typeof THREE === "undefined") return false;
  try {
    const glAttrs = { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false };
    const gl = state.canvas.getContext("webgl2", glAttrs)
            || state.canvas.getContext("webgl", glAttrs);
    if (!gl) return false;
    const renderer = new THREE.WebGLRenderer({
      canvas: state.canvas, context: gl, alpha: true, antialias: true,
      premultipliedAlpha: true, preserveDrawingBuffer: false
    });
    renderer.setPixelRatio(state.DPR);
    renderer.setSize(state.W, state.H, false);
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10);
    camera.position.z = 3.6;

    const U = {
      uTexA: { value: null }, uTexB: { value: null }, uTexPrev: { value: null },
      uMix: { value: 0 }, uFlip: { value: 0 }, uXFade: { value: 0 },
      uTime: { value: 0 }, uTexel: { value: new THREE.Vector2(1 / state.W, 1 / state.H) },
      uLightDir: { value: new THREE.Vector3(-0.45, 0.62, 0.65).normalize() },
      uLightAmt: { value: 1 }, uRim: { value: 0.55 }, uHover: { value: 0 },
      uBreath: { value: 0 }, uSquash: { value: 0 }, uPoke: { value: 0 },
      uTilt: { value: 0 }, uBob: { value: 0 }, uWalk: { value: 0 },
      uPhase: { value: 0 }, uStretch: { value: 0 },
      uLean: { value: 0 }, uNod: { value: 0 }, uShake: { value: 0 },
      uHop: { value: 0 }, uPuff: { value: 0 }, uWag: { value: 0 },
      uSpin: { value: 0 }, uSquint: { value: 0 }, uGlow: { value: 0 },
      uParallax: { value: new THREE.Vector2(0, 0) }, uDepth: { value: 1 },
      uGaze: { value: new THREE.Vector2(0, 0) }, uSecond: { value: 1 },
      uEnter: { value: 0 },
      uTech: { value: 1 }, uNight: { value: 0 }, uProx: { value: 0 },
      uMoodWarm: { value: 0.5 }, uMoodEnergy: { value: 0.34 }, uMoodOn: { value: 0 }
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: U, vertexShader: state.VERT, fragmentShader: state.FRAG,
      transparent: true, premultipliedAlpha: true,
      depthWrite: false, depthTest: false, side: THREE.FrontSide
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 2.1, 32, 32), mat);
    mesh.renderOrder = 2;
    scene.add(mesh);

    const shadowMat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0.38 } },
      vertexShader: state.SHADOW_VERT, fragmentShader: state.SHADOW_FRAG,
      transparent: true, premultipliedAlpha: true,
      depthWrite: false, depthTest: false
    });
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 0.42), shadowMat);
    shadow.position.set(0, -0.84, -0.12);
    shadow.renderOrder = 1;
    scene.add(shadow);

    Object.assign(state.GL, { ok: true, renderer, scene, camera, mesh, shadow, U, shadowMat });
    fitGLResolution();
    return true;
  } catch (e) {
    console.warn("[pet] WebGL init failed, fallback to 2D:", e);
    return false;
  }
}

export function initFlat() {
  // 独立替换 canvas：同一元素拿过 webgl 上下文后不能再取 2d
  const c = document.createElement("canvas");
  c.id = "petCanvas";
  c.width = state.W * state.DPR; c.height = state.H * state.DPR;
  c.style.cssText = "display:block;width:100%;height:100%";
  state.canvas.replaceWith(c);
  state.canvas = c;
  state.ctx2d = c.getContext("2d");
  state.ctx2d.setTransform(state.DPR, 0, 0, state.DPR, 0, 0);
}

export async function readAtlasManifest() {
  const res = await fetch(assetUrl("sprites/manifest.json", "assets/sprites/manifest.json"));
  if (!res.ok) throw new Error("atlas manifest HTTP " + res.status);
  return await res.json();
}

export async function framesFromAtlas(manifest, st) {
  const sheet = manifest.sheets && manifest.sheets[st];
  if (!sheet) throw new Error("atlas missing state " + st);
  const img = await atlasImageFor(manifest, st, sheet);
  if (img.naturalWidth !== sheet.width || img.naturalHeight !== sheet.height) {
    throw new Error("atlas size mismatch " + st);
  }
  return sheet.frames.map((f) => cellToCanvas(img, f));
}

/** 把图集里的一个单元格等比 fit 进 256 画布；原生 256×256 不缩放，192×208 等外部格式绝不拉伸。 */
function cellToCanvas(img, cell) {
  const c = document.createElement("canvas");
  c.width = state.W; c.height = state.H;
  const scale = Math.min(state.W / cell.w, state.H / cell.h);
  const dw = cell.w * scale, dh = cell.h * scale;
  c.getContext("2d").drawImage(
    img, cell.x, cell.y, cell.w, cell.h,
    (state.W - dw) / 2, (state.H - dh) / 2, dw, dh,
  );
  return c;                                    // canvas 可直接进 texImage2D / drawImage
}

/**
 * 加载多方向注视帧（manifest.looks）。与 states 共用同一张整图与 atlasImages 缓存，
 * 只有 asset 键一致或指向同一文件时才复用；每个 look 也等比 fit 进 256 画布。
 * 返回 [{ angle, img }]；没有 looks 的包返回 []（渲染器据此保持旧行为）。
 */
export async function looksFromManifest(manifest) {
  const def = manifest && manifest.looks;
  if (!def || !Array.isArray(def.frames) || !def.frames.length) return [];
  const fileName = typeof def.file === "string" ? def.file : "atlas.webp";
  const sheets = (manifest && manifest.sheets) || {};
  const anchorState = Object.keys(sheets).find((st) => {
    const sheet = sheets[st];
    if (!sheet) return false;
    return def.asset ? sheet.asset === def.asset : sheet.file === fileName;
  });
  const anchor = anchorState ? sheets[anchorState] : null;
  const img = anchor
    ? await atlasImageFor(manifest, anchorState, anchor)
    : await loadImage(assetUrl(`sprites/${fileName}`, `assets/sprites/${fileName}`));
  if (anchor && (img.naturalWidth !== anchor.width || img.naturalHeight !== anchor.height)) {
    throw new Error("look atlas size mismatch");
  }
  const out = [];
  for (const cell of def.frames) {
    if (!cell || !Number.isFinite(cell.angle)) continue;
    if (![cell.x, cell.y, cell.w, cell.h].every(Number.isFinite)) continue;
    if (cell.x < 0 || cell.y < 0 || cell.w <= 0 || cell.h <= 0) continue;
    if (cell.x + cell.w > img.naturalWidth || cell.y + cell.h > img.naturalHeight) continue;
    out.push({ angle: cell.angle, img: cellToCanvas(img, cell) });
  }
  return out;
}

/**
 * 加载向左移动帧（manifest.walkLeft）。与 looks 共用同一张整图和 atlasImages 缓存；
 * 缺省/失败时返回 []，调用方继续用镜像 walk 帧，不影响旧包。
 */
export async function walkLeftFromManifest(manifest) {
  const def = manifest && manifest.walkLeft;
  if (!def || !Array.isArray(def.frames) || !def.frames.length) return [];
  const fileName = typeof def.file === "string" ? def.file : "atlas.webp";
  const sheets = (manifest && manifest.sheets) || {};
  const anchorState = Object.keys(sheets).find((st) => {
    const sheet = sheets[st];
    if (!sheet) return false;
    return def.asset ? sheet.asset === def.asset : sheet.file === fileName;
  });
  const anchor = anchorState ? sheets[anchorState] : null;
  const img = anchor
    ? await atlasImageFor(manifest, anchorState, anchor)
    : await loadImage(assetUrl(`sprites/${fileName}`, `assets/sprites/${fileName}`));
  if (anchor && (img.naturalWidth !== anchor.width || img.naturalHeight !== anchor.height)) {
    throw new Error("walkLeft atlas size mismatch");
  }
  const out = [];
  for (const cell of def.frames) {
    if (!cell || ![cell.x, cell.y, cell.w, cell.h].every(Number.isFinite)) continue;
    if (cell.x < 0 || cell.y < 0 || cell.w <= 0 || cell.h <= 0) continue;
    if (cell.x + cell.w > img.naturalWidth || cell.y + cell.h > img.naturalHeight) continue;
    out.push(cellToCanvas(img, cell));
  }
  return out;
}
