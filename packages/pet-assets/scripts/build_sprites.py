#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 capricorn 的状态散帧合成为 packs/capricorn/sprites 下的单图集。

约定：
  - 帧 256×256 RGBA、紧凑排布（packed）、padding=0，自动列数让图集接近方形且单边 ≤8192；
  - 产物固定两张：atlas.json（帧 rect / 状态元数据 / roles / 源帧摘要）与 atlas.webp；
  - 源帧仍是构建期输入 packs/capricorn/source，运行时不读。
  - 不写时间戳：产物可复现，重复生成字节一致，适合进 CI 与打包前校验。
  - WebP lossless(exact=True)：像素与源帧逐字节一致。exact=True 关键——保留
    RGB-under-alpha，否则透明区有色偏、round-trip 校验失败。
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

from _pil import require_pil

require_pil(__file__, "sprites")
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
FRAMES_DIR = ROOT / "packs" / "capricorn" / "source"
PACK_FILE = ROOT / "packs" / "capricorn" / "pack.json"
PROFILE_FILE = ROOT / "packs" / "capricorn" / "source" / "pet-profile.json"
OUT = ROOT / "packs" / "capricorn" / "sprites"

FRAME_SIZE = 256
PADDING = 0
MAX_SIDE = 8192
LAYOUT = "packed"
MOVING_STATES = ("walk", "dash")
ATLAS_FILE = "atlas.webp"
ATLAS_JSON = "atlas.json"


def digest_of(chunks: list[str]) -> str:
    h = hashlib.sha256()
    for c in chunks:
        h.update(c.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def choose_columns(total: int) -> int:
    """选接近方形且单边 ≤ MAX_SIDE 的列数；与 tools/assets/compose_atlas.py 同一评分。"""
    best: tuple[tuple[int, int, int, int], int] | None = None
    for columns in range(1, max(1, total) + 1):
        rows = math.ceil(total / columns)
        width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
        within = width <= MAX_SIDE and height <= MAX_SIDE
        score = (0 if within else 1, max(width, height), abs(width - height), columns)
        if best is None or score < best[0]:
            best = (score, columns)
    if best is None:
        raise SystemExit("[sprites] ABORT 没有可排布的帧")
    columns = best[1]
    rows = math.ceil(total / columns)
    if best[0][0] != 0:
        raise SystemExit(
            f"[sprites] ABORT 无法在单边 {MAX_SIDE} 内整图排布：{total} 帧 / {columns} 列"
        )
    return columns


def main() -> int:
    pack = json.loads(PACK_FILE.read_text(encoding="utf-8"))
    profile = json.loads(PROFILE_FILE.read_text(encoding="utf-8"))
    animations = pack["animations"]
    states = list(animations.keys())

    state_paths: dict[str, list[Path]] = {}
    for st in states:
        paths = sorted((FRAMES_DIR / st).glob("frame_*.png"))
        if not paths:
            raise SystemExit(f"[sprites] ABORT 状态 {st} 没有源帧")
        state_paths[st] = paths

    total = sum(len(v) for v in state_paths.values())
    columns = choose_columns(total)
    rows = math.ceil(total / columns)
    width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
    atlas = Image.new("RGBA", (width, height), (0, 0, 0, 0))

    OUT.mkdir(parents=True, exist_ok=True)
    # 单图集是唯一存储：旧的分状态 sheet / manifest 不保留，避免两份真相并存。
    for pattern in ("*.png", "*.webp"):
        for old in OUT.glob(pattern):
            old.unlink()
    old_manifest = OUT / "manifest.json"
    if old_manifest.exists():
        old_manifest.unlink()

    frames: list[dict] = []
    metas: dict[str, dict] = {}
    digest_chunks: list[str] = []
    global_index = 0
    for st in states:
        paths = state_paths[st]
        spec = animations[st]
        measured = profile.get("facing", {}).get(st, {})
        frame_start = global_index
        for i, p in enumerate(paths):
            im = Image.open(p).convert("RGBA")
            if im.size != (FRAME_SIZE, FRAME_SIZE):
                raise SystemExit(f"[sprites] ABORT {p.name} 尺寸 {im.size}，应为 256×256")
            raw = im.tobytes()
            sha = hashlib.sha256(raw).hexdigest()
            x, y = (global_index % columns) * FRAME_SIZE, (global_index // columns) * FRAME_SIZE
            atlas.paste(im, (x, y))
            frames.append({
                "index": global_index,
                "state": st,
                "stateIndex": i,
                "source": p.name,
                "sha256": sha,
                "x": x, "y": y, "w": FRAME_SIZE, "h": FRAME_SIZE,
            })
            digest_chunks.append(f"{st}/{i}:{p.name}:{sha}")
            global_index += 1

        meta = {
            "fps": spec["fps"],
            "loop": bool(spec.get("loop", False)),
            "priority": spec["priority"],
            "facing": spec.get("facing", "front"),
            "facingMeasured": measured.get("facing", "front"),
            "tailBiasPx": measured.get("tailBiasPx", 0.0),
            "mirrorOnMove": st in MOVING_STATES,
            "frames": len(paths),
            "frameStart": frame_start,
        }
        if spec.get("role"):
            meta["role"] = spec["role"]
        if "moveSpeed" in spec:
            meta["moveSpeed"] = spec["moveSpeed"]
        if "swim" in spec:
            meta["swim"] = spec["swim"]
        metas[st] = meta
        print(f"[sprites] {st:<10} frames={len(paths):>3} "
              f"atlas={width}×{height} columns={columns} rows={rows} "
              f"facing={meta['facing']}/{meta['facingMeasured']}")

    atlas_path = OUT / ATLAS_FILE
    atlas.save(atlas_path, format="WEBP", lossless=True, method=6, exact=True)
    atlas_sha256 = hashlib.sha256(atlas_path.read_bytes()).hexdigest()

    # 编码后逐帧回读，确保单图集没有在 WebP 编解码阶段丢像素。
    decoded = Image.open(atlas_path).convert("RGBA")
    if decoded.size != (width, height):
        raise SystemExit(f"[sprites] ABORT 输出尺寸 {decoded.size} 与期望 {width}×{height} 不符")
    for frame in frames:
        crop = decoded.crop((frame["x"], frame["y"], frame["x"] + FRAME_SIZE, frame["y"] + FRAME_SIZE))
        if hashlib.sha256(crop.tobytes()).hexdigest() != frame["sha256"]:
            raise SystemExit(
                f"[sprites] ABORT 单图集回读不一致：{frame['state']} 帧 {frame['stateIndex']}"
            )

    roles = {spec["role"]: st for st, spec in animations.items() if spec.get("role")}
    manifest = {
        "format": "xpet-single-atlas",
        "formatVersion": 1,
        "generatedBy": "packages/pet-assets/scripts/build_sprites.py",
        "packId": pack["id"],
        "skinId": None,
        "atlas": {
            "file": ATLAS_FILE,
            "format": "webp",
            "lossless": True,
            "sha256": atlas_sha256,
            "width": width,
            "height": height,
            "columns": columns,
            "rows": rows,
            "layout": LAYOUT,
            "frameSize": {"w": FRAME_SIZE, "h": FRAME_SIZE},
            "padding": PADDING,
        },
        "frameCount": total,
        "states": metas,
        "roles": roles,
        "frames": frames,
        "source": {
            "packId": pack["id"],
            "configVersion": pack["runtimeConfigVersion"],
            "profileFile": "packs/capricorn/source/pet-profile.json",
            "frameCount": total,
            "digest": digest_of(digest_chunks),
            "movingStates": list(MOVING_STATES),
        },
    }
    (OUT / ATLAS_JSON).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[sprites] wrote packs/capricorn/sprites/{ATLAS_JSON} + {ATLAS_FILE}  "
          f"states={len(states)} frames={total} atlas={width}×{height} "
          f"columns={columns} rows={rows} size={atlas_path.stat().st_size / 1024 / 1024:.1f}MB "
          f"digest={manifest['source']['digest'][:12]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
