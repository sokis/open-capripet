// panel-portraits.js — 宠物包卡片的真实头像：从 petpack://icon 取首帧 idle，裁成方形 data URL 并缓存。
// 经典脚本（面板从 file:// 加载），无依赖；只负责取图/裁剪/缓存，排版与首字回退由 panel-views.js 负责。
// 任何失败都不向外抛：拿不到头像时缓存失败态，卡片继续显示首字色块。
(() => {
  'use strict';

  const SIZE = 120;           // 输出方形边长（卡片头像 40pt，2x 以上仍清晰）
  const PADDING = 0.09;       // 四周留白占方形边长比例，角色约占 82%
  const ATLAS_DECODE_MAX = 128; // 裁剪前先把整张图集缩到「idle 帧最长边 ≤128px」；全尺寸解码大图集会常驻数百 MB
  const CONCURRENCY = 3;      // 同时进行的取图任务上限
  const DEBOUNCE_MS = 80;     // onUpdate 合并窗口，避免一批头像逐个触发重绘
  const ALPHA_MIN = 16;       // 计入 alpha bbox 的最低透明度
  const OPAQUE_MIN = 128;     // 计入主色统计的最低透明度
  const FALLBACK_TINT = '120,120,120';
  const root = typeof window !== 'undefined' ? window : globalThis;

  // ---------- 纯函数（单测直接调用） ----------

  // 可见像素（alpha ≥ threshold 且 > 0）的最小包围盒；全透明返回 null。
  function alphaBounds(data, width, height, threshold) {
    const minAlpha = Math.max(1, threshold == null ? ALPHA_MIN : Number(threshold) || ALPHA_MIN);
    if (!data || !(width > 0) || !(height > 0) || data.length < width * height * 4) return null;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (data[row + x * 4 + 3] >= minAlpha) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  function clampByte(v) {
    return Math.max(0, Math.min(255, Math.round(v)));
  }

  function accumulate(data, width, x0, y0, x1, y1, minAlpha) {
    let r = 0, g = 0, b = 0, weight = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * width + x) * 4;
        const a = data[i + 3];
        if (a < minAlpha || a === 0) continue;
        r += data[i] * a;
        g += data[i + 1] * a;
        b += data[i + 2] * a;
        weight += a;
      }
    }
    return { r, g, b, weight };
  }

  // 主色：取不透明像素（alpha ≥ 128，按 alpha 加权）的 RGB 均值；没有不透明像素时
  // 退回所有可见像素（alpha ≥ 1）。返回 "r,g,b"（给 CSS rgba(var(--tint),…) 用）。
  function tintFromPixels(data, width, height, bounds) {
    if (!data || !(width > 0) || !(height > 0) || data.length < width * height * 4) return null;
    let x0 = 0, y0 = 0, x1 = width - 1, y1 = height - 1;
    if (bounds) {
      x0 = Math.max(0, Math.floor(bounds.x) || 0);
      y0 = Math.max(0, Math.floor(bounds.y) || 0);
      x1 = Math.min(width - 1, x0 + Math.max(0, Math.floor(bounds.w) || 0) - 1);
      y1 = Math.min(height - 1, y0 + Math.max(0, Math.floor(bounds.h) || 0) - 1);
    }
    if (x1 < x0 || y1 < y0) return null;
    let acc = accumulate(data, width, x0, y0, x1, y1, OPAQUE_MIN);
    if (!acc.weight) acc = accumulate(data, width, x0, y0, x1, y1, 1);
    if (!acc.weight) return null;
    const tint = `${clampByte(acc.r / acc.weight)},${clampByte(acc.g / acc.weight)},${clampByte(acc.b / acc.weight)}`;
    return tint;
  }

  // 把源图里的 bounds（帧内坐标）等比塞进 size×size 方形画布；sx..sh 是源裁剪，
  // dx..dh 是目标绘制矩形；四周至少留 padding 比例。非法输入返回 null。
  function fitBox(bounds, size, padding) {
    if (!bounds || !(size > 0)) return null;
    const w = Number(bounds.w), h = Number(bounds.h);
    if (!(w > 0) || !(h > 0)) return null;
    const pad = Number.isFinite(Number(padding))
      ? Math.max(0, Math.min(0.45, Number(padding)))
      : PADDING;
    const inner = size * (1 - pad * 2);
    const scale = Math.min(inner / w, inner / h);
    const dw = w * scale, dh = h * scale;
    return {
      sx: Number(bounds.x) || 0,
      sy: Number(bounds.y) || 0,
      sw: w,
      sh: h,
      dx: (size - dw) / 2,
      dy: (size - dh) / 2,
      dw,
      dh,
    };
  }

  // ---------- 取图与缓存 ----------

  const cache = new Map();    // packId -> { status: 'pending'|'ready'|'failed', src?, tint? }
  const queue = [];
  let active = 0;
  let updateCb = null;
  let updateTimer = null;

  function iconUrl(packId, file) {
    return `petpack://icon/${encodeURIComponent(packId)}/${file}`;
  }

  // 校验宿主 meta：ok/packId 对应、矩形为整数且在 sheet 内、sheet 固定 atlas.webp。
  function parseMeta(meta, packId) {
    if (!meta || meta.ok !== true || meta.packId !== packId) return null;
    const f = meta.frame, s = meta.sheet;
    if (!f || !s || s.file !== 'atlas.webp') return null;
    const { x, y, w, h } = f;
    const { width, height } = s;
    if (![x, y, w, h, width, height].every(Number.isInteger)) return null;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || width <= 0 || height <= 0) return null;
    if (x + w > width || y + h > height) return null;
    return { frame: { x, y, w, h }, sheet: { file: 'atlas.webp', width, height } };
  }

  async function fetchMeta(packId) {
    if (typeof fetch !== 'function') throw new Error('no-fetch');
    const res = await fetch(iconUrl(packId, 'meta.json'), { cache: 'no-store' });
    if (!res || !res.ok) throw new Error(`meta-http-${res ? res.status : 0}`);
    const meta = parseMeta(await res.json(), packId);
    if (!meta) throw new Error('meta-invalid');
    return meta;
  }

  // 取图集并按 idle 帧尺寸预缩放：capricorn 单图集 5376×5632（全解码约 121MB），
  // 面板只要 120px 头像；createImageBitmap(blob, resize) 缩到帧最长边 128px 再裁剪。
  // 实测（capricorn + 11 个外部包，Electron 44）：全尺寸 Image 解码后渲染进程 +543MB；
  // 预缩放后 +60MB。环境不支持 createImageBitmap 时退回整图 Image，行为不变。
  async function loadAtlasSource(packId, meta) {
    const url = iconUrl(packId, meta.sheet.file);
    if (typeof createImageBitmap === 'function' && typeof fetch === 'function') {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res || !res.ok) throw new Error(`atlas-http-${res ? res.status : 0}`);
        const blob = await res.blob();
        const scale = Math.min(1, ATLAS_DECODE_MAX / Math.max(1, meta.frame.w, meta.frame.h));
        /** @type {ImageBitmapOptions} */
        const opts = { resizeQuality: 'high' };
        if (scale < 1) {
          opts.resizeWidth = Math.max(1, Math.round(meta.sheet.width * scale));
          opts.resizeHeight = Math.max(1, Math.round(meta.sheet.height * scale));
        }
        const bitmap = await createImageBitmap(blob, opts);
        return { img: bitmap, release: () => { if (typeof bitmap.close === 'function') bitmap.close(); } };
      } catch { /* 某些环境不支持 / resize 失败：退回整图 Image 解码 */ }
    }
    const img = await loadImage(url);
    return { img, release: () => { try { img.src = ''; } catch { /* 忽略 */ } } };
  }

  // 跨源图片必须带 crossOrigin=anonymous，否则 canvas 被污染、getImageData 会抛错。
  // 优先等 img.decode()（大图集在后台线程解码，拿到已解码帧再进 canvas）；不支持时退回 onload。
  function loadImage(url) {
    return new Promise((resolve, reject) => {
      if (typeof Image !== 'function') { reject(new Error('no-image')); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (ok) resolve(img); else reject(new Error('image-load-failed'));
      };
      img.onerror = () => done(false);
      img.src = url;
      if (typeof img.decode === 'function') {
        try {
          img.decode().then(() => done(true), () => {
            // 极少数情况下 decode() 拒绝但图片其实已完整可画：回退到 drawImage 同步解码。
            if (img.complete && (img.naturalWidth > 0 || img.width > 0)) done(true);
            else done(false);
          });
        } catch {
          done(false);
        }
      } else {
        img.onload = () => done(true);
      }
    });
  }

  // 帧矩形（图集坐标）→ 实际图像像素坐标；Image 整图与预缩放位图共用。
  function frameRectFor(frame, sheet, imageW, imageH) {
    if (!frame || !sheet || !(imageW > 0) || !(imageH > 0)) return null;
    if (!(sheet.width > 0) || !(sheet.height > 0)) return null;
    const sx = imageW / sheet.width;
    const sy = imageH / sheet.height;
    const x = Math.round(frame.x * sx);
    const y = Math.round(frame.y * sy);
    const w = Math.max(1, Math.round(frame.w * sx));
    const h = Math.max(1, Math.round(frame.h * sy));
    if (x < 0 || y < 0 || x + w > imageW || y + h > imageH) return null;
    return { x, y, w, h };
  }

  function clearCanvas(canvas) {
    if (!canvas) return;
    try { canvas.width = 0; canvas.height = 0; } catch { /* 忽略 */ }
  }

  function renderPortrait(img, meta) {
    if (typeof document === 'undefined' || !document.createElement) throw new Error('no-canvas');
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    if (!(nw > 0) || !(nh > 0)) throw new Error('image-empty');
    const rect = frameRectFor(meta.frame, meta.sheet, nw, nh);
    if (!rect) throw new Error('frame-out-of-image');

    // 先把单帧画到临时画布，读回像素算 alpha bbox 与主色。
    const src = document.createElement('canvas');
    src.width = rect.w;
    src.height = rect.h;
    let out = null;
    try {
      const sctx = src.getContext('2d', { willReadFrequently: true });
      if (!sctx) throw new Error('no-2d-context');
      sctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
      const pixels = sctx.getImageData(0, 0, rect.w, rect.h).data;
      const bounds = alphaBounds(pixels, rect.w, rect.h);
      if (!bounds) throw new Error('empty-frame');
      const tint = tintFromPixels(pixels, rect.w, rect.h, bounds) || FALLBACK_TINT;
      const box = fitBox(bounds, SIZE, PADDING);
      if (!box) throw new Error('bad-bounds');

      // 输出方形透明头像：按 bbox 等比绘制，四周留白；优先 webp，不支持时退 png。
      out = document.createElement('canvas');
      out.width = SIZE;
      out.height = SIZE;
      const octx = out.getContext('2d');
      if (!octx) throw new Error('no-2d-context');
      octx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in octx) octx.imageSmoothingQuality = 'high';
      octx.clearRect(0, 0, SIZE, SIZE);
      octx.drawImage(
        src,
        box.sx, box.sy, box.sw, box.sh,
        box.dx, box.dy, box.dw, box.dh,
      );
      let dataUrl = out.toDataURL('image/webp', 0.92);
      if (!/^data:image\/webp/i.test(dataUrl)) dataUrl = out.toDataURL('image/png');
      if (!/^data:image\//.test(dataUrl)) throw new Error('encode-failed');
      return { src: dataUrl, tint };
    } finally {
      // 显式释放画布后备存储，别等 GC；大图集裁剪时这一步决定面板常驻内存。
      clearCanvas(src);
      clearCanvas(out);
    }
  }

  async function loadPortrait(packId) {
    const meta = await fetchMeta(packId);
    const atlas = await loadAtlasSource(packId, meta);
    try {
      return renderPortrait(atlas.img, meta);
    } finally {
      atlas.release();
    }
  }

  function scheduleUpdate() {
    if (!updateCb || updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = null;
      const cb = updateCb;
      if (typeof cb === 'function') {
        try { cb(); } catch { /* 渲染回调异常不影响缓存 */ }
      }
    }, DEBOUNCE_MS);
  }

  async function runOne(id) {
    active++;
    try {
      const art = await loadPortrait(id);
      cache.set(id, { status: 'ready', src: art.src, tint: art.tint });
      scheduleUpdate();
    } catch {
      cache.set(id, { status: 'failed' });
    } finally {
      active--;
      pump();
    }
  }

  function pump() {
    while (active < CONCURRENCY && queue.length) {
      void runOne(queue.shift());
    }
  }

  // 为 pack:info 里的包排期取头像；已有缓存（成功或失败）不重复取。
  // onUpdate 在至少一张新头像就绪后合并触发（80ms），由调用方决定是否重绘。
  function ensure(packs, onUpdate) {
    try {
      if (typeof onUpdate === 'function') updateCb = onUpdate;
      if (!Array.isArray(packs)) return;
      let added = false;
      for (const p of packs) {
        const id = typeof p === 'string' ? p : (p && typeof p.id === 'string' ? p.id : '');
        if (!id || cache.has(id)) continue;
        cache.set(id, { status: 'pending' });
        queue.push(id);
        added = true;
      }
      if (added) pump();
    } catch { /* 头像加载不能影响面板渲染 */ }
  }

  function get(packId) {
    const entry = cache.get(packId);
    if (!entry || entry.status !== 'ready') return null;
    return { src: entry.src, tint: entry.tint };
  }

  root.PanelPortraits = {
    ensure,
    get,
    // 纯函数：供 node:vm 单测与调试直接调用。
    alphaBounds,
    tintFromPixels,
    fitBox,
    frameRectFor,
  };
})();
