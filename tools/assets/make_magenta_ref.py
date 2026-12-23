#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把现有 idle 透明帧贴到品红底，做成图生图的角色一致性参考图。

桌宠造梦工坊铁律：素材出身统一——idle 帧 → 品红底输入图 → 图生视频 → 抽帧。
色相会漂移，抠图时从边界采样归一化，不硬编码 #FF00FF。
"""
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
IDLE = ROOT / "assets" / "pet" / "idle" / "frame_000.png"
OUT = WORK / "ai" / "reference_magenta.png"

MAGENTA = (255, 0, 255)
SIZE = 1024
TARGET_H = 820       # 主体目标高度（px）
BOTTOM_PAD = 70      # 底边距


def main():
    src = Image.open(IDLE).convert("RGBA")
    a = np.asarray(src.getchannel("A"))
    ys, xs = np.where(a > 25)
    if not len(xs):
        raise SystemExit("idle 帧没有主体像素")
    crop = src.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))

    scale = TARGET_H / crop.height
    crop = crop.resize((round(crop.width * scale), TARGET_H), Image.LANCZOS)

    canvas = Image.new("RGB", (SIZE, SIZE), MAGENTA)
    px = (SIZE - crop.width) // 2
    py = SIZE - BOTTOM_PAD - crop.height
    canvas.paste(crop, (px, py), crop)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(OUT)
    print(f"[ref] {OUT}  {SIZE}x{SIZE}  主体 {crop.width}x{crop.height} @({px},{py})")


if __name__ == "__main__":
    main()
