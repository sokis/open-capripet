#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""真实多视角素材 -> 256px 精灵序列。

与 video_frames.py 同源的抠图 / 去静止帧 / 找循环接缝算法，
但新增一条硬约束：所有视角共用【同一个缩放系数】，
并把每个视角的「脚底」对齐到同一个 y、「中心」对齐到同一个 x。
否则切视角时角色会忽然变大变小或横跳，那才是真的「飘」。

素材来源：work/views/video/*.mp4（从 小羯-立体方位.png 的真实侧面 /
斜前方 / 背面首帧做图生视频得到），不是 WebGL 旋转，也不是单图形变。
"""
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

TOOLS = Path(__file__).resolve().parent
REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WORK = ROOT.parent / "work"
sys.path.insert(0, str(TOOLS))
from video_frames import cutout_white, frame_diff, frame_diff_ratio  # noqa: E402

VIEWS = WORK / "views" / "frames"
PET = ROOT / "assets" / "pet"
CANVAS = 256
ALPHA_THRESH = 25

# 输出目录 -> 视频抽帧目录。3q_l 由真实 3q 帧水平镜像得到（另一次绘制方向，
# 不是把正面图用 shader 压扁）。
SOURCES = {
    "walk_side_r": "side",
    "walk_side_l": "side_l",
    "walk_3q_r": "3q",
    "walk_back": "back",
}


def bbox_of(im):
    a = np.asarray(im.getchannel("A"))
    ys, xs = np.where(a > ALPHA_THRESH)
    if not len(xs):
        return None
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def load_raw(name):
    """视频帧统一缩到 512，抠白底；与既有帧完全同一套预处理。"""
    files = sorted((VIEWS / name).glob("f_*.png"))
    if not files:
        raise SystemExit(f"[views] 缺少抽帧目录：{VIEWS/name}")
    out = []
    for f in files:
        im = Image.open(f).convert("RGB").resize((512, 512), Image.LANCZOS)
        out.append(cutout_white(im))
    return out


def existing_walk_ref():
    """以既有 walk 帧的中位 bbox 作为 256 画布里的体型基准。"""
    bs = []
    for f in sorted((PET / "walk").glob("frame_*.png"))[:24]:
        b = bbox_of(Image.open(f))
        if b:
            bs.append(b)
    return tuple(int(np.median([b[i] for b in bs])) for i in range(4))


def drop_static(raw, thresh=0.012):
    out = [raw[0]]
    for f in raw[1:]:
        if frame_diff_ratio(out[-1], f) > thresh:
            out.append(f)
    return out


def best_cycle(frames, min_len=24):
    """在整段里搜 [i..j] 使 diff(f_i, f_j) 最小，再旋转到以 i 开头。

    video_frames.find_loop 固定 i=0，AI 视频首尾常常对不上（接缝能到 70+），
    那样播放时每圈都会「啪」地跳一下，正是用户说的生硬。
    """
    n = len(frames)
    if n < min_len:
        return frames, 0, float("inf")
    best = (0, n - 1, float("inf"))
    for i in range(0, n - min_len + 1):
        for j in range(i + min_len - 1, n):
            d = frame_diff(frames[i], frames[j])
            # 轻微偏好长循环：动作铺得开，节奏不会太赶
            score = d + (n - (j - i + 1)) * 0.35
            if score < best[2]:
                best = (i, j, score)
    i, j, _ = best
    return frames[i:j + 1], i, frame_diff(frames[i], frames[j])


def compose(raw, scale, ox, oy):
    """固定变换贴到 256 画布；帧间位移（摆尾、起伏）原样保留。"""
    out = []
    for im in raw:
        nw = nh = max(1, round(512 * scale))
        rs = im.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(rs, (round(ox), round(oy)), rs)
        out.append(canvas)
    return out


def main():
    ref = existing_walk_ref()
    ref_cx = (ref[0] + ref[2]) / 2
    ref_h = ref[3] - ref[1]
    ref_b = ref[3]
    print(f"[views] 现有 walk 体型基准 bbox={ref} 高={ref_h} 中心x={ref_cx} 脚底y={ref_b}")

    raws = {dst: load_raw(src) for dst, src in SOURCES.items()}
    # 所有视角共用同一个缩放：取各视角中位高度的中位数，避免某个视角
    # 因为尾巴摆动幅度大就把整体缩得特别小。
    heights = []
    for dst, raw in raws.items():
        bs = [b for b in (bbox_of(f) for f in raw) if b]
        heights.append(np.median([b[3] - b[1] for b in bs]))
    common_h = float(np.median(heights))
    scale = ref_h / common_h
    print(f"[views] 各视角原始中位高度={[round(h,1) for h in heights]} -> 统一 scale={scale:.4f}")

    produced = {}
    for dst, raw in raws.items():
        bs = [b for b in (bbox_of(f) for f in raw) if b]
        cx = float(np.median([(b[0] + b[2]) / 2 for b in bs]))
        bottom = float(np.median([b[3] for b in bs]))
        ox = ref_cx - cx * scale
        oy = ref_b - bottom * scale

        frames = compose(raw, scale, ox, oy)
        frames = drop_static(frames)
        frames, seam_i, seam_d = best_cycle(frames)
        d = PET / dst
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True)
        for i, im in enumerate(frames):
            im.save(d / f"frame_{i:03d}.png")
        produced[dst] = len(frames)
        print(f"[views] {dst}: {len(frames)} 帧 seam={seam_d:.1f}@{seam_i} ox={ox:.1f} oy={oy:.1f}")

    # 3q_l：真实 3/4 视角的水平镜像（另一侧的斜前方），逐帧翻转，
    # 不做任何透视压缩或顶点变形。翻转后角色中心会偏到 256-cx，
    # 补一个整数平移让它和其余视角落在同一个 x 上，切视角不横跳。
    src = PET / "walk_3q_r"
    d = PET / "walk_3q_l"
    src_bs = [b for b in (bbox_of(Image.open(f)) for f in sorted(src.glob("frame_*.png"))) if b]
    src_cx = float(np.median([(b[0] + b[2]) / 2 for b in src_bs]))
    shift = int(round(ref_cx - (CANVAS - src_cx)))
    if d.exists():
        shutil.rmtree(d)
    d.mkdir(parents=True)
    n = 0
    for f in sorted(src.glob("frame_*.png")):
        im = Image.open(f).transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        if shift:
            im = ImageChops.offset(im, shift, 0)      # 画布边缘是透明区，卷绕无副作用
        im.save(d / f.name)
        n += 1
    produced["walk_3q_l"] = n
    print(f"[views] walk_3q_l: {n} 帧（真实 3/4 视角翻转 +{shift}px 居中，非形变）")

    # 视角间必须是真不同的画，不是同一张图换参数。
    keys = list(produced)
    base = Image.open(PET / keys[0] / "frame_000.png")
    for k in keys[1:]:
        im = Image.open(PET / k / "frame_000.png")
        d = frame_diff(base, im)
        print(f"[views] diff {keys[0]} vs {k}: {d:.2f} {'(PASS)' if d > 6 else '(WARN: too similar)'}")

    print(f"[views] 完成 {produced}")


if __name__ == "__main__":
    main()
