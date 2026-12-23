#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单张 256×256 姿态帧 → 无缝呼吸循环帧序列。

用途：某个状态只有一张可用姿态时（或者两张关键帧姿态差异太大、tween 补间会叠出
重影时），用呼吸浮动做出循环动画，而不是硬切或交叉淡入淡出。

关键点：
  - 缩放绕 feet-center 锚点 (128, 236)，宠物底部不滑动；
  - 位移用亚像素 affine，避免 round() 把小位移抹成 0（会被判伪动画）；
  - 预乘 alpha 再变换，避免透明区 RGB 造成暗边；
  - 相位 2πi/N，首尾严格闭合。

用法：
  breathing_loop.py <base.png> <out_dir> [--frames 8] [--bob 2.5] [--scale 0.02]
"""
from __future__ import annotations

import argparse
import math
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

CANVAS = 256
ANCHOR_X, ANCHOR_Y = 128, 236


def premul(im: Image.Image) -> Image.Image:
    a = np.asarray(im.convert("RGBA"), dtype=np.float32)
    alpha = a[..., 3:4] / 255.0
    out = np.concatenate([a[..., :3] * alpha, a[..., 3:4]], axis=2)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")


def unpremul(im: Image.Image) -> Image.Image:
    a = np.asarray(im.convert("RGBA"), dtype=np.float32)
    alpha = np.maximum(a[..., 3:4], 1e-5) / 255.0
    out = np.concatenate([np.clip(a[..., :3] / alpha, 0, 255), a[..., 3:4]], axis=2)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGBA")


def breathe(base: Image.Image, n: int, bob: float, scale_amp: float) -> list[Image.Image]:
    """绕 feet-center 缩放 + 上下浮动，n 帧无缝闭合。"""
    src = premul(base)
    frames: list[Image.Image] = []
    for i in range(n):
        phase = 2 * math.pi * i / n
        s = 1.0 + scale_amp * math.sin(phase)
        up = bob * math.sin(phase)          # 正值=整体上浮
        # output(x,y) 采样 input 于：x'=(x-ax)/s+ax ； y'=(y+up-ay)/s+ay
        coeff = (1 / s, 0, ANCHOR_X - ANCHOR_X / s,
                 0, 1 / s, (up - ANCHOR_Y) / s + ANCHOR_Y)
        warped = src.transform(src.size, Image.AFFINE, coeff, resample=Image.BICUBIC)
        frames.append(unpremul(warped))
    return frames


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("base", help="256×256 RGBA 姿态帧")
    ap.add_argument("out", help="输出目录（会被清空重写）")
    ap.add_argument("--frames", type=int, default=8)
    ap.add_argument("--bob", type=float, default=2.5, help="上下浮动幅度（px）")
    ap.add_argument("--scale", type=float, default=0.02, help="呼吸缩放幅度（比例）")
    args = ap.parse_args()

    base = Image.open(args.base).convert("RGBA")
    if base.size != (CANVAS, CANVAS):
        print(f"[breath] ABORT 底图尺寸 {base.size}，应为 256×256")
        return 1
    if args.frames < 2:
        print("[breath] ABORT --frames 至少 2")
        return 1

    frames = breathe(base, args.frames, args.bob, args.scale)

    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for i, im in enumerate(frames):
        im.save(out / f"frame_{i:03d}.png")

    # 自检：首尾闭合 + 相邻帧确有差异
    def diff(a: Image.Image, b: Image.Image) -> float:
        aa = np.asarray(a.convert("RGB"), dtype=np.int16)
        bb = np.asarray(b.convert("RGB"), dtype=np.int16)
        m = (np.asarray(a.getchannel("A")) > 25) | (np.asarray(b.getchannel("A")) > 25)
        return float(np.abs(aa[m] - bb[m]).mean()) if m.any() else 0.0

    step = [diff(frames[i], frames[i + 1]) for i in range(len(frames) - 1)]
    seam = diff(frames[-1], frames[0])
    print(f"[breath] {out}  {len(frames)} 帧  "
          f"相邻帧 diff min={min(step):.2f} 中位={sorted(step)[len(step) // 2]:.2f}  "
          f"首尾接缝={seam:.2f}")
    if min(step) < 1.0:
        print("[breath] WARN 相邻帧差异 < 1.0，可能被判伪动画；调大 --bob 或 --scale")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
