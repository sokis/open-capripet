// runtime/media.js — 图片与人设台词的加载。

import { state, legacyBase } from "./state.js";

export async function loadLines(st, sfx = "") {
  const base = state.assetMode === "pack" ? state.PACK_BASE + "persona/" : legacyBase() + "assets/bubbles/";
  const res = await fetch(`${base}${st}${sfx}.txt`);
  if (!res.ok) return [];
  return (await res.text()).split("\n").map(s => s.trim()).filter(Boolean);
}

// 语言切换后重载全部台词；失败的单个状态保留旧台词，不阻塞界面。
export async function reloadPersonaLines() {
  const suffix = state.assetMode === "legacy" && state.config && state.config.language === "en" ? "_en" : "";
  for (const st of Object.keys((state.config && state.config.animations) || {})) {
    try {
      let arr = await loadLines(st, suffix);
      if ((!arr || !arr.length) && suffix) arr = await loadLines(st, "");
      if (arr && arr.length) state.lines[st] = arr;
    } catch { /* 保持旧台词 */ }
  }
}

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // petpack:// 是独立 origin；不设 crossOrigin，drawImage 后 getImageData / texImage2D 会抛 SecurityError。
    if (String(url).startsWith("petpack://")) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("load fail"));
    img.src = url;
  });
}
