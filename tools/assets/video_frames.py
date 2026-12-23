#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图生视频 → 游戏级精灵序列。

关键：所有帧用【同一个】缩放与平移基准贴到 256 画布，保留视频自带的
跳跃、摆动、squash&stretch；绝不逐帧按各自 bbox 对齐（那会把动作全抹平）。
循环状态用 diff(末帧,首帧) 搜最平滑的接缝，做单向循环而非 A→B→A 往返。
"""
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pipeline import frame_diff_ratio  # 与 G2 门禁完全同源的判据

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
VIDEO = WORK / "video"
PET = ROOT / "assets" / "pet"
BACKUP = WORK / "tween"
CANVAS = 256
ANCHOR_X, ANCHOR_Y = 128, 236
TARGET_H = 196          # 主体在画布里的基准高度，给跳跃留头部余量
BG_TOL = 20             # 白底容差（视频帧 250~253）
ALPHA_THRESH = 25

# 状态 -> 视频目录、帧区间（None = 全部）、循环与否
SOURCES = {
    "idle":     ("idle",  None,      True),
    "walk":     ("walk",  None,      True),
    "greet":    ("greet", None,      False),
    "interact": ("greet", (9, 48),   False),   # 取举手挥手段作为互动动作
    "drag":     ("drag",  None,      True),
    "drop":     ("greet", (46, 62),  False),   # 落地压缩 + 回弹，用真实动作帧
    # --- 原子动作：从同一批视频里切出语义不同的单向片段，供行为链自由编排 ---
    # 每个片段只放一次、不做 A→B→A 往返；配合程序化微形变产生组合爆炸
    "crouch":     ("greet", (0, 12),  False),  # f00-11 下沉蓄力（cy 52→71）
    "cheer":      ("greet", (11, 32), False),  # f12-31 举手跃起（cy 45 最高点）
    "land":       ("greet", (32, 46), False),  # f32-43 落地回弹（cy 74）
    "look_left":  ("drag",  (7, 31),  False),  # 左倾张望（cx 58）
    "look_right": ("drag",  (31, 53), False),  # 右倾张望（cx 70）
    "rise":       ("idle",  (7, 30),  False),  # 上浮 / 伸懒腰（cy 49.8）
    "sink":       ("idle",  (31, 51), False),  # 下沉 / 叹气（cy 55.3）
    "dash":       ("walk",  (7, 38),  False),  # 横向冲刺（宽度 111）
}


def cutout_white(im: Image.Image) -> Image.Image:
    """从画布边缘泛洪删除白底；角色内部白色羊毛（不连通）保留。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    corners = np.stack([rgb[0, 0], rgb[0, -1], rgb[-1, 0], rgb[-1, -1]])
    bg = np.median(corners, axis=0)
    cand = np.all(np.abs(rgb - bg) <= BG_TOL, axis=2)

    reached = np.zeros(cand.shape, dtype=bool)
    reached[0, :] = cand[0, :]
    reached[-1, :] = cand[-1, :]
    reached[:, 0] = cand[:, 0]
    reached[:, -1] = cand[:, -1]
    while True:
        exp = reached.copy()
        exp[1:, :] |= reached[:-1, :]
        exp[:-1, :] |= reached[1:, :]
        exp[:, 1:] |= reached[:, :-1]
        exp[:, :-1] |= reached[:, 1:]
        new = exp & cand
        if np.array_equal(new, reached):
            break
        reached = new

    alpha = np.where(reached, 0, 255).astype(np.uint8)
    # 贴着透明区的浅白杂边：按与背景色的距离削弱 alpha，去掉白毛边
    a = alpha.copy()
    edge = np.zeros(a.shape, dtype=bool)
    edge[:, 1:] |= reached[:, :-1]
    edge[:, :-1] |= reached[:, 1:]
    edge[1:, :] |= reached[:-1, :]
    edge[:-1, :] |= reached[1:, :]
    edge &= ~reached
    dist = np.max(np.abs(rgb - bg), axis=2)
    near = np.clip(1.0 - (dist - 12) / 40.0, 0, 1)
    a[edge] = (a[edge] * (1 - near[edge] * 0.9)).astype(np.uint8)

    rgba = np.dstack([rgb.astype(np.uint8), a])
    out = Image.fromarray(rgba, "RGBA")
    out.putalpha(out.getchannel("A").filter(ImageFilter.GaussianBlur(0.4)))
    return out


def bbox_of(im: Image.Image):
    a = np.asarray(im.getchannel("A"))
    ys, xs = np.where(a > ALPHA_THRESH)
    if not len(xs):
        return None
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def frame_diff(a: Image.Image, b: Image.Image) -> float:
    aa = np.asarray(a.convert("RGB"), dtype=np.int16)
    bb = np.asarray(b.convert("RGB"), dtype=np.int16)
    ma = np.asarray(a.getchannel("A")) > ALPHA_THRESH
    mb = np.asarray(b.getchannel("A")) > ALPHA_THRESH
    m = ma | mb
    if not m.any():
        return 0.0
    return float(np.abs(aa[m] - bb[m]).mean())


def load_frames(state: str, src: str, rng):
    files = sorted((VIDEO / src / "frames12").glob("*.png"))
    if rng:
        files = files[rng[0]:rng[1]]
    out = []
    for f in files:
        im = Image.open(f).convert("RGB")
        im = im.resize((512, 512), Image.LANCZOS)
        out.append(cutout_white(im))
    return out


def drop_static(raw, thresh=0.012):
    """视频开头常有 1~3 帧完全静止，留着会被判伪动画，也会让动作起步发愣。
    判据直接复用 G2 门禁的二值化差异率，避免两套标准对不上。"""
    out = [raw[0]]
    for f in raw[1:]:
        if frame_diff_ratio(out[-1], f) > thresh:
            out.append(f)
    return out


def compose(raw_frames, base_bbox):
    """统一变换：所有帧用同一 scale/offset，帧间位移原样保留。"""
    l, t, r, b = base_bbox
    ref_h = b - t
    ref_cx = (l + r) / 2
    scale = TARGET_H / ref_h
    ox = ANCHOR_X - ref_cx * scale
    oy = ANCHOR_Y - b * scale
    out = []
    for im in raw_frames:
        w, h = im.size
        nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
        rs = im.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(rs, (round(ox), round(oy)), rs)
        out.append(canvas)
    return out


def find_loop(frames):
    """单向循环：以首帧为基准，取 diff(末,首) 最小且长度足够的一段。"""
    n = len(frames)
    if n < 8:
        return frames
    best_i, best_d = n - 1, float("inf")
    for i in range(max(8, n // 2), n):
        d = frame_diff(frames[0], frames[i])
        if d < best_d:
            best_i, best_d = i, d
    return frames[:best_i + 1], best_i, best_d


def main():
    if not BACKUP.exists():
        shutil.copytree(PET, BACKUP)
        print(f"[video] 旧帧已备份 -> {BACKUP}")

    # 用 idle 视频的中位 bbox 作为全局基准，保证跨状态比例一致
    idle_raw = load_frames("idle", "idle", None)
    bbs = [b for b in (bbox_of(f) for f in idle_raw) if b]
    base = tuple(int(np.median([b[i] for b in bbs])) for i in range(4))
    print(f"[video] 全局基准 bbox={base} 高度={base[3]-base[1]}")

    produced = {}
    for state, (src, rng, loop) in SOURCES.items():
        raw = idle_raw if state == "idle" else load_frames(state, src, rng)
        frames = compose(raw, base)
        frames = drop_static(frames)
        seam = "-"
        if loop:
            frames, i, d = find_loop(frames)
            seam = f"seam={d:.1f} @frame{i}"
        d = PET / state
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True)
        for i, im in enumerate(frames):
            im.save(d / f"frame_{i:03d}.png")
        produced[state] = len(frames)
        print(f"[video] {state}: {len(frames)} 帧  {seam}")

    # sleep：沿用已有的闭眼睡姿 8 帧（睡觉本就是微动循环）
    if (BACKUP / "sleep").exists():
        d = PET / "sleep"
        if d.exists():
            shutil.rmtree(d)
        shutil.copytree(BACKUP / "sleep", d)
        produced["sleep"] = len(list(d.glob("*.png")))
        print(f"[video] sleep: {produced['sleep']} 帧（沿用睡姿循环）")

    print(f"[video] 完成 {produced}")


if __name__ == "__main__":
    main()
