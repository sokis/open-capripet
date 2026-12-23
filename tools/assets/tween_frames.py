#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""给桌宠帧资产做真正的运动补偿补间（in-between / tween）。

问题：原来每个状态只有 2 张不同姿态，按 fps 硬切 + 末帧直接跳回首帧，
看起来是机械乒乓。本脚本用稀疏块匹配光流估计 A→B 的位移场，双向 warp
生成 3 张中间帧，再排成 ping-pong 闭合序列（A→B→A），消除回程跳变。

幂等：原始 2 帧只备份一次到 work/original/<state>/，之后始终从备份重建。
"""
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
PET = ROOT / "assets" / "pet"
ORIGINAL = WORK / "original"
SMALL = 128          # 光流计算分辨率（256 的一半）
BLOCK = 8            # 块大小（small 空间）
SEARCH = 6           # 搜索半径（small 空间）
STEPS = (0.25, 0.5, 0.75)


def load_rgba(p):
    return np.asarray(Image.open(p).convert("RGBA"), dtype=np.float32)


def save_rgba(arr, p):
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA").save(p)


def premul(im):
    a = im[..., 3:4] / 255.0
    return np.concatenate([im[..., :3] * a, im[..., 3:4]], axis=2)


def unpremul(im):
    a = np.maximum(im[..., 3:4], 1e-5) / 255.0
    return np.concatenate([np.clip(im[..., :3] / a, 0, 255), im[..., 3:4]], axis=2)


def down(im, size):
    return np.asarray(Image.fromarray(im.astype(np.uint8), "RGBA")
                      .resize((size, size), Image.BILINEAR), dtype=np.float32)


def compute_flow(pa, pb):
    """稀疏块匹配：返回 small 空间 (gy,gx,2) 位移场，pa/pb 为 premultiplied RGBA。"""
    # 只在有内容的区域比较，透明背景不参与 SAD
    ga = pa[..., :3].mean(axis=2) * (pa[..., 3] / 255.0)
    gb = pb[..., :3].mean(axis=2) * (pb[..., 3] / 255.0)
    h, w = ga.shape
    gy, gx = h // BLOCK, w // BLOCK
    flow = np.zeros((gy, gx, 2), np.float32)

    for by in range(gy):
        for bx in range(gx):
            y0, x0 = by * BLOCK, bx * BLOCK
            patch = ga[y0:y0 + BLOCK, x0:x0 + BLOCK]
            strength = np.abs(patch).mean()
            if strength < 2.0:      # 纯背景块不需要运动
                continue
            best, bdx, bdy = 1e18, 0, 0
            for dy in range(-SEARCH, SEARCH + 1):
                yy = y0 + dy
                if yy < 0 or yy + BLOCK > h:
                    continue
                for dx in range(-SEARCH, SEARCH + 1):
                    xx = x0 + dx
                    if xx < 0 or xx + BLOCK > w:
                        continue
                    d = np.abs(gb[yy:yy + BLOCK, xx:xx + BLOCK] - patch).mean()
                    # 轻微惩罚大位移，抑制噪点乱跳
                    d += 0.06 * (abs(dx) + abs(dy))
                    if d < best:
                        best, bdx, bdy = d, dx, dy
            flow[by, bx] = (bdx, bdy)

    # 3x3 均值平滑位移场，避免块边界撕裂
    pad = np.pad(flow, ((1, 1), (1, 1), (0, 0)), mode="edge")
    smooth = np.zeros_like(flow)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            smooth += pad[1 + dy:1 + dy + gy, 1 + dx:1 + dx + gx]
    return smooth / 9.0


def upsample_flow(flow, size):
    """位移场放大到 256 空间（值也要 ×2）。"""
    out = np.zeros((size, size, 2), np.float32)
    scale = size / SMALL
    for c in range(2):
        ch = Image.fromarray(flow[..., c] * scale, mode="F").resize((size, size), Image.BILINEAR)
        out[..., c] = np.asarray(ch, dtype=np.float32)
    return out


def warp(im, flow, scale):
    """backward bilinear warp：out(x) = im(x - scale*flow(x))。"""
    h, w = im.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    sy = np.clip(yy - scale * flow[..., 1], 0, h - 1.001)
    sx = np.clip(xx - scale * flow[..., 0], 0, w - 1.001)
    y0, x0 = sy.astype(np.int32), sx.astype(np.int32)
    fy, fx = (sy - y0)[..., None], (sx - x0)[..., None]
    y1, x1 = np.minimum(y0 + 1, h - 1), np.minimum(x0 + 1, w - 1)
    top = im[y0, x0] * (1 - fx) + im[y0, x1] * fx
    bot = im[y1, x0] * (1 - fx) + im[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def interp(pa, pb, flow, t):
    """A→B 在 t 时刻的双向运动补偿插值。"""
    wa = warp(pa, flow, 0.5 * t)
    wb = warp(pb, flow, -0.5 * (1 - t))
    return (1 - t) * wa + t * wb


def build_state(state_dir: Path):
    src = ORIGINAL / state_dir.name
    src.mkdir(parents=True, exist_ok=True)
    a_src, b_src = src / "frame_000.png", src / "frame_001.png"

    if not a_src.exists():
        cur = sorted(state_dir.glob("*.png"))
        if len(cur) < 2:
            print(f"[tween] {state_dir.name}: 单帧状态，跳过")
            return
        shutil.copyfile(cur[0], a_src)
        shutil.copyfile(cur[1], b_src)

    A, B = load_rgba(a_src), load_rgba(b_src)
    pa, pb = premul(A), premul(B)
    flow_s = compute_flow(down(pa, SMALL), down(pb, SMALL))
    flow = upsample_flow(flow_s, A.shape[0])
    motion = float(np.abs(flow_s).mean())

    forward = [pa] + [interp(pa, pb, flow, t) for t in STEPS] + [pb]
    backward = [interp(pb, pa, -flow, t) for t in STEPS]   # 回程用反向流，避免纯倒放的机械感
    seq = forward + backward

    for f in state_dir.glob("*.png"):
        f.unlink()
    for i, im in enumerate(seq):
        save_rgba(unpremul(im), state_dir / f"frame_{i:03d}.png")
    print(f"[tween] {state_dir.name}: 2 -> {len(seq)} 帧  flow={motion:.2f}px")


def main():
    for d in sorted(PET.iterdir()):
        if d.is_dir() and len(list(d.glob("*.png"))) >= 1:
            build_state(d)
    print("[tween] 完成：运行时按连续时间在相邻帧间再做一次插值 → 60fps 无级过渡")


if __name__ == "__main__":
    main()
