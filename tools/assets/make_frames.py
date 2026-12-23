#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小羯桌宠：素材抠图 -> 帧组装 -> 管线校验，可重复执行。

关键决策：
* 抠图复用「桌面浮窗生成器」的边缘泛洪算法（flood_remove_bg），
  不使用全局颜色匹配——角色本身是白色羊毛，全局匹配会把身体抠出洞。
* 抠图后先等比缩放到最长边 <= MAX_SIDE，再交给 pipeline.py 的
  align（feet-center 对齐）与 normalize（256x256 画布），否则 1024px
  原图会在 align 阶段被 256 画布裁掉。
"""
import glob
import os
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageFilter

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
TOOLS = Path(__file__).resolve().parent
WORK = ROOT.parent / "work"
RAW = WORK / "raw"
AI = WORK / "ai"
# 本地原始素材目录不在仓库里；需要时用环境变量指向自己的路径。
CLIP = Path(os.environ.get("XPET_CLIP_DIR") or Path.home() / ".workbuddy" / "clipboard-images")
WIDGET_SKILL = Path(os.environ.get("XPET_WIDGET_SKILL") or Path.home() / ".workbuddy" / "skills" / "desktop-widget-generator" / "scripts")
PY = sys.executable

sys.path.insert(0, str(WIDGET_SKILL))
from process_assets import flood_remove_bg, autocrop, despeckle  # noqa: E402

MAX_SIDE = 220          # 主体最长边（px），留出 256 画布的头部/脚部余量
BG_TOL = 30             # 白底容差，JPEG 压缩噪声需要一点余量

def first_png(d: Path) -> Path:
    files = sorted(d.glob("*.png"))
    if not files:
        raise SystemExit(f"[cutout] 缺少 AI 补帧：{d}")
    return files[0]


# 源图：三张用户素材 + 五张 AI 受控变体
SOURCES = {
    "stand":  CLIP / "clipboard-2026-11-11T14-56-08-123Z-3bec1d6e.jpg",
    "jump":   CLIP / "clipboard-2026-11-11T14-56-08-123Z-35660b5e.jpg",
    "run":    CLIP / "clipboard-2026-11-11T14-56-08-124Z-01f62150.jpg",
    "idle2":  first_png(AI / "idle2"),
    "walk2":  first_png(AI / "walk2"),
    "drag2":  first_png(AI / "drag2"),
    "sleep1": first_png(AI / "sleep1"),
    "sleep2": first_png(AI / "sleep2"),
}

# 状态 -> 帧序列。每帧都是不同姿态，不是同一张图的缩放/旋转。
STATES = {
    "idle":     ["stand", "idle2"],
    "walk":     ["run", "walk2"],
    "drag":     ["jump", "drag2"],
    "drop":     ["stand"],
    "sleep":    ["sleep1", "sleep2"],
    "greet":    ["jump", "idle2"],
    "interact": ["stand", "jump"],
}


def cutout(src: Path, dst: Path) -> None:
    """边缘泛洪抠白底 + 去白边 + 去孤立噪点 + 等比缩放。"""
    im = Image.open(src).convert("RGBA")
    im = flood_remove_bg(im, BG_TOL)

    # 去白边：贴着透明区的浅白像素按颜色距离削弱 alpha，避免深色壁纸上一圈白毛边
    px = im.load()
    w, h = im.size
    bg = (255, 255, 255)
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            near_trans = any(
                0 <= nx < w and 0 <= ny < h and px[nx, ny][3] == 0
                for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1))
            )
            if near_trans and min(r, g, b) > 205 and max(r, g, b) - min(r, g, b) < 26:
                # 越接近纯白越透明，保留抗锯齿过渡
                near = 1.0 - (min(r, g, b) - 205) / 50.0
                px[x, y] = (r, g, b, int(a * max(0.0, 1.0 - near * 0.85)))
    im = despeckle(im, 60)
    im = autocrop(im, pad=2)

    # 等比缩放到最长边 <= MAX_SIDE，供 pipeline.align 放进 256 画布
    scale = MAX_SIDE / max(im.width, im.height)
    if scale < 1:
        im = im.resize((max(1, round(im.width * scale)),
                        max(1, round(im.height * scale))), Image.LANCZOS)
    im.putalpha(im.getchannel("A").filter(ImageFilter.GaussianBlur(0.35)))
    im.save(dst)
    print(f"[cutout] {src.name} -> {dst.name} {im.width}x{im.height}")


def build_state(state: str, names: list) -> None:
    """把若干源帧交给 pipeline.py all 做 align/normalize/validate。"""
    staging = WORK / ("stage_" + state)
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)
    for i, name in enumerate(names):
        shutil.copyfile(RAW / f"{name}.png", staging / f"frame_{i:03d}.png")

    out = ROOT / "assets" / "pet" / state
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    # pipeline.py 的 slice 会把多张独立图按文件名顺序当作帧序列
    # 这里直接把 staging 当输入目录，逐帧跑 align + normalize + validate
    aligned = WORK / ("align_" + state)
    if aligned.exists():
        shutil.rmtree(aligned)
    sys.path.insert(0, str(TOOLS))
    from pipeline import step_align, step_normalize, validate_dir
    step_align(staging, aligned)
    step_normalize(aligned, out)
    problems = validate_dir(out)
    print(f"[frames] {state}: {len(names)} frames -> {'PASS' if not problems else 'FAIL'}")
    for p in problems:
        print("  -", p)
    if problems:
        raise SystemExit(f"[frames] {state} 帧校验失败")


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    for name, src in SOURCES.items():
        cutout(src, RAW / f"{name}.png")
    for state, names in STATES.items():
        build_state(state, names)
    print("[frames] 全部帧资产就绪")


if __name__ == "__main__":
    main()
