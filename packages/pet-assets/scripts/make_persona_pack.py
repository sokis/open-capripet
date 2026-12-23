#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成门禁私有 persona 夹具：persona-pack（中英台词 + 皮肤覆盖）。

产物无时间戳、字节可复现；不复制其它夹具的二进制文件。
"""
from __future__ import annotations

import json
from pathlib import Path

from _pil import require_pil

require_pil(__file__, "persona-pack")
from make_test_pixel import COLUMNS, FRAME, build_sheet, digest_of  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "packages" / "pet-core" / "fixtures" / "persona-pack"

PACK_ID = "persona-pack"
COUNTS = {"idle": 2, "walk": 2, "drag": 2, "drop": 2}
COLORS = {
    "idle": (58, 142, 220, 255),
    "walk": (64, 190, 120, 255),
    "drag": (220, 150, 60, 255),
    "drop": (190, 80, 150, 255),
}
META = {
    "idle": {"fps": 8, "loop": True, "priority": 0},
    "walk": {"fps": 10, "loop": True, "priority": 1},
    "drag": {"fps": 8, "loop": True, "priority": 8},
    "drop": {"fps": 8, "loop": False, "priority": 9, "next": "idle"},
}
ROLES = {"idle": "idle", "move": "walk", "drag": "drag", "drop": "drop"}
LINES = {
    "zh": {
        "idle": "你好，{address}",
        "walk": "散步中",
        "drag": "别拖我",
        "drop": "落地",
    },
    "en": {
        "idle": "Hello, {name}",
        "walk": "Walking",
        "drag": "Don't drag me",
        "drop": "Landed",
    },
}
SKIN_ID = "alt"
SKIN_COUNTS = {"idle": 3}
SKIN_COLORS = {"idle": (240, 200, 70, 255)}
SKIN_LINES = {
    "zh": {"idle": "换了皮肤的{address}"},
    "en": {"idle": "Skin alt, {name}"},
}


def write_manifest(dir_: Path, counts: dict[str, int], colors: dict, pack_id: str) -> None:
    dir_.mkdir(parents=True, exist_ok=True)
    sheets = {}
    states = {}
    chunks: list[str] = []
    total = 0
    for state, count in counts.items():
        sheet, part, img = build_sheet(state, count, colors[state])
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
    print(f"[persona-pack] {dir_} states={len(counts)} frames={total} digest={manifest['source']['digest'][:12]}")


def write_lines(dir_: Path, lines: dict[str, dict[str, str]]) -> None:
    dir_.mkdir(parents=True, exist_ok=True)
    for lang, by_state in lines.items():
        for state, text in by_state.items():
            name = f"{state}.txt" if lang == "zh" else f"{state}_{lang}.txt"
            (dir_ / name).write_text(text + "\n", encoding="utf-8")


def pack_json() -> dict:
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
        "id": PACK_ID,
        "name": "方块",
        "version": "0.0.1",
        "runtimeConfigVersion": 1,
        "canvas": {"width": 256, "height": 256, "scale": 0.5},
        "anchor": "feet-center",
        "animations": animations,
        "persona": {
            "name": "方块",
            "address": "主人",
            "language": "zh",
            "languages": ["zh", "en"],
            "dir": "persona",
        },
        "bubble": {"enabled": True, "showMs": 2500, "typewriter": False, "typeMs": 0},
        "viewSets": {"enabled": False},
        "behaviors": {
            "idleTimeoutSec": 0,
            "idleBubbleSec": 0.5,
            "sleepAutoWakeSec": 0,
            "roam": {"enabled": False},
            "micro": {"enabled": False},
            "aware": {"enabled": False},
            "mood": {"enabled": False},
            "systemMonitor": {"enabled": False},
        },
    }


def main() -> int:
    write_manifest(OUT / "sprites", COUNTS, COLORS, PACK_ID)
    (OUT / "pack.json").write_text(
        json.dumps(pack_json(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_lines(OUT / "persona", LINES)

    skin = OUT / "skins" / SKIN_ID
    write_manifest(skin / "sprites", SKIN_COUNTS, SKIN_COLORS, PACK_ID)
    (skin / "skin.json").write_text(
        json.dumps({
            "specVersion": 1,
            "id": SKIN_ID,
            "name": "演示皮肤",
            "sprites": "sprites/manifest.json",
            "persona": "persona",
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_lines(skin / "persona", SKIN_LINES)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
