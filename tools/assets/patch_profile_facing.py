#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""给新动作状态补 pet-profile.json 的 facing 像素档案（幂等）。

校验门禁要求 pack.animations 里每个状态都在 pixel profile 中有朝向测量。
算法与 tools/stroke_profile.py:facing_profile 完全一致：
  鱼尾(y>=180)质心 - 身体质心 的水平偏移，>8 朝左 / <-8 朝右 / 否则正面。
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PROFILE = ROOT / "apps" / "desktop" / "runtime" / "assets" / "pet-profile.json"
PACK = ROOT / "packs" / "capricorn" / "pack.json"
PET = ROOT / "apps" / "desktop" / "runtime" / "assets" / "pet"

FIN_TOP = 180
THRESHOLD = 8.0


def measure(state):
    paths = sorted((PET / state).glob("frame_*.png"))
    if not paths:
        return None
    alpha = np.stack([
        np.asarray(Image.open(p).convert("RGBA").getchannel("A"), dtype=np.float32)
        for p in paths
    ])
    xx = np.arange(alpha.shape[2])[None, :]
    body, fin = alpha[:, :FIN_TOP, :], alpha[:, FIN_TOP:, :]
    bc = (body * xx).sum(axis=(1, 2)) / np.maximum(body.sum(axis=(1, 2)), 1.0)
    fc = (fin * xx).sum(axis=(1, 2)) / np.maximum(fin.sum(axis=(1, 2)), 1.0)
    bias = float(fc.mean() - bc.mean())
    face = "left" if bias > THRESHOLD else ("right" if bias < -THRESHOLD else "front")
    return {"facing": face, "tailBiasPx": round(bias, 2), "frames": len(paths)}


def main():
    profile = json.loads(PROFILE.read_text(encoding="utf-8"))
    pack = json.loads(PACK.read_text(encoding="utf-8"))
    added = 0
    for state in pack["animations"]:
        if state in profile["facing"]:
            continue
        m = measure(state)
        if m is None:
            print(f"[profile] WARN {state}: 无帧，跳过")
            continue
        profile["facing"][state] = m
        added += 1
        print(f"[profile] + {state}: {m}")
    if added:
        PROFILE.write_text(json.dumps(profile, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[profile] 补齐 {added} 个状态，共 {len(profile['facing'])} 个")


if __name__ == "__main__":
    main()
