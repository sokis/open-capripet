#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""比奇堡首帧：模型没听品红底指令，把背景画成了海底场景。
用「边缘色建模 + 中心种子保护 + 形态学收尾」抠出角色（纯 numpy/PIL）。

思路：
  1. 四边 5% 像素建背景色模型（青蓝场景色），逐像素算到背景色的最小距离；
  2. 距离 > 阈值 = 前景候选；
  3. 从图像中心（角色躯干）做种子，只保留与中心连通的前景（去掉场景里的
     菠萝屋/邮箱等离散物体）；
  4. 中心保护罩：中心矩形内强制保留（避免蓝色鱼尾被误判为背景）；
  5. 羽化边缘。
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
SRC = WORK / "ai" / "bikini" / "bikini_clean.png"
OUT = WORK / "ai" / "bikini" / "bikini_cutout.png"


def main():
    rgb = np.asarray(Image.open(SRC).convert("RGB"), dtype=np.float32)
    h, w = rgb.shape[:2]

    # 1. 边缘背景色建模：四边 6% 条带，取唯一色聚类中心（用分位数范围）
    m = int(min(h, w) * 0.06)
    border = np.concatenate([
        rgb[:m].reshape(-1, 3), rgb[-m:].reshape(-1, 3),
        rgb[:, :m].reshape(-1, 3), rgb[:, -m:].reshape(-1, 3),
    ])
    # 背景色范围：每个通道的 5~95 分位
    lo = np.percentile(border, 5, axis=0)
    hi = np.percentile(border, 95, axis=0)
    span = np.maximum(hi - lo, 20)
    # 到背景盒的归一化距离
    dist = np.maximum(np.maximum(lo - rgb, rgb - hi), 0) / span
    d = np.sqrt((dist ** 2).sum(2))
    fg = d > 0.55

    # 2. 中心保护罩（角色核心 + 鱼尾）：中心 x∈[25%,75%], y∈[8%,80%] 强制前景
    cy0, cy1 = int(h * 0.08), int(h * 0.80)
    cx0, cx1 = int(w * 0.24), int(w * 0.76)
    fg[cy0:cy1, cx0:cx1] = True

    # 3. 连通域：只保留与中心种子连通的前景（voxel BFS 太慢，用行扫描近似）
    # 用逐行「最大连续段包含中心」的方式清理离散场景物
    cleaned = np.zeros_like(fg)
    center_x = w // 2
    for y in range(h):
        row = fg[y]
        idx = np.where(row)[0]
        if not len(idx):
            continue
        # 找到包含中心 x 的连续段
        gaps = np.where(np.diff(idx) > 1)[0]
        segments = np.split(idx, gaps + 1)
        for seg in segments:
            if seg.min() <= center_x <= seg.max():
                cleaned[y, seg.min():seg.max() + 1] = True
            elif abs(seg.mean() - center_x) < w * 0.22 and len(seg) > w * 0.15:
                # 接近中心的大段（如尾鳍）也保留
                cleaned[y, seg.min():seg.max() + 1] = True

    # 4. 羽化：对蒙版轻微模糊
    mask = Image.fromarray((cleaned * 255).astype(np.uint8))
    mask = mask.filter(ImageFilter.GaussianBlur(2))
    mask = np.asarray(mask).copy()
    # 中心保护罩再叠一次，避免模糊后鱼尾边缘被削
    mask[cy0:cy1, cx0:cx1] = np.maximum(mask[cy0:cy1, cx0:cx1], 200)

    out = np.dstack([rgb.astype(np.uint8), mask.astype(np.uint8)])
    Image.fromarray(out, "RGBA").save(OUT)
    ys, xs = np.where(mask > 25)
    print(f"[cutout] bikini: bbox x{xs.min()}-{xs.max()} y{ys.min()}-{ys.max()}")
    print(f"[cutout] -> {OUT}")


if __name__ == "__main__":
    main()
