#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 test-pixel 夹具的基础/皮肤雪碧图与 v2 manifest。

产物无时间戳、字节可复现，可进 CI：重复运行 `pnpm sprites:fixture` 结果一致。
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from _pil import require_pil

require_pil(__file__, "test-pixel")
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[3]
PACK = ROOT / "packs" / "test-pixel"

FRAME = 256
COLUMNS = 10
BASE_COLORS = {
    "idle": (58, 142, 220, 255),
    "walk": (64, 190, 120, 255),
    "drag": (220, 150, 60, 255),
    "drop": (190, 80, 150, 255),
}
ROLES = {"idle": "idle", "move": "walk", "drag": "drag", "drop": "drop"}
META = {
    "idle": {"fps": 8, "loop": True, "priority": 0},
    "walk": {"fps": 10, "loop": True, "priority": 1},
    "drag": {"fps": 8, "loop": True, "priority": 8},
    "drop": {"fps": 8, "loop": False, "priority": 9},
}
BASE_FRAMES = {"idle": 2, "walk": 2, "drag": 2, "drop": 2}
SKIN_ID = "alt"
SKIN_FRAMES = {"idle": 3}
SKIN_COLORS = {"idle": (240, 200, 70, 255)}


def digest_of(chunks: list[str]) -> str:
    h = hashlib.sha256()
    for c in chunks:
        h.update(c.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def draw_frame(color, index: int) -> Image.Image:
    im = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((36, 36, 220, 220), radius=28, fill=color)
    d.rectangle((56 + index * 36, 88, 84 + index * 36, 116), fill=(255, 255, 255, 210))
    return im


def build_sheet(state: str, count: int, color) -> tuple[dict, list[str], Image.Image]:
    rows = (count + COLUMNS - 1) // COLUMNS
    sheet = Image.new("RGBA", (COLUMNS * FRAME, rows * FRAME), (0, 0, 0, 0))
    frames = []
    chunks = []
    for i in range(count):
        im = draw_frame(color, i)
        x, y = (i % COLUMNS) * FRAME, (i // COLUMNS) * FRAME
        sheet.paste(im, (x, y))
        sha = hashlib.sha256(im.tobytes()).hexdigest()
        name = f"frame_{i:03d}.png"
        frames.append({"index": i, "source": name, "sha256": sha, "x": x, "y": y, "w": FRAME, "h": FRAME})
        chunks.append(f"{state}/{i}:{name}:{sha}")
    return ({
        "file": f"{state}.png",
        "width": sheet.width,
        "height": sheet.height,
        "columns": COLUMNS,
        "rows": rows,
        "frames": frames,
    }, chunks, sheet)


def write_manifest(dir_: Path, counts: dict[str, int], colors: dict, pack_id: str) -> None:
    missing = sorted(set(counts) - set(META) | (set(counts) - set(colors)))
    if missing:
        raise SystemExit(f"[test-pixel] 缺少状态定义（META/colors）：{', '.join(missing)}")
    dir_.mkdir(parents=True, exist_ok=True)
    sheets = {}
    metas = {}
    chunks: list[str] = []
    total = 0
    for state, count in counts.items():
        sheet, part, img = build_sheet(state, count, colors[state])
        img.save(dir_ / sheet["file"], format="PNG", optimize=True)
        chunks.extend(part)
        sheets[state] = sheet
        m = META[state]
        metas[state] = {
            "fps": m["fps"], "loop": m["loop"], "priority": m["priority"],
            "facing": "front", "frames": count,
        }
        role = next((r for r, s in ROLES.items() if s == state), None)
        if role:
            metas[state]["role"] = role
        total += count
    manifest = {
        "schemaVersion": 2,
        "frameSize": {"w": FRAME, "h": FRAME},
        "padding": 0,
        "columns": COLUMNS,
        "sheetFormat": "png",
        "sheets": sheets,
        "states": metas,
        "roles": ROLES,
        "source": {
            "packId": pack_id,
            "frameCount": total,
            "digest": digest_of(chunks),
        },
    }
    (dir_ / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[test-pixel] {dir_} states={len(counts)} frames={total} digest={manifest['source']['digest'][:12]}")


def main() -> int:
    write_manifest(PACK / "sprites", BASE_FRAMES, BASE_COLORS, "test-pixel")
    write_manifest(PACK / "skins" / SKIN_ID / "sprites", SKIN_FRAMES, SKIN_COLORS, "test-pixel")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
