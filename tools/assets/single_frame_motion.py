#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单张首帧 → 平滑微动循环帧序列（零 credits 的降级方案）。

AI 生成额度耗尽时的过渡方案：保持大动作姿态与道具不变，只叠加
  - 亚像素上下/左右浮动（不缩放角色）
  - 程序化光效/粒子（沿轮廓的柔光脉冲）
产出 16 帧无缝循环，比纯静态强；注意：这不是视频抽帧的真动作，
额度恢复后应改用视频抽帧版本。

2026-12-05 用户反馈「纸片变形、拉升」：整张画面做 ±2.5% 的 scale 呼吸，
在 160pt 的桌宠窗口里会被看成一张纸在被拉扯；而帧动画本身的体态变化
已经有「活」的感觉，再叠缩放只会互相打架。这里改为**不再缩放角色**，
只保留平移 + 柔光，宁可安静也不要纸片感。`--stretch` 仅作对比实验用。

用法：
  single_frame_motion.py <state> --ext <扩展id|capricorn> [--frames 16] [--stretch]
"""
import argparse
import math
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from magenta_utils import clear_watermark, keyout, subject_bbox

REPO = Path(__file__).resolve().parents[2]
WORK = REPO / "work"
AI = WORK / "ai"
EXTENSIONS = REPO / "extensions"
BASE_PACK_SOURCE = REPO / "packs" / "capricorn" / "source"
CANVAS = 256
ANCHOR_X, ANCHOR_Y = 128, 236
TARGET_H = 196


def load_base(state):
    src = AI / state / f"{state}_clean.png"
    cut = keyout(clear_watermark(Image.open(src).convert("RGB"), variant="image"))
    return cut


def compose_base(img):
    """把 1024 抠图贴到 256 画布，统一 scale 定标。"""
    bbox = subject_bbox(img)
    l, t, r, b = bbox
    scale = TARGET_H / (b - t)
    cx = (l + r) / 2
    ox = ANCHOR_X - cx * scale
    oy = ANCHOR_Y - b * scale
    nw, nh = max(1, round(img.width * scale)), max(1, round(img.height * scale))
    rs = img.resize((nw, nh), Image.LANCZOS)

    # 记录实际占位，供微动时留余量
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    canvas.paste(rs, (round(ox), round(oy)), rs)
    return canvas, (round(ox), round(oy), nw, nh)


def make_frames(base, placement, n, stretch=False):
    ox, oy, nw, nh = placement
    frames = []
    # 主体区域外扩余量，避免浮动时裁切
    pad = 6
    x0, y0 = max(0, ox - pad), max(0, oy - pad)
    x1, y1 = min(CANVAS, ox + nw + pad), min(CANVAS, oy + nh + pad)
    crop = base.crop((x0, y0, x1, y1))

    for i in range(n):
        phase = 2 * math.pi * i / n
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))

        # 默认只平移、不缩放：缩放会把整张画面读成「纸片被拉伸」。
        # 位移用亚像素 affine，避免 round() 把小位移抹成 0（相邻帧相同=假动画）。
        dy = -2.5 * math.sin(phase)
        dx = 1.8 * math.sin(phase + math.pi / 3)
        piece = crop
        if stretch:
            breathe = 1.0 + 0.025 * math.sin(phase)
            cw, ch = max(1, round(crop.width * breathe)), max(1, round(crop.height * breathe))
            piece = crop.resize((cw, ch), Image.LANCZOS)
        piece = piece.transform(
            piece.size, Image.AFFINE,
            (1, 0, dx, 0, 1, dy), resample=Image.BICUBIC,
        )
        px, py = x0, y0
        canvas.paste(piece, (px, py), piece)

        # 柔光脉冲：能量流动感，亮度随相位变化
        glow = piece.getchannel("A").filter(ImageFilter.GaussianBlur(5))
        pulse = int(40 + 32 * math.sin(phase + math.pi / 2))
        glow = glow.point(lambda a: max(0, min(255, a * pulse // 255)))
        tint = Image.new("RGBA", piece.size, (60, 200, 255, 0))
        tint.putalpha(glow)
        glow_layer = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        glow_layer.paste(tint, (px, py), tint)
        canvas = Image.alpha_composite(glow_layer, canvas)
        frames.append(canvas)
    return frames


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("state")
    ap.add_argument("--ext", required=True, help="扩展 id，或 capricorn 表示基础包")
    ap.add_argument("--frames", type=int, default=16)
    ap.add_argument("--stretch", action="store_true",
                    help="旧行为：叠加 ±2.5%% scale 呼吸（会显得像纸片被拉伸，仅作对比）")
    args = ap.parse_args()

    base = load_base(args.state)
    composed, placement = compose_base(base)
    frames = make_frames(composed, placement, args.frames, stretch=args.stretch)

    if args.ext == "capricorn":
        out = BASE_PACK_SOURCE / args.state
    else:
        if not (EXTENSIONS / args.ext).is_dir():
            raise SystemExit(f"[motion] ABORT 扩展目录不存在：{EXTENSIONS / args.ext}")
        out = EXTENSIONS / args.ext / "source" / args.state
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for i, im in enumerate(frames):
        im.save(out / f"frame_{i:03d}.png")
    print(f"[motion] {args.state}: 单帧 -> {len(frames)} 帧微动循环 -> {out}")


if __name__ == "__main__":
    main()
