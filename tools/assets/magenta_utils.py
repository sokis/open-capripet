#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""品红底素材工具：清水印 + 边缘泛洪抠图 + 对齐归一化。

桌宠造梦工坊铁律：
  - 不信 transparent，AI 输出的是烘焙品红底；
  - 色相漂移（实测 G 通道 11~82），判据用「R/B 高、G 低」而非硬编码 #FF00FF；
  - 封闭背景区（叉齿间/浪花包围区）flood 够不到，用全局品红判据补刀；
  - 水印是右下角浅色文字，限定区域清除，绝不碰角色本体。
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

CANVAS = 256
ANCHOR_X, ANCHOR_Y = 128, 236
TARGET_H = 196          # 主体基准高度，给动作溢出留余量
ALPHA_THRESH = 25


def is_magenta(rgb):
    """品红判据：R 高、B 高、G 明显低于 R/B。返回 bool 掩码。"""
    r = rgb[..., 0].astype(int)
    g = rgb[..., 1].astype(int)
    b = rgb[..., 2].astype(int)
    return (r > 150) & (b > 150) & (g < 130) & (r - g > 90) & (b - g > 90)


def clear_watermark(img, variant="both"):
    """清除 AI 水印 + 视频模型的单色 padding 块：整块替换为邻近品红。

    水印是粉色文字 (R/B 高、G 中)，会被品红判据误判为背景而残留，
    因此直接把占位块刷成邻近真实背景色——那些区域无角色内容。
      - 生图：右下角 AI生成/WORKBUDDY
      - 视频帧：左上角 AI生成（带圆角边框）
      - 视频帧：右下角单色 padding 块（std<8 的纯色矩形，浪花触边残留）
    variant: "both" | "image" | "video"
    """
    rgb = np.asarray(img.convert("RGB")).copy()
    h, w = rgb.shape[:2]

    def fill_block(x0, y0, x1, y1, sy, color=None):
        if color is None:
            # 从填充区左侧同高度取真实背景色（左侧通常是品红背景）
            sample = rgb[y0:y1, max(0, x0 - 24):x0].reshape(-1, 3)
            # 只保留品红像素求中位数，避免取到主体颜色
            r, g, b = sample[:, 0].astype(int), sample[:, 1].astype(int), sample[:, 2].astype(int)
            mag = (r > 150) & (b > 150) & (r - g > 90) & (b - g > 90)
            sample = sample[mag] if mag.sum() > 50 else sample
            fill = np.median(sample, axis=0).astype(np.uint8)
        else:
            fill = np.array(color, dtype=np.uint8)
        rgb[y0:y1, x0:x1] = fill

    MAGENTA_FILL = (254, 12, 255)   # 固定品红：与 is_magenta 判据严格匹配
    if variant in ("both", "image"):
        fill_block(int(w * 0.86), int(h * 0.90), w, h, int(h * 0.90), MAGENTA_FILL)
    if variant in ("both", "video"):
        fill_block(int(w * 0.008), int(h * 0.012), int(w * 0.135), int(h * 0.092),
                   int(h * 0.10), MAGENTA_FILL)
        # 右下角单色 padding：角最深处 8% 采样区颜色极均匀 => 整块清掉
        # 实测视频模型 padding 块 std≈[2,2,1]，浪花本体 std 数十倍于此
        px0, py0 = int(w * 0.92), int(h * 0.92)
        probe = rgb[py0:, px0:].reshape(-1, 3)
        if len(probe) > 50 and probe.std(axis=0).min() < 10:
            fill_block(int(w * 0.86), int(h * 0.90), w, h, int(h * 0.90), MAGENTA_FILL)
    return Image.fromarray(rgb, "RGB")


def flood_bg(mask):
    """从四边泛洪标记与边界连通的背景区（向量化迭代）。"""
    h, w = mask.shape
    reached = np.zeros_like(mask)
    reached[0, :] = mask[0, :]
    reached[-1, :] = mask[-1, :]
    reached[:, 0] = mask[:, 0]
    reached[:, -1] = mask[:, -1]
    while True:
        exp = reached.copy()
        exp[1:, :] |= reached[:-1, :]
        exp[:-1, :] |= reached[1:, :]
        exp[:, 1:] |= reached[:, :-1]
        exp[:, :-1] |= reached[:, 1:]
        new = exp & mask
        if np.array_equal(new, reached):
            break
        reached = new
    return reached


def remove_edge_blocks(alpha, rgb=None):
    """清除贴画面边缘的矩形截断块（视频生成时浪花/道具触边被切）。

    几何判据：从角落沿边扫描，若连续多行的「贴边实心宽度」恒定（±3px），
    说明该处是被画布边界切断的矩形（浪花主体宽度是渐变的，不会恒定）。
    纯 numpy 向量化，守零第三方依赖。
    """
    h, w = alpha.shape
    solid = alpha > 128

    def right_edge_width(row):
        idx = np.where(row)[0]
        return 0 if not len(idx) else w - int(idx.max()) - 1

    def left_edge_width(row):
        idx = np.where(row)[0]
        return 0 if not len(idx) else int(idx.min()) + 1

    # --- 右下角：从底向上扫，恒定右缘宽度的连续段 ---
    widths = [right_edge_width(solid[y]) for y in range(h)]
    y = h - 1
    while y >= 0 and widths[y] == 0:
        y -= 1
    if y >= 0:
        base = widths[y]
        if 15 <= base <= w * 0.28:   # 截断块宽度范围
            top = y
            while top >= 0 and abs(widths[top] - base) <= 3:
                top -= 1
            height = y - top
            if height >= 20:          # 连续 20+ 行恒定 => 截断矩形
                solid[top + 1:h, w - base:] = False

    # --- 左下角：同理 ---
    widths_l = [left_edge_width(solid[y]) for y in range(h)]
    y = h - 1
    while y >= 0 and widths_l[y] == 0:
        y -= 1
    if y >= 0:
        base = widths_l[y]
        if 15 <= base <= w * 0.28:
            top = y
            while top >= 0 and abs(widths_l[top] - base) <= 3:
                top -= 1
            if y - top >= 20:
                solid[top + 1:h, :base] = False

    # --- 右上角：从上往下扫 ---
    widths = [right_edge_width(solid[y]) for y in range(h)]
    y = 0
    while y < h and widths[y] == 0:
        y += 1
    if y < h:
        base = widths[y]
        if 15 <= base <= w * 0.28:
            bottom = y
            while bottom < h and abs(widths[bottom] - base) <= 3:
                bottom += 1
            if bottom - y >= 20:
                solid[:bottom, w - base:] = False

    # --- 左上角：同理 ---
    widths_l = [left_edge_width(solid[y]) for y in range(h)]
    y = 0
    while y < h and widths_l[y] == 0:
        y += 1
    if y < h:
        base = widths_l[y]
        if 15 <= base <= w * 0.28:
            bottom = y
            while bottom < h and abs(widths_l[bottom] - base) <= 3:
                bottom += 1
            if bottom - y >= 20:
                solid[:bottom, :base] = False

    alpha[~solid] = 0
    return alpha


def keyout(img):
    """品红抠图 → 透明 RGBA。边缘泛洪 + 全局判据补封闭区 + 去毛边 + 清触边截断块。"""
    rgb = np.asarray(img.convert("RGB"), dtype=np.uint8)
    mag = is_magenta(rgb)
    bg = flood_bg(mag)
    # 封闭区（叉齿间等）：全局品红判据直接判背景
    bg |= mag
    alpha = np.where(bg, 0, 255).astype(np.uint8)

    # 贴透明区的浅品红杂边：按与品红的距离削弱 alpha，去白边/粉边
    edge = np.zeros_like(bg)
    edge[:, 1:] |= bg[:, :-1]
    edge[:, :-1] |= bg[:, 1:]
    edge[1:, :] |= bg[:-1, :]
    edge[:-1, :] |= bg[1:, :]
    edge &= ~bg
    r = rgb[..., 0].astype(int)
    g = rgb[..., 1].astype(int)
    b = rgb[..., 2].astype(int)
    dist = np.minimum(np.minimum(r - g, b - g), 255)
    near = np.clip((dist - 45) / 60.0, 0, 1)
    alpha[edge] = (alpha[edge] * near[edge]).astype(np.uint8)

    alpha = remove_edge_blocks(alpha, rgb)

    rgba = np.dstack([rgb, alpha])
    out = Image.fromarray(rgba, "RGBA")
    out.putalpha(out.getchannel("A").filter(ImageFilter.GaussianBlur(0.4)))
    return out


def subject_bbox(img, thresh=ALPHA_THRESH):
    a = np.asarray(img.getchannel("A"))
    ys, xs = np.where(a > thresh)
    if not len(xs):
        return None
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def compose_frames(frames, base_bbox=None):
    """所有帧用同一 scale/offset 贴到 256 画布，保留帧间位移，不做逐帧 bbox 对齐。"""
    if base_bbox is None:
        bbs = [b for b in (subject_bbox(f) for f in frames) if b]
        base_bbox = tuple(int(np.median([b[i] for b in bbs])) for i in range(4))
    l, t, r, b = base_bbox
    ref_h = b - t
    ref_cx = (l + r) / 2
    scale = TARGET_H / ref_h
    ox = ANCHOR_X - ref_cx * scale
    oy = ANCHOR_Y - b * scale
    out = []
    for im in frames:
        w, h = im.size
        nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
        rs = im.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(rs, (round(ox), round(oy)), rs)
        out.append(canvas)
    return out


def frame_diff(a, b):
    aa = np.asarray(a.convert("RGB"), dtype=np.int16)
    bb = np.asarray(b.convert("RGB"), dtype=np.int16)
    ma = np.asarray(a.getchannel("A")) > ALPHA_THRESH
    mb = np.asarray(b.getchannel("A")) > ALPHA_THRESH
    m = ma | mb
    if not m.any():
        return 0.0
    return float(np.abs(aa[m] - bb[m]).mean())


def drop_static(raw, thresh=1.2):
    """丢弃开头完全静止的帧（判伪动画 + 起步发愣）。"""
    out = [raw[0]]
    for f in raw[1:]:
        if frame_diff(out[-1], f) > thresh:
            out.append(f)
    return out


def trim_tail(frames, max_frames=40):
    """限帧：图生视频 5s@24fps≈120 帧，掐头去尾留最有动作的一段。"""
    n = len(frames)
    if n <= max_frames:
        return frames
    start = max(0, n // 6)
    return frames[start:start + max_frames]
