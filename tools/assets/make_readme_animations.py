#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从内置 capricorn 宠物包的原画图集生成 README 用的动作预览 WebP。

运行：python3 tools/assets/make_readme_animations.py

输入是 packs/capricorn/sprites/atlas.json + atlas.webp（构建产物，入库）；
输出 docs/public/animations/pet-<state>.webp（预览用，入库）。
README 的动图只是展示，应用内动作状态与循环规则以宠物包为准。
修改角色原画后请重跑本脚本并更新附件。
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
ATLAS_JSON = ROOT / "packs" / "capricorn" / "sprites" / "atlas.json"
ATLAS_IMAGE = ROOT / "packs" / "capricorn" / "sprites" / "atlas.webp"
OUT_DIR = ROOT / "docs" / "public" / "animations"

# 预览尺寸与压缩参数：README 里以 150–200px 显示，质量 72 在体积与观感间折中。
PREVIEWS = {
    "walk": 180,
    "greet": 180,
    "interact": 180,
    "cheer": 140,
    "sleep": 140,
}
QUALITY = 72


def main() -> None:
    meta = json.loads(ATLAS_JSON.read_text(encoding="utf-8"))
    atlas = Image.open(ATLAS_IMAGE).convert("RGBA")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    for state, size in PREVIEWS.items():
        spec = meta["states"][state]
        frames = sorted(
            (f for f in meta["frames"] if f.get("state") == state),
            key=lambda f: f["index"],
        )
        if len(frames) != spec["frames"]:
            raise SystemExit(
                f"[animations] {state}: 帧数不一致 frames={len(frames)} meta={spec['frames']}"
            )
        images = []
        for f in frames:
            rect = (f["x"], f["y"], f["x"] + f["w"], f["y"] + f["h"])
            images.append(atlas.crop(rect).resize((size, size), Image.LANCZOS))
        duration = round(1000 / spec["fps"])
        out = OUT_DIR / f"pet-{state}.webp"
        images[0].save(
            out,
            "WEBP",
            save_all=True,
            append_images=images[1:],
            duration=duration,
            loop=0,               # README 预览统一循环；应用内是否循环看 states[].loop
            lossless=False,
            quality=QUALITY,
            method=6,
            minimize_size=True,
        )
        print(f"[animations] {out.relative_to(ROOT)}  {len(frames)} 帧 @ {spec['fps']}fps  {out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
