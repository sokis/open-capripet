// 穿透命中掩码。
//
// 以前每个状态只取首帧 alpha：挥手 / 跳跃时露出的手臂、尾巴落在首帧掩码之外，
// 穿透模式下光标移到这些可见像素上会被判成空白，窗口整块穿透——点不到、也拖不起来。
// 现在把同一状态所有帧的 alpha 叠起来，命中区覆盖整段动画里出现过的像素。
export function buildHitMask(frames, W, H) {
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const cc = c.getContext("2d", { willReadFrequently: true });
  for (const f of frames) cc.drawImage(f, 0, 0, W, H);
  return cc.getImageData(0, 0, W, H).data;
}
