#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图生视频 MP4 → 桌宠 256×256 帧序列（品红底管线）。

流程：ffmpeg 抽帧 → 逐帧清左上水印 → 品红抠图 → 丢弃静止帧 →
      统一 scale/offset 贴 256 画布（保留帧间位移）→ 限帧 → 输出。

用法：
  video_to_frames.py <video.mp4> <state_name> --ext <扩展id|capricorn> [--max-frames 32] [--fps 12] [--loop]

--ext 指向 extensions/<扩展id>，帧写到 extensions/<扩展id>/source/<state>/；
--ext capricorn 走基础包，帧写到 packs/capricorn/source/<state>/。
"""
import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from magenta_utils import (clear_watermark, keyout, compose_frames,
                           drop_static, trim_tail, subject_bbox, frame_diff)

REPO = Path(__file__).resolve().parents[2]
EXTENSIONS = REPO / "extensions"
BASE_PACK_SOURCE = REPO / "packs" / "capricorn" / "source"


def extract(video, outdir, fps):
    outdir.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(video),
         "-vf", f"fps={fps},scale=512:512", str(outdir / "f_%04d.png")],
        check=True,
    )
    return sorted(outdir.glob("f_*.png"))


def find_seam(frames):
    """单向循环接缝：取 diff(末,首) 最小的截断点。"""
    n = len(frames)
    if n < 10:
        return frames
    best_i, best_d = n - 1, float("inf")
    for i in range(max(8, n // 2), n):
        d = frame_diff(frames[0], frames[i])
        if d < best_d:
            best_i, best_d = i, d
    return frames[:best_i + 1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("state")
    ap.add_argument("--ext", required=True, help="扩展 id，对应 extensions/<ext>/")
    ap.add_argument("--max-frames", type=int, default=32)
    ap.add_argument("--fps", type=int, default=12)
    ap.add_argument("--loop", action="store_true", help="循环状态：搜平滑接缝")
    args = ap.parse_args()

    with tempfile.TemporaryDirectory(prefix="petframes_") as td:
        tmp = Path(td)
        raw = extract(Path(args.video), tmp, args.fps)
        print(f"[frames] {args.state}: 抽帧 {len(raw)} 帧 @{args.fps}fps")
        cut = []
        for p in raw:
            im = Image.open(p).convert("RGB")
            im = clear_watermark(im, variant="video")
            cut.append(keyout(im))
        cut = drop_static(cut)
        if args.loop:
            cut = find_seam(cut)
        cut = trim_tail(cut, args.max_frames)

        # 用第一帧纯角色姿态定标（道具会撑大 bbox，故单独取角色主体区）
        bbs = [b for b in (subject_bbox(f) for f in cut) if b]
        base = tuple(int(np.median([b[i] for b in bbs])) for i in range(4))
        composed = compose_frames(cut, base)

        if args.ext == "capricorn":
            out = BASE_PACK_SOURCE / args.state
        else:
            if not (EXTENSIONS / args.ext).is_dir():
                raise SystemExit(f"[frames] ABORT 扩展目录不存在：{EXTENSIONS / args.ext}")
            out = EXTENSIONS / args.ext / "source" / args.state
        if out.exists():
            shutil.rmtree(out)
        out.mkdir(parents=True)
        for i, im in enumerate(composed):
            im.save(out / f"frame_{i:03d}.png")
        print(f"[frames] {args.state}: {len(composed)} 帧 -> {out}  bbox={base}")


if __name__ == "__main__":
    main()
