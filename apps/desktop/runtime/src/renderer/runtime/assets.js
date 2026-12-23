// runtime/assets.js — 素材装载与 G1 校验。

import { state, assetUrl } from "./state.js";
import { loadImage, loadLines } from "./media.js";
import { framesFromAtlas, initFlat, initGL, looksFromManifest, readAtlasManifest, sprite, walkLeftFromManifest } from "./scene.js";
import { assessFrameQuality, calibrateExternalGait, formatQualityWarnings } from "./frame-quality.js";
import { buildHitMask } from "./hit-mask.js";

export async function loadAll() {
  const states = Object.keys(state.config.animations);
  const report = {};
  let ok = true;
  // pack 模式强制 manifest+sheet；legacy 模式保留 ?atlas=1 历史取证入口。
  const atlasMode = state.assetMode === "pack" ||
    new URLSearchParams(location.search).get("atlas") === "1";
  let atlas = null;
  let atlasError = false;
  if (atlasMode) {
    try {
      atlas = await readAtlasManifest();
      state.ASSET_SOURCE = state.assetMode === "pack" ? "pack" : "atlas";
    } catch (e) {
      window.petAPI.rendererError({ reason: "atlas-manifest", message: String(e) });
      atlasError = true;
      ok = false;
    }
  }
  for (const st of states) {
    const list = [];
    if (atlas) {
      try {
        list.push(...await framesFromAtlas(atlas, st));
      } catch (e) {
        window.petAPI.rendererError({ reason: "atlas-frame", state: st, message: String(e) });
        ok = false;
      }
    } else if (!(state.assetMode === "pack" && atlasError)) {
      // pack 的 manifest 坏了不能退回打包内的 capricorn 散帧（会显示错角色），
      // 直接落到下面的 fallback；legacy 失败仍按老逻辑读散帧。
      for (let i = 0; i <= 200; i++) {
        const url = new URL(`../../assets/pet/${st}/frame_${String(i).padStart(3, "0")}.png`, location.href);
        try {
          const img = await loadImage(url.href);
          if (!img.naturalWidth || img.naturalWidth !== state.config.canvas.width) throw new Error("bad frame");
          list.push(img);
        } catch { break; }
      }
    }
    if (!list.length) {
      const fb = await loadImage(assetUrl("fallback.svg", "assets/fallback/pet.svg"));
      list.push(fb);
      ok = false;
      report[st] = "fallback";
    } else report[st] = list.length;
    sprite().frames[st] = list;
    sprite().masks[st] = buildHitMask(list, state.W, state.H);
  }
  // 多方向注视帧（外部宠物 v2）：与 states 共用整图缓存；失败只禁用注视，不阻断启动。
  let looksCount = 0;
  if (atlas) {
    try {
      const looks = await looksFromManifest(atlas);
      sprite().looks = looks;
      looksCount = looks.length;
    } catch (e) {
      console.warn("[pet] look 帧加载失败（注视禁用）：", e);
      sprite().looks = [];
    }
  }
  // 向左走优先使用原图 running-left 行；没有时保持镜像 walk（旧包兼容）。
  let walkLeftCount = 0;
  if (atlas) {
    try {
      const walkLeft = await walkLeftFromManifest(atlas);
      sprite().walkLeft = walkLeft;
      walkLeftCount = walkLeft.length;
    } catch (e) {
      console.warn("[pet] walkLeft 帧加载失败（回退镜像 walk）：", e);
      sprite().walkLeft = [];
    }
  } else {
    sprite().walkLeft = [];
  }
  // 素材质量体检：只报告、不改帧；坏素材应该在导入/验收阶段暴露。
  const quality = assessFrameQuality({ ...sprite().frames, walkLeft: sprite().walkLeft });
  sprite().quality = quality;
  if (!quality.ok) console.warn("[pet] 素材质量提示：" + formatQualityWarnings(quality));
  // 外部宠物按实际脚/腿跨度校准步幅，让跑步循环的步频与地面速度一致；
  // 内置包/手工包没有 autoStride，原样不动。
  const gait = calibrateExternalGait(state.config, quality, (state.P && state.P.w) || window.innerWidth || 160);
  if (gait) sprite().gaitCalibration = gait;
  // v15：加载真实多视角帧序列。缺失某套不阻断运行（自动退回该状态原帧），
  // 但会记进 G1 报告，门禁一眼能看出来。
  const viewReport = {};
  const viewEnabled = !(state.config.viewSets && state.config.viewSets.enabled === false);
  const sets = viewEnabled ? ((state.config.viewSets && state.config.viewSets.sets) || {}) : {};
  if (!viewEnabled) viewReport._disabled = "崩坏素材已停用，移动只用原版正面帧";
  for (const [key, def] of Object.entries(sets)) {
    if (!def || !def.dir) continue;
    if (def.dir === "walk" && sprite().frames.walk) { // 正面直接复用，省一份显存
      state.viewFrames[key] = sprite().frames.walk;
      state.viewMasks[key] = sprite().masks.walk;
      viewReport[key] = sprite().frames.walk.length;
      continue;
    }
    const list = [];
    for (let i = 0; i <= 200; i++) {
      const url = new URL(`../../assets/pet/${def.dir}/frame_${String(i).padStart(3, "0")}.png`, location.href);
      try {
        const img = await loadImage(url.href);
        if (!img.naturalWidth || img.naturalWidth !== state.config.canvas.width) throw new Error("bad frame");
        list.push(img);
      } catch { break; }
    }
    if (!list.length) { viewReport[key] = "missing"; continue; }
    state.viewFrames[key] = list;
    state.viewMasks[key] = buildHitMask(list, state.W, state.H);
    viewReport[key] = list.length;
  }
  // pack 模式统一请求 <state>.txt，语言由 PackHost 按有效语言解析；
  // legacy 仍按 _en 后缀（旧 assets/bubbles 的命名）。
  const legacySuffix = state.assetMode === "legacy" && state.config.language === "en" ? "_en" : "";
  for (const st of states) {
    try {
      let arr = await loadLines(st, state.assetMode === "legacy" ? legacySuffix : "");
      // v21：en 包缺失/空时回退中文，避免切到英文后全站无台词（气泡功能形同虚设）
      if ((!arr || !arr.length) && legacySuffix) arr = await loadLines(st, "");
      if (arr && arr.length) state.lines[st] = arr;
    } catch { /* 无台词也能跑 */ }
  }
  const mode = initGL() ? "webgl" : "flat";
  if (mode === "flat") initFlat();
  window.petAPI.rendererReady({ frames: report, views: viewReport, looks: looksCount, walkLeft: walkLeftCount,
    quality: { ok: quality.ok, warnings: quality.warnings }, gait: sprite().gaitCalibration || null,
    bootId: state.RENDERER_BOOT_ID,
    configVersion: state.config.version, mode, assetSource: state.ASSET_SOURCE,
    packId: state.packInfo ? state.packInfo.packId : null,
    skinId: state.packInfo ? state.packInfo.skinId : null });
  if (!ok) window.petAPI.rendererError({ frames: report, reason: "some states missing, fallback engaged" });
}
