// capabilities/ring-icons.js — 星环色板与 1bit 姿态记号。
// 核心动作按 action id 映射姿态记号，不用 label 首字；完整短名只出现在悬停标签。
// 宿主图标与动作记号同一套墨线语言。

export const RING_CYAN = "#7FD4FF";
export const RING_AMBER = "#E8AC3A";
export const RING_NAVY = "#0A1428";
export const RING_SILVER = "#C9D6E8";
export const RING_CORAL = "#E87042";

const STROKE = `fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"`;

// 28px 可读的 1bit 姿态：拉伸 / 蹲伏 / 举手 / 挥手 / 点头 / 侧脸独角。
// 原始记号占用面积差异很大（rise 20.1 高、look-away 8.6 宽、more 只有 2.7 高），
// 直接画在圆盘里会显得忽大忽小；下面统一按实测 bbox 缩放进 16×16 光学框
// （中心 14,14），描边交给 CSS 的 non-scaling-stroke 保持 1.6px 不变。
export const RING_MARK_BOX = 16;
export const RING_MARK_CENTER = 14;
export const MARK_BOUNDS = {
  rise: [9.8, 1.9, 8.4, 20.1],
  crouch: [8.2, 11.15, 11.6, 10.85],
  cheer: [7.8, 6.15, 12.4, 15.85],
  greet: [9.4, 4.54, 11.2, 17.46],
  nod: [10.4, 8.2, 9.85, 13.8],
  "look-away": [13.2, 6, 8.6, 16],
  poseidon: [8.8, 2.8, 10.4, 18.7],
  surf: [4, 7.6, 16, 13.6],
  rapids: [4.5, 7.2, 18.5, 14.3],
  bubble: [5.9, 6.8, 14.9, 14.4],
  fish: [4.6, 10.2, 17.8, 7.6],
  summonfish: [3.8, 6.4, 17.2, 14.6],
  heart: [5.5, 6.35, 17, 15.65],
  spin: [7, 4.4, 14, 16.6],
  friends: [4.8, 7, 18.2, 14],
  portal: [6, 5, 16, 18],
  weather: [5.49, 5.5, 16.74, 16.3],
  arsenal: [6.5, 4.8, 15, 16.7],
  beach: [4.8, 3, 18.4, 18.68],
  bikini: [4.5, 10, 16, 11.75],
  "host:chat": [4, 6.5, 20, 15.7],
  "host:notes": [7, 6, 14, 16],
  "host:rest": [9, 5.8, 8.2, 16.4],
  "host:more": [6.65, 12.65, 14.7, 2.7],
  __generic: [6.8, 6.2, 14.4, 15.6],
  __group: [8.9, 8.1, 10.2, 9.2],
};

function fitMark(id, mark) {
  const bb = MARK_BOUNDS[id];
  if (!bb) return mark;
  const [x, y, w, h] = bb;
  const s = Math.min(RING_MARK_BOX / w, RING_MARK_BOX / h);
  const tx = RING_MARK_CENTER - (x + w / 2) * s;
  const ty = RING_MARK_CENTER - (y + h / 2) * s;
  return `<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(4)})">${mark}</g>`;
}

const RAW_MARKS = {
  rise: `<g ${STROKE}><circle cx="14" cy="5.6" r="2.05"/><path d="M14 8.2 v11.2"/><path d="M9.8 13 L14 8.2 L18.2 13"/><path d="M10 22 L14 19.8 L18 22"/><path d="M14 3.2 v-1.3"/></g>`,
  crouch: `<g ${STROKE}><circle cx="14" cy="13.2" r="2.05"/><path d="M9 22 Q11.2 16.2 14 16.2 Q16.8 16.2 19 22"/><path d="M11.2 13.6 L8.2 16.4"/><path d="M16.8 13.6 L19.8 16.4"/></g>`,
  cheer: `<g ${STROKE}><circle cx="14" cy="8.2" r="2.05"/><path d="M7.8 6.2 L14 13.2 L20.2 6.2"/><path d="M14 13.2 v6.4"/><path d="M10.8 22 L14 19.8 L17.2 22"/></g>`,
  greet: `<g ${STROKE}><circle cx="12.4" cy="7.6" r="2.05"/><path d="M12.4 10.1 v7.6 L9.4 22"/><path d="M12.4 13.2 L16.2 16.2"/><path d="M15.6 5.4 Q18.6 3.2 20.6 6.6 Q18.4 8.6 16.6 7.1"/></g>`,
  nod: `<g ${STROKE}><path d="M10.8 8.2 L16.2 13.4"/><circle cx="18.2" cy="15.2" r="2.05"/><path d="M16.2 15.4 L13.2 22"/><path d="M10.4 22 L13.2 20 L15.4 22"/></g>`,
  "look-away": `<g ${STROKE}><circle cx="16.2" cy="11" r="2.5"/><path d="M15.4 8.3 Q18.4 4.2 21.8 7.4"/><path d="M18.6 11 h2.4"/><path d="M16.2 13.7 v6"/><path d="M13.2 22 L16.2 20 L19.2 22"/></g>`,
  // 资料片动作：同样按 id 画 1bit 记号，避免整组资料片都落在同一颗「星」上。
  poseidon: `<g ${STROKE}><path d="M14 4.5v17"/><path d="M8.8 8.8v3.4a5.2 5.2 0 0 0 10.4 0V8.8"/><path d="M8.8 8.8V6.5M19.2 8.8V6.5M14 4.5V2.8"/><path d="M10.2 21.5h7.6"/></g>`,
  surf: `<g ${STROKE}><path d="M4 20c2.8-1.6 5.4-1.6 8 0s5.2 1.6 8 0"/><path d="M6.8 16.2l10.8-8.6"/><path d="M6.4 17.4l2.6-1.7"/></g>`,
  rapids: `<g ${STROKE}><path d="M4.5 7.2c5.6 0 6.8 5 11.7 5 3 0 4.6-1.7 6.8-3.1"/><circle cx="10" cy="17.8" r="3.7"/><path d="M7.2 17.8h5.6"/></g>`,
  bubble: `<g ${STROKE}><circle cx="9.8" cy="13.2" r="3.9"/><circle cx="18.4" cy="9.2" r="2.4"/><circle cx="18" cy="18.4" r="2.8"/></g>`,
  fish: `<g ${STROKE}><path d="M4.6 14c3.8-4.8 9.8-4.8 13.6 0-3.8 4.8-9.8 4.8-13.6 0Z"/><path d="M18.2 14l4.2-3.8v7.6Z"/><circle cx="9.4" cy="13" r=".8" fill="currentColor" stroke="none"/></g>`,
  summonfish: `<g ${STROKE}><path d="M3.8 9.2c2.8-3.2 6.4-3.2 9.2 0-2.8 3.2-6.4 3.2-9.2 0Z"/><path d="M13 9.2l3.2-2.8v5.6Z"/><path d="M8.6 18.2c2.8-3.2 6.4-3.2 9.2 0-2.8 3.2-6.4 3.2-9.2 0Z"/><path d="M17.8 18.2l3.2-2.8v5.6Z"/></g>`,
  heart: `<g ${STROKE}><path d="M14 22S5.5 16.7 5.5 10.7A4.7 4.7 0 0 1 14 8.3a4.7 4.7 0 0 1 8.5 2.4C22.5 16.7 14 22 14 22Z"/></g>`,
  spin: `<g ${STROKE}><path d="M21 14a7 7 0 1 1-2.1-5"/><path d="M18.6 4.4v4.8h-4.8"/></g>`,
  friends: `<g ${STROKE}><circle cx="9.4" cy="9.2" r="2.2"/><circle cx="18.6" cy="9.2" r="2.2"/><path d="M4.8 21c.5-4 2.1-6 4.6-6s4.1 2 4.6 6"/><path d="M13.8 21c.5-4 2.1-6 4.6-6s4.1 2 4.6 6"/></g>`,
  portal: `<g ${STROKE}><ellipse cx="14" cy="14" rx="8" ry="9"/><path d="M14 9.2a4.8 4.8 0 1 0 4.8 4.8"/><circle cx="14" cy="14" r="1.1" fill="currentColor" stroke="none"/></g>`,
  weather: `<g ${STROKE}><path d="M9.4 15.8a3.8 3.8 0 1 1 1.1-7.4 4.8 4.8 0 0 1 9.2 1.6 2.8 2.8 0 0 1-.8 5.8H9.4Z"/><path d="M13.2 17.8l-1.5 4M17.4 17.8l-1.5 4"/></g>`,
  arsenal: `<g ${STROKE}><path d="M6.5 21.5l14.8-15"/><path d="M17.2 4.8l4.2 4.2"/><path d="M21.5 21.5l-14.8-15"/><path d="M10.8 4.8L6.6 9"/></g>`,
  beach: `<g ${STROKE}><path d="M4.8 13.2a9.2 9.2 0 0 1 18.4 0Z"/><path d="M14 13.2v8.2"/><path d="M14 21.4c1.9.8 3.1-.2 3.1-2"/><path d="M9.2 13.2v-1M14 4v-1M18.8 13.2v-1"/></g>`,
  bikini: `<g ${STROKE}><path d="M4.5 21c2-1 4-1 6 0s4 1 6 0 4-1 4 0"/><path d="M9 20v-6l5-4 5 4v6"/><path d="M13 20v-4h2v4"/></g>`,
};

export const ACTION_MARKS = Object.fromEntries(
  Object.entries(RAW_MARKS).map(([id, mark]) => [id, fitMark(id, mark)]),
);

const GENERIC_MARK = fitMark("__generic", `<g ${STROKE}><path d="M14 6.2 L15.3 12.3 L21.2 14 L15.3 15.7 L14 21.8 L12.7 15.7 L6.8 14 L12.7 12.3 Z"/></g>`);
const GROUP_MARK = fitMark("__group", `<g ${STROKE}><circle cx="11" cy="15.2" r="2.1"/><circle cx="17" cy="15.2" r="2.1"/><circle cx="14" cy="10.2" r="2.1"/></g>`);

const RAW_HOST_GLYPHS = {
  "host:chat": `<path d="M7 6.5h14a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H14l-4 3.2V19H7a3 3 0 0 1-3-3V9.5a3 3 0 0 1 3-3z" ${STROKE}/>`,
  "host:notes": `<g ${STROKE}><rect x="7" y="6" width="14" height="16" rx="2"/><path d="M10 11h8M10 15h8M10 19h5"/></g>`,
  // 月牙：大半圆被内侧小弧切出新月，避免被读成叶子。
  "host:rest": `<path d="M17.2 5.8 A8.2 8.2 0 1 0 17.2 22.2 A6.3 6.3 0 1 1 17.2 5.8" ${STROKE}/>`,
  "host:more": `<g ${STROKE}><circle cx="8" cy="14" r="1.35"/><circle cx="14" cy="14" r="1.35"/><circle cx="20" cy="14" r="1.35"/></g>`,
};
export const HOST_GLYPHS = Object.fromEntries(
  Object.entries(RAW_HOST_GLYPHS).map(([id, mark]) => [id, fitMark(id, mark)]),
);

export function actionMark(id) {
  if (!id) return GENERIC_MARK;
  if (id.startsWith("group:")) return GROUP_MARK;
  if (Object.prototype.hasOwnProperty.call(ACTION_MARKS, id)) return ACTION_MARKS[id];
  return GENERIC_MARK;
}

export function hostGlyph(id) {
  return HOST_GLYPHS[id] || HOST_GLYPHS["host:more"];
}

export function slotMark(slot) {
  if (!slot) return GENERIC_MARK;
  if (slot.kind === "host") return hostGlyph(slot.id);
  // 分组卫星用该资料片第一个动作的记号（三叉戟 / 心 / 传送门…），
  // 不再三个分组都画同一个三点簇，悬停前也能区分。
  if (slot.kind === "group" && slot.markId && Object.prototype.hasOwnProperty.call(ACTION_MARKS, slot.markId)) {
    return ACTION_MARKS[slot.markId];
  }
  return actionMark(slot.id);
}
