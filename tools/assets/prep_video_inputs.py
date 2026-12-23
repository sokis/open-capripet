#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""批量清首帧水印：AI 生图 → 图生视频的干净输入。

生图右下角有 AI生成/WORKBUDDY 水印，若不清掉会被图生视频动画化。
每个动作目录取最新生成的 *.png，清水印后写 <state>_clean.png。
"""
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from magenta_utils import clear_watermark

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
AI = WORK / "ai"


def main():
    done = []
    for d in sorted(AI.iterdir()):
        if not d.is_dir() or d.name in ("poseidon",):
            continue
        imgs = sorted(d.glob("*.png"))
        if not imgs:
            continue
        src = imgs[-1]   # 最新一张（重试用）
        out = d / f"{d.name}_clean.png"
        im = Image.open(src).convert("RGB")
        clear_watermark(im, variant="image").save(out)
        done.append((d.name, out.name))
    for s, o in done:
        print(f"[prep] {s}: {o}")
    print(f"[prep] 共 {len(done)} 个首帧就绪")


if __name__ == "__main__":
    main()
