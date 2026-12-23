#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""角色完整性门禁 —— 专门拦「AI 把角色重绘崩了」这类素材。

背景：v15 用图生视频生成侧面/背面帧，门禁只验了「帧间 diff 够大」，
结果 203 张崩坏帧（羊角断成悬空碎块、头被削、鱼尾变纸片、满屏噪点）
全部 PASS 并交付到桌面。diff 只能证明「是不同的画」，证明不了
「是同一个角色、没画崩」。这条门禁补的就是后者。

客观判据（基准全部从原版 walk 帧自适应统计，不拍脑袋定阈值）：
  1. 最大连通域占比 —— 角色应是一个整体；断开成几大块 = 崩坏
  2. 大碎片数量     —— 面积 >=40px 的独立块数量
  3. 主体面积       —— 相对基准骤降 = 身体被削掉
  4. 小噪点数量     —— AI 重绘常伴随满屏碎屑/水花噪点
  5. 色彩直方图距离 —— 与原版画风偏离过远 = 换了个角色

用法：
  python tools/assets/art_check.py packs/capricorn/source/walk
  python tools/assets/art_check.py --all               # 检查基础包源帧中的全部动作状态
  python tools/assets/art_check.py tools/rejected-views-v15/walk_side_r   # 应 FAIL
退出码 0=PASS，1=FAIL。
"""
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
SOURCE = REPO / "packs" / "capricorn" / "source"
BASE = SOURCE / "walk"
ALPHA = 25


def frame_dirs(root: Path):
    """只收带源帧的动作状态目录。跳过 source/bubbles 等构建输入。"""
    return sorted(p for p in root.iterdir() if p.is_dir() and any(p.glob("frame_*.png")))


def components(mask):
    """8 邻域连通域面积列表（降序）。256² 的 BFS 足够快，无需 scipy。"""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    out = []
    for y in range(h):
        for x in range(w):
            if not mask[y, x] or seen[y, x]:
                continue
            q = deque([(y, x)])
            seen[y, x] = True
            n = 0
            while q:
                cy, cx = q.popleft()
                n += 1
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        if dy == 0 and dx == 0:
                            continue
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True
                            q.append((ny, nx))
            out.append(n)
    return sorted(out, reverse=True)


def features(path):
    im = Image.open(path).convert("RGBA")
    a = np.asarray(im)
    alpha = a[:, :, 3]
    mask = alpha > ALPHA
    if not mask.any():
        return None
    area = int(mask.sum())
    comps = components(mask)
    big = [c for c in comps if c >= 40]
    specks = [c for c in comps if c < 25]
    rgb = a[:, :, :3][mask].astype(np.float32)
    # 16 bin / 通道的联合近似：三通道各独立直方图拼起来，再归一化
    hist = []
    for ch in range(3):
        h, _ = np.histogram(rgb[:, ch], bins=16, range=(0, 256))
        hist.extend(h.tolist())
    hist = np.asarray(hist, dtype=np.float32)
    hist /= max(1, hist.sum())
    return {
        "area": area,
        "largest": comps[0] / area if comps else 0,
        "fragments": len(big),
        "specks": len(specks),
        "hist": hist,
    }


def median_stats(paths):
    fs = [features(p) for p in paths]
    fs = [f for f in fs if f]
    if not fs:
        raise SystemExit("[art] 基准帧不可用")
    hist = np.median(np.stack([f["hist"] for f in fs]), axis=0)
    return {
        "area": float(np.median([f["area"] for f in fs])),
        "largest": float(np.min([f["largest"] for f in fs])),
        "fragments": float(np.max([f["fragments"] for f in fs])),
        "specks": float(np.max([f["specks"] for f in fs])),
        "hist": hist,
    }


def check_dir(d, base, label=None):
    paths = sorted(d.glob("frame_*.png"))
    if not paths:
        return False, f"{label or d.name}: 没有帧"
    fs = [features(p) for p in paths]
    fs = [f for f in fs if f]
    if not fs:
        return False, f"{label or d.name}: 全部透明/损坏"
    area = float(np.median([f["area"] for f in fs]))
    largest = float(np.min([f["largest"] for f in fs]))
    frag = float(np.max([f["fragments"] for f in fs]))
    specks = float(np.median([f["specks"] for f in fs]))
    hist = np.median(np.stack([f["hist"] for f in fs]), axis=0)
    hist_dist = float(np.abs(hist - base["hist"]).sum() / 2)   # 0=同分布, 1=完全不同

    # 阈值相对原版基准自适应，留一点动作幅度余量，但不允许「结构崩坏」
    limits = {
        "largest_ratio": base["largest"] * 0.85,
        "fragments": max(3, base["fragments"] * 3 + 2),
        "area_ratio": 0.55,
        "specks": max(24, base["specks"] * 4 + 12),
        "hist_dist": 0.45,
    }
    got = {
        "largest_ratio": largest,
        "fragments": frag,
        "area_ratio": area / max(1, base["area"]),
        "specks": specks,
        "hist_dist": hist_dist,
    }
    fails = []
    if got["largest_ratio"] < limits["largest_ratio"]:
        fails.append(f"主体碎裂 largest={largest:.3f}<{limits['largest_ratio']:.3f}")
    if got["fragments"] > limits["fragments"]:
        fails.append(f"大碎片过多 fragments={frag:.0f}>{limits['fragments']:.0f}")
    if got["area_ratio"] < limits["area_ratio"]:
        fails.append(f"身体被削 area_ratio={got['area_ratio']:.2f}")
    if got["specks"] > limits["specks"]:
        fails.append(f"噪点过多 specks={specks:.0f}>{limits['specks']:.0f}")
    if got["hist_dist"] > limits["hist_dist"]:
        fails.append(f"画风偏离 hist_dist={hist_dist:.3f}>{limits['hist_dist']:.2f}")
    detail = (f"{label or d.name:22s} n={len(fs):3d} "
              f"largest={largest:.3f} frag={frag:.0f} area={got['area_ratio']:.2f} "
              f"specks={specks:.0f} hist={hist_dist:.3f}")
    return not fails, detail + ("  " + "; ".join(fails) if fails else "  PASS")


def main():
    if "--all" in sys.argv and not SOURCE.is_dir():
        print("[art] SKIP 未包含 packs/capricorn/source；跳过源帧画风比对")
        return 0
    base_paths = sorted(BASE.glob("frame_*.png"))
    base = median_stats(base_paths)
    print(f"[art] 基准 = 原版 walk（{len(base_paths)} 帧）: "
          f"area={base['area']:.0f} largest>={base['largest']:.3f} "
          f"frag<={base['fragments']:.0f} specks<={base['specks']:.0f}")
    args = [a for a in sys.argv[1:] if a != "--all"]
    if "--all" in sys.argv:
        targets = frame_dirs(SOURCE)
    elif args:
        targets = [Path(a) if Path(a).is_absolute() else REPO / a for a in args]
    else:
        targets = [BASE]
    all_ok = True
    for d in targets:
        ok, line = check_dir(d, base)
        print(("  PASS  " if ok else "  FAIL  ") + line)
        all_ok = all_ok and ok
    print(f"[art] {'PASS' if all_ok else 'FAIL'}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
