#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成资料片动作 contact sheet 预览（每状态抽 6 帧横排）。

帧源是 extensions/<扩展id>/source/<state>/，与 build_ext_sprites.py 一致。
标签里的 [视频] / [微动] 按实际帧数判定：32 帧=视频抽帧，16 帧=单帧微动占位。
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
EXTENSIONS = REPO / "extensions"
OUT = REPO / "work" / "evidence" / "new-actions-preview.png"

# (扩展id, 状态, 中文名)
STATES = [
    ("poseidon-dlc", "poseidon", "海王降临"),
    ("poseidon-dlc", "surf", "踏浪冲浪"),
    ("poseidon-dlc", "rapids", "激流勇进"),
    ("poseidon-dlc", "bubble", "吐泡泡"),
    ("poseidon-dlc", "fish", "钓鱼"),
    ("poseidon-dlc", "summonfish", "召唤鱼群"),
    ("poseidon-dlc", "beach", "沙滩城堡"),
    ("poseidon-dlc", "bikini", "比奇堡"),
    ("companion-dlc", "heart", "比心"),
    ("companion-dlc", "spin", "转圈"),
    ("companion-dlc", "friends", "召唤小伙伴"),
    ("fantasy-dlc", "portal", "时空穿梭"),
    ("fantasy-dlc", "weather", "天气控制"),
    ("fantasy-dlc", "arsenal", "召唤武器"),
]
FONT_CANDIDATES = [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
]
CELL = 128
N_FRAMES = 6
PAD = 24


def main() -> int:
    rows = len(STATES)
    W = PAD * 2 + CELL * N_FRAMES
    H = PAD * 2 + rows * (CELL + 34)
    sheet = Image.new("RGB", (W, H), (26, 28, 38))
    d = ImageDraw.Draw(sheet)
    font = None
    for path in FONT_CANDIDATES:
        try:
            font = ImageFont.truetype(path, 16)
            break
        except OSError:
            continue
    if font is None:
        print("[preview] WARN 找不到中文字体，标签中文会显示成方框")
        font = ImageFont.load_default()

    for r, (ext, st, zh) in enumerate(STATES):
        src = EXTENSIONS / ext / "source" / st
        frames = sorted(src.glob("frame_*.png"))
        if not frames:
            print(f"[preview] ABORT {ext}/{st} 没有源帧（{src}）")
            return 1
        kind = "视频" if len(frames) >= 24 else "微动"
        label = f"{st.upper()}  /  {zh}  [{kind}·{len(frames)}帧]"
        idxs = [round(i * (len(frames) - 1) / (N_FRAMES - 1)) for i in range(N_FRAMES)]
        y = PAD + r * (CELL + 34)
        d.text((PAD, y - 20), label, fill=(220, 225, 240), font=font)
        for c, fi in enumerate(idxs):
            im = Image.open(frames[fi]).convert("RGBA")
            bg = Image.new("RGBA", (CELL, CELL), (44, 47, 62, 255))
            bg.alpha_composite(im.resize((CELL, CELL), Image.LANCZOS))
            sheet.paste(bg.convert("RGB"), (PAD + c * CELL, y))
        if r < rows - 1:
            ly = y + CELL + 12
            d.line([(PAD, ly), (W - PAD, ly)], fill=(48, 52, 68))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT)
    print(f"[preview] {OUT}  {W}x{H}  {rows} 个动作")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
