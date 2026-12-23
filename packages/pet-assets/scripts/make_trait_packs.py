#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成门禁私有 traits 夹具：trait-low / trait-high，含 sleep 状态。

产物无时间戳、字节可复现；不复制 test-pixel 的二进制文件。
"""
from __future__ import annotations

import json
from pathlib import Path

from _pil import require_pil

require_pil(__file__, "trait-packs")
from make_test_pixel import COLUMNS, FRAME, build_sheet, digest_of  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages" / "pet-core" / "fixtures" / "trait-packs"

COUNTS = {"idle": 2, "walk": 2, "drag": 2, "drop": 2, "sleep": 2}
COLORS = {
    "idle": (58, 142, 220, 255),
    "walk": (64, 190, 120, 255),
    "drag": (220, 150, 60, 255),
    "drop": (190, 80, 150, 255),
    "sleep": (50, 60, 90, 255),
}
META = {
    "idle": {"fps": 8, "loop": True, "priority": 0},
    "walk": {"fps": 10, "loop": True, "priority": 1},
    "drag": {"fps": 8, "loop": True, "priority": 8},
    "drop": {"fps": 8, "loop": False, "priority": 9, "next": "idle"},
    "sleep": {"fps": 4, "loop": True, "priority": 3},
}
ROLES = {"idle": "idle", "move": "walk", "drag": "drag", "drop": "drop"}


def write_manifest(dir_: Path, pack_id: str) -> None:
    dir_.mkdir(parents=True, exist_ok=True)
    sheets = {}
    states = {}
    chunks: list[str] = []
    total = 0
    for state, count in COUNTS.items():
        sheet, part, img = build_sheet(state, count, COLORS[state])
        img.save(dir_ / sheet["file"], format="PNG", optimize=True)
        chunks.extend(part)
        sheets[state] = sheet
        meta = {"fps": META[state]["fps"], "loop": META[state]["loop"],
                "priority": META[state]["priority"], "facing": "front", "frames": count}
        role = next((r for r, s in ROLES.items() if s == state), None)
        if role:
            meta["role"] = role
        if "next" in META[state]:
            meta["next"] = META[state]["next"]
        states[state] = meta
        total += count
    manifest = {
        "schemaVersion": 2,
        "frameSize": {"w": FRAME, "h": FRAME},
        "padding": 0,
        "columns": COLUMNS,
        "sheetFormat": "png",
        "sheets": sheets,
        "states": states,
        "roles": ROLES,
        "source": {"packId": pack_id, "frameCount": total, "digest": digest_of(chunks)},
    }
    (dir_ / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[trait-packs] {dir_} states={len(COUNTS)} frames={total} digest={manifest['source']['digest'][:12]}")


def pack_json(pack_id: str, name: str, value: float) -> dict:
    animations = {}
    for state, meta in META.items():
        anim = {"sheet": state, "fps": meta["fps"], "loop": meta["loop"],
                "priority": meta["priority"], "facing": "front"}
        role = next((r for r, s in ROLES.items() if s == state), None)
        if role:
            anim["role"] = role
        if "next" in meta:
            anim["next"] = meta["next"]
        animations[state] = anim
    return {
        "specVersion": 1,
        "id": pack_id,
        "name": name,
        "version": "0.0.1",
        "runtimeConfigVersion": 1,
        "canvas": {"width": 256, "height": 256, "scale": 0.5},
        "anchor": "feet-center",
        "animations": animations,
        "persona": {"name": name, "language": "zh", "dir": "persona"},
        "bubble": {"enabled": False},
        "viewSets": {"enabled": False},
        "behaviors": {
            "idleTimeoutSec": 8,
            "idleBubbleSec": 0,
            "sleepAutoWakeSec": 0,
            "roam": {"enabled": False},
            "micro": {"enabled": False},
            "aware": {"enabled": False},
            "mood": {"enabled": False},
            "systemMonitor": {"enabled": False},
        },
        "traits": {"energy": value, "clinginess": value, "curiosity": value, "laziness": value},
    }


def write_pack(variant: str, name: str, value: float) -> None:
    root = OUT / variant
    write_manifest(root / "sprites", f"trait-{variant}")
    (root / "pack.json").write_text(
        json.dumps(pack_json(f"trait-{variant}", name, value), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")
    persona = root / "persona"
    persona.mkdir(parents=True, exist_ok=True)
    for state in COUNTS:
        (persona / f"{state}.txt").write_text("……\n", encoding="utf-8")


def main() -> int:
    write_pack("low", "性格低", 0.0)
    write_pack("high", "性格高", 1.0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
