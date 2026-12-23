#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""capricorn 单图集硬校验：atlas.json + 逐像素 round-trip + 像素实测朝向。

只对 capricorn 严格：状态齐全、walk/dash facing 服从 pet-profile、swim 节拍来自实测。
通用包的尺寸/结构校验由 pet-spec/pet-core 负责；本脚本是打包前的小羯专属闸门。
单图集必须只有 atlas.json + atlas.webp 两张生成物，不给分状态 sheet 留后门。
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
ATLAS_JSON = OUT / "atlas.json"
ATLAS_IMAGE = OUT / "atlas.webp"

FRAME_SIZE = 256
MAX_SIDE = 8192
MOVING_STATES = ("walk", "dash")
REQUIRED_ROLES = ("idle", "move", "drag", "drop")
CAPRICORN_STATES = (
    "idle", "walk", "drag", "drop", "sleep", "greet", "interact",
    "crouch", "cheer", "land", "look_left", "look_right", "rise", "sink", "dash",
)
FACING_THRESHOLD = 8.0

ERRORS: list[str] = []
CHECKS = 0


def check(ok: bool, label: str, detail: str = "") -> None:
    global CHECKS
    CHECKS += 1
    if not ok:
        ERRORS.append(f"{label}: {detail}" if detail else label)
        print(f"[sprites] FAIL  {label}  {detail}")
    elif label.startswith("state:"):
        print(f"[sprites] PASS  {label}  {detail}")


def mapping(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def face_of(bias: float) -> str:
    if bias > FACING_THRESHOLD:
        return "left"
    if bias < -FACING_THRESHOLD:
        return "right"
    return "front"


def digest_of(chunks: list[str]) -> str:
    h = hashlib.sha256()
    for c in chunks:
        h.update(c.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def audit_state(
    st: str,
    spec: dict,
    meta: dict,
    frames: list[dict],
    atlas_image: Image.Image,
    measured: dict,
) -> tuple[bool, str, int, list[str]]:
    """单状态全量对账，返回 (ok, detail, 帧数, 参与 digest 的片段)。"""
    paths = sorted((FRAMES_DIR / st).glob("frame_*.png"))
    ok = True
    detail = f"frames={len(frames)} atlas={atlas_image.width}×{atlas_image.height}"
    chunks: list[str] = []

    if len(paths) != len(frames):
        ok = False
        detail += f" 源帧={len(paths)} 不一致"
    if meta.get("frames") != len(frames):
        ok = False
        detail += f" meta.frames={meta.get('frames')}"
    if meta.get("role") != spec.get("role"):
        ok = False
        detail += " role 与 pack 不一致"

    for i, f in enumerate(frames):
        src = paths[i] if i < len(paths) else None
        if src is None:
            ok = False
            break
        src_im = Image.open(src).convert("RGBA")
        raw = src_im.tobytes()
        sha = hashlib.sha256(raw).hexdigest()
        chunks.append(f"{st}/{i}:{src.name}:{sha}")

        rect_ok = (
            f.get("w") == FRAME_SIZE and f.get("h") == FRAME_SIZE
            and f.get("x") + FRAME_SIZE <= atlas_image.width
            and f.get("y") + FRAME_SIZE <= atlas_image.height
        )
        if (
            not rect_ok or f.get("stateIndex") != i or f.get("sha256") != sha
            or f.get("source") != src.name
        ):
            ok = False
            detail += f" 帧{i}元数据不符"
            continue
        cropped = atlas_image.crop((f["x"], f["y"], f["x"] + FRAME_SIZE, f["y"] + FRAME_SIZE))
        if cropped.tobytes() != raw:
            ok = False
            detail += f" 帧{i}像素 round-trip 不一致"

    for key in ("fps", "loop", "priority", "facing"):
        want = spec.get(key, False if key == "loop" else None)
        if meta.get(key) != want:
            ok = False
            detail += f" {key}: manifest={meta.get(key)} pack={want}"
    if ("moveSpeed" in meta) != ("moveSpeed" in spec):
        ok = False
        detail += " moveSpeed 字段存在性与 pack 不一致"
    elif "moveSpeed" in spec and meta.get("moveSpeed") != spec["moveSpeed"]:
        ok = False
        detail += f" moveSpeed: manifest={meta.get('moveSpeed')} pack={spec['moveSpeed']}"
    if ("swim" in meta) != ("swim" in spec):
        ok = False
        detail += " swim 字段存在性与 pack 不一致"
    elif "swim" in spec and meta.get("swim") != spec["swim"]:
        ok = False
        detail += " swim 与 pack 不一致"

    if not measured:
        ok = False
        detail += " 像素档案缺少该状态"
    else:
        if meta.get("facingMeasured") != measured.get("facing"):
            ok = False
            detail += " facingMeasured 与像素档案不一致"
        if abs(float(meta.get("tailBiasPx", 0)) - float(measured.get("tailBiasPx", 0))) > 0.01:
            ok = False
            detail += " tailBiasPx 与像素档案不一致"
        if face_of(float(measured.get("tailBiasPx", 0))) != measured.get("facing"):
            ok = False
            detail += " 像素档案自身朝向判据不自洽"

    if st in MOVING_STATES:
        if meta.get("facing") != measured.get("facing"):
            ok = False
            detail += " 移动状态 facing 未服从像素实测（会倒退）"
        if meta.get("mirrorOnMove") is not True:
            ok = False
            detail += " 移动状态必须 mirrorOnMove"
    elif meta.get("mirrorOnMove") is not False:
        ok = False
        detail += " 站定状态不应按移动方向镜像"

    return ok, detail, len(frames), chunks


def run() -> int:
    if not ATLAS_JSON.is_file():
        print("[sprites] FAIL  packs/capricorn/sprites/atlas.json 不存在，请先跑 pnpm sprites:build")
        return 1
    m = json.loads(ATLAS_JSON.read_text(encoding="utf-8"))
    pack = json.loads(PACK_FILE.read_text(encoding="utf-8"))
    profile = json.loads(PROFILE_FILE.read_text(encoding="utf-8"))

    animations = pack.get("animations")
    profile_facing = profile.get("facing")
    if not isinstance(animations, dict) or not animations:
        print("[sprites] FAIL  pack.animations 缺失或为空")
        return 1
    if not isinstance(profile_facing, dict) or not profile_facing:
        print("[sprites] FAIL  pet-profile.facing 缺失或为空")
        return 1

    check(m.get("format") == "xpet-single-atlas", "format", f"got={m.get('format')}")
    check(m.get("formatVersion") == 1, "format-version", f"got={m.get('formatVersion')}")
    check(m.get("packId") == pack.get("id") == "capricorn", "pack-id",
          f"atlas={m.get('packId')} pack={pack.get('id')}")
    check(m.get("skinId") is None, "skin-id", f"got={m.get('skinId')}")

    atlas = mapping(m.get("atlas"))
    check(atlas.get("file") == "atlas.webp", "atlas-file", f"got={atlas.get('file')}")
    check(atlas.get("format") == "webp" and atlas.get("lossless") is True,
          "atlas-format", f"format={atlas.get('format')} lossless={atlas.get('lossless')}")
    check(atlas.get("frameSize") == {"w": FRAME_SIZE, "h": FRAME_SIZE}, "frame-size",
          f"got={atlas.get('frameSize')}")
    check(atlas.get("padding") == 0, "padding", f"got={atlas.get('padding')}")
    check(atlas.get("layout") == "packed", "layout", f"got={atlas.get('layout')}")

    frames_all = m.get("frames")
    if not isinstance(frames_all, list) or not frames_all:
        print("[sprites] FAIL  atlas.frames 缺失或为空")
        return 1
    columns = atlas.get("columns")
    rows = atlas.get("rows")
    width, height = atlas.get("width"), atlas.get("height")
    geometry_ok = (
        isinstance(columns, int) and columns > 0
        and isinstance(rows, int) and rows > 0
        and width == columns * FRAME_SIZE and height == rows * FRAME_SIZE
        and width <= MAX_SIDE and height <= MAX_SIDE
        and rows == math.ceil(len(frames_all) / columns)
    )
    check(geometry_ok, "atlas-geometry",
          f"{width}×{height} cols={columns} rows={rows} frames={len(frames_all)}")

    generated = sorted(p.name for p in OUT.iterdir() if p.is_file())
    check(generated == ["atlas.json", "atlas.webp"], "single-atlas-only",
          f"files={generated}")
    check(ATLAS_IMAGE.is_file(), "atlas-image-exists", ATLAS_IMAGE.relative_to(ROOT).as_posix())
    atlas_image = Image.open(ATLAS_IMAGE).convert("RGBA") if ATLAS_IMAGE.is_file() else None
    if atlas_image is None:
        check(False, "atlas-image", "无法读取 atlas.webp")
    else:
        check((atlas_image.width, atlas_image.height) == (width, height), "atlas-size",
              f"actual={atlas_image.size} manifest={width}×{height}")
        actual_sha = hashlib.sha256(ATLAS_IMAGE.read_bytes()).hexdigest()
        check(actual_sha == atlas.get("sha256"), "atlas-sha256",
              f"actual={actual_sha[:12]} manifest={str(atlas.get('sha256'))[:12]}")

    check(m.get("frameCount") == len(frames_all), "frame-count",
          f"frames={len(frames_all)} declared={m.get('frameCount')}")

    states = list(animations.keys())
    metas = mapping(m.get("states"))
    roles = mapping(m.get("roles"))
    check(set(states) == set(CAPRICORN_STATES), "capricorn-states",
          f"pack={sorted(states)} want={sorted(CAPRICORN_STATES)}")
    check(set(metas.keys()) == set(states), "meta-set", f"metas={sorted(metas)}")
    check(set(roles) == set(REQUIRED_ROLES), "role-set",
          f"roles={sorted(roles)} want={sorted(REQUIRED_ROLES)}")
    for role in REQUIRED_ROLES:
        expected = next((st for st, spec in animations.items() if spec.get("role") == role), None)
        check(expected is not None and roles.get(role) == expected, f"role:{role}",
              f"manifest={roles.get(role)} pack={expected}")

    frames_by_state: dict[str, list[dict]] = {st: [] for st in states}
    seen_coords: set[tuple[int, int]] = set()
    frame_structure_ok = True
    for i, f in enumerate(frames_all):
        if not isinstance(f, dict):
            frame_structure_ok = False
            continue
        st = f.get("state")
        if f.get("index") != i or st not in frames_by_state:
            frame_structure_ok = False
            continue
        x, y = f.get("x"), f.get("y")
        expect_x = (i % columns) * FRAME_SIZE if isinstance(columns, int) and columns > 0 else None
        expect_y = (i // columns) * FRAME_SIZE if isinstance(columns, int) and columns > 0 else None
        if (
            x != expect_x or y != expect_y
            or f.get("w") != FRAME_SIZE or f.get("h") != FRAME_SIZE
            or (x, y) in seen_coords
        ):
            frame_structure_ok = False
        if isinstance(x, int) and isinstance(y, int):
            seen_coords.add((x, y))
        frames_by_state[st].append(f)
    check(frame_structure_ok, "frame-layout", "index/state/rect 必须与 packed 排布一致且不重叠")

    for st in states:
        meta = mapping(metas.get(st))
        frames = frames_by_state.get(st, [])
        start = meta.get("frameStart")
        expect_start = frames[0].get("index") if frames else None
        indices = [f.get("index") for f in frames]
        contiguous = bool(frames) and indices == list(range(expect_start, expect_start + len(indices)))
        check(start == expect_start and contiguous and meta.get("frames") == len(frames),
              f"state-frames:{st}", f"frameStart={start} frames={len(frames)}")

    source = mapping(m.get("source"))
    check(source.get("packId") == "capricorn" and pack.get("id") == "capricorn",
          "source-pack-id", f"manifest={source.get('packId')} pack={pack.get('id')}")
    profile_file = PROFILE_FILE.relative_to(ROOT).as_posix()
    check(source.get("profileFile") == profile_file,
          "source-profile-file", f"manifest={source.get('profileFile')} want={profile_file}")
    check(source.get("movingStates") == list(MOVING_STATES), "source-moving-states",
          f"manifest={source.get('movingStates')} want={list(MOVING_STATES)}")
    check(source.get("configVersion") == pack.get("runtimeConfigVersion"), "config-version",
          f"manifest={source.get('configVersion')} pack={pack.get('runtimeConfigVersion')}")

    digest_chunks: list[str] = []
    total = 0
    if atlas_image is not None:
        for st in states:
            ok, detail, count, chunks = audit_state(
                st,
                mapping(animations.get(st)),
                mapping(metas.get(st)),
                frames_by_state.get(st, []),
                atlas_image,
                mapping(profile_facing.get(st)),
            )
            digest_chunks.extend(chunks)
            total += count
            check(ok, f"state:{st}", detail)
    else:
        total = len(frames_all)

    check(total == source.get("frameCount"), "source-frame-count",
          f"实际={total} manifest={source.get('frameCount')}")
    check(digest_of(digest_chunks) == source.get("digest"), "source-digest",
          "源帧内容摘要变化，请重跑 pnpm sprites:build")

    swim = mapping(mapping(pack.get("behaviors")).get("swim"))
    if not swim:
        check(False, "behaviors-swim", "pack.behaviors.swim 缺失")
    else:
        check(swim.get("strokeFrames") == profile.get("strokeFrames"), "stroke-frames",
              f"pack={swim.get('strokeFrames')} profile={profile.get('strokeFrames')}")
        got_phase, want_phase = swim.get("pulsePhase"), profile.get("pulsePhase")
        check(isinstance(got_phase, (int, float)) and isinstance(want_phase, (int, float))
              and abs(got_phase - want_phase) < 0.01, "pulse-phase",
              f"pack={got_phase} profile={want_phase}")
        for st in MOVING_STATES:
            got = mapping(mapping(animations.get(st)).get("swim")).get("stridePx")
            want = mapping(profile.get(st)).get("stridePx")
            check(isinstance(got, (int, float)) and isinstance(want, (int, float))
                  and abs(got - want) < 0.01, f"stride:{st}",
                  f"pack={got} profile={want}")

    if ERRORS:
        print(f"[sprites] FAIL  {CHECKS - len(ERRORS)}/{CHECKS} 项通过，{len(ERRORS)} 项失败")
        for e in ERRORS:
            print(f"  - {e}")
        return 1
    print(f"[sprites] PASS  {CHECKS}/{CHECKS} 项  states={len(states)} frames={total}")
    return 0


def run_artifacts_only() -> int:
    """没有制作源帧时的检查：只校验 atlas / pack 自身的一致性。

    不假装验证了「图集与源帧逐像素一致」或像素实测朝向；那两项依赖
    packs/capricorn/source。存在源帧时仍走上面的完整 run()。
    """
    if not ATLAS_JSON.is_file():
        print("[sprites] FAIL  packs/capricorn/sprites/atlas.json 不存在，请先跑 pnpm sprites:build")
        return 1
    m = json.loads(ATLAS_JSON.read_text(encoding="utf-8"))
    pack = json.loads(PACK_FILE.read_text(encoding="utf-8"))
    animations = pack.get("animations")
    if not isinstance(animations, dict) or not animations:
        print("[sprites] FAIL  pack.animations 缺失或为空")
        return 1

    check(m.get("format") == "xpet-single-atlas", "format", f"got={m.get('format')}")
    check(m.get("formatVersion") == 1, "format-version", f"got={m.get('formatVersion')}")
    check(m.get("packId") == pack.get("id") == "capricorn", "pack-id",
          f"atlas={m.get('packId')} pack={pack.get('id')}")
    check(m.get("skinId") is None, "skin-id", f"got={m.get('skinId')}")
    atlas = mapping(m.get("atlas"))
    check(atlas.get("file") == "atlas.webp", "atlas-file", f"got={atlas.get('file')}")
    check(atlas.get("format") == "webp" and atlas.get("lossless") is True,
          "atlas-format", f"format={atlas.get('format')} lossless={atlas.get('lossless')}")
    check(atlas.get("frameSize") == {"w": FRAME_SIZE, "h": FRAME_SIZE}, "frame-size",
          f"got={atlas.get('frameSize')}")
    check(atlas.get("padding") == 0, "padding", f"got={atlas.get('padding')}")
    check(atlas.get("layout") == "packed", "layout", f"got={atlas.get('layout')}")

    frames_all = m.get("frames")
    if not isinstance(frames_all, list) or not frames_all:
        print("[sprites] FAIL  atlas.frames 缺失或为空")
        return 1
    columns, rows = atlas.get("columns"), atlas.get("rows")
    width, height = atlas.get("width"), atlas.get("height")
    geometry_ok = (
        isinstance(columns, int) and columns > 0
        and isinstance(rows, int) and rows > 0
        and width == columns * FRAME_SIZE and height == rows * FRAME_SIZE
        and width <= MAX_SIDE and height <= MAX_SIDE
        and rows == math.ceil(len(frames_all) / columns)
    )
    check(geometry_ok, "atlas-geometry",
          f"{width}×{height} cols={columns} rows={rows} frames={len(frames_all)}")
    generated = sorted(p.name for p in OUT.iterdir() if p.is_file())
    check(generated == ["atlas.json", "atlas.webp"], "single-atlas-only", f"files={generated}")
    if ATLAS_IMAGE.is_file():
        with Image.open(ATLAS_IMAGE) as atlas_image:
            check((atlas_image.width, atlas_image.height) == (width, height), "atlas-size",
                  f"actual={atlas_image.size} manifest={width}×{height}")
        actual_sha = hashlib.sha256(ATLAS_IMAGE.read_bytes()).hexdigest()
        check(actual_sha == atlas.get("sha256"), "atlas-sha256",
              f"actual={actual_sha[:12]} manifest={str(atlas.get('sha256'))[:12]}")
    else:
        check(False, "atlas-image-exists", "atlas.webp 缺失")
    check(m.get("frameCount") == len(frames_all), "frame-count",
          f"frames={len(frames_all)} declared={m.get('frameCount')}")
    check(set(animations.keys()) == set(CAPRICORN_STATES), "capricorn-states",
          f"pack={sorted(animations.keys())} want={sorted(CAPRICORN_STATES)}")

    metas = mapping(m.get("states"))
    check(set(metas.keys()) == set(animations.keys()), "meta-set", f"metas={sorted(metas)}")
    for state, spec in animations.items():
        meta = mapping(metas.get(state))
        frames = [f for f in frames_all if f.get("state") == state]
        check(meta.get("frames") == len(frames), f"state-frames:{state}",
              f"meta={meta.get('frames')} frames={len(frames)}")
        if "role" in spec:
            check(meta.get("role") == spec["role"], f"state-role:{state}",
                  f"meta={meta.get('role')} pack={spec['role']}")
        for key in ("fps", "loop", "priority", "facing"):
            want = spec.get(key, False if key == "loop" else None)
            check(meta.get(key) == want, f"state-{key}:{state}",
                  f"meta={meta.get(key)} pack={want}")
        check(meta.get("mirrorOnMove") is (state in MOVING_STATES), f"state-mirror:{state}",
              f"meta={meta.get('mirrorOnMove')}")

    frame_structure_ok = True
    seen_coords: set[tuple[int, int]] = set()
    for i, f in enumerate(frames_all):
        if not isinstance(f, dict):
            frame_structure_ok = False
            continue
        x, y = f.get("x"), f.get("y")
        if (
            f.get("index") != i or f.get("w") != FRAME_SIZE or f.get("h") != FRAME_SIZE
            or x != (i % columns) * FRAME_SIZE or y != (i // columns) * FRAME_SIZE
            or (x, y) in seen_coords
        ):
            frame_structure_ok = False
        if isinstance(x, int) and isinstance(y, int):
            seen_coords.add((x, y))
    check(frame_structure_ok, "frame-layout", "index/state/rect 必须与 packed 排布一致且不重叠")

    if ERRORS:
        print(f"[sprites] FAIL  {CHECKS - len(ERRORS)}/{CHECKS} 项通过，{len(ERRORS)} 项失败")
        for e in ERRORS:
            print(f"  - {e}")
        return 1
    print(f"[sprites] PASS  {CHECKS}/{CHECKS} 项（source-free：只校验 atlas / pack；源帧像素对账需要 source）")
    return 0


def main() -> int:
    try:
        if not FRAMES_DIR.is_dir():
            print("[sprites] 公开快照缺少 packs/capricorn/source：跳过源帧对账，仅校验发布图集")
            return run_artifacts_only()
        return run()
    except (json.JSONDecodeError, KeyError, OSError, ValueError, TypeError,
            IndexError, AttributeError) as exc:
        print(f"[sprites] FAIL  未预期错误 {type(exc).__name__}: {exc}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
