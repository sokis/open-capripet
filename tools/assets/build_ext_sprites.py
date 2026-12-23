#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 extensions/<id>/source/<state> 的散帧合成为单图集（或校验旧的 v2 子集）。

约定：
  - 新产物是扩展自己的 sprites/atlas.json + sprites/atlas.webp，格式与
    packages/pet-assets/scripts/build_sprites.py 同源（xpet-single-atlas v1）；
  - 帧 256×256 RGBA、紧凑排布（packed）、padding=0；roles 写空对象，加载层从基础包继承；
  - extension.json 的 sprites 指向 sprites/atlas.json；
  - facingMeasured / tailBiasPx 按 tools/assets/patch_profile_facing.py 的同一算法实测；
  - 不写时间戳：重复生成字节一致。
  - 旧的 sprites/manifest.json + <state>.webp 仍可被 --check 校验；各扩展可独立迁移。

用法：
  build_ext_sprites.py [扩展id ...]          # 省略则构建全部（会迁移旧格式）
  build_ext_sprites.py --check [扩展id ...]  # 只校验，不写文件
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
EXTENSIONS = ROOT / "extensions"
SPECS = ROOT / "tools" / "assets" / "ext_state_specs.json"

FRAME_SIZE = 256
MAX_SIDE = 8192
PADDING = 0
LAYOUT = "packed"
COLUMNS = 10
FIN_TOP = 180          # 鱼尾判据分界，与 patch_profile_facing.py 一致
FACING_THRESHOLD = 8.0
ATLAS_FILE = "atlas.webp"
ATLAS_JSON = "atlas.json"
EXT_MANIFEST = "sprites/manifest.json"
EXT_ATLAS = "sprites/atlas.json"


def mapping(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def digest_of(chunks: list[str]) -> str:
    h = hashlib.sha256()
    for c in chunks:
        h.update(c.encode("utf-8"))
        h.update(b"\n")
    return h.hexdigest()


def measure_facing(paths: list[Path]) -> dict:
    """鱼尾(y>=FIN_TOP)质心 - 身体质心 的水平偏移；>8 朝左 / <-8 朝右 / 否则正面。"""
    alpha = np.stack([
        np.asarray(Image.open(p).convert("RGBA").getchannel("A"), dtype=np.float32)
        for p in paths
    ])
    xx = np.arange(alpha.shape[2])[None, :]
    body, fin = alpha[:, :FIN_TOP, :], alpha[:, FIN_TOP:, :]
    bc = (body * xx).sum(axis=(1, 2)) / np.maximum(body.sum(axis=(1, 2)), 1.0)
    fc = (fin * xx).sum(axis=(1, 2)) / np.maximum(fin.sum(axis=(1, 2)), 1.0)
    bias = float(fc.mean() - bc.mean())
    face = "left" if bias > FACING_THRESHOLD else ("right" if bias < -FACING_THRESHOLD else "front")
    return {"facing": face, "tailBiasPx": round(bias, 2)}


def choose_columns(total: int) -> int:
    best: tuple[tuple[int, int, int, int], int] | None = None
    for columns in range(1, max(1, total) + 1):
        rows = math.ceil(total / columns)
        width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
        within = width <= MAX_SIDE and height <= MAX_SIDE
        score = (0 if within else 1, max(width, height), abs(width - height), columns)
        if best is None or score < best[0]:
            best = (score, columns)
    if best is None:
        raise SystemExit("[ext-sprites] ABORT 没有可排布的帧")
    columns = best[1]
    if best[0][0] != 0:
        raise SystemExit(
            f"[ext-sprites] ABORT 无法在单边 {MAX_SIDE} 内整图排布：{total} 帧 / {columns} 列"
        )
    return columns


def source_paths(ext_dir: Path, state: str) -> list[Path]:
    src_dir = ext_dir / "source" / state
    return sorted(src_dir.glob("frame_*.png")) if src_dir.is_dir() else []


def build(ext_id: str, specs: dict) -> int:
    ext_dir = EXTENSIONS / ext_id
    if not ext_dir.is_dir():
        print(f"[ext-sprites] ABORT 扩展目录不存在：{ext_dir}")
        return 1
    prepared: list[tuple[str, dict, list[Path], dict]] = []
    for state, spec in specs.items():
        paths = source_paths(ext_dir, state)
        if not paths:
            print(f"[ext-sprites] ABORT {ext_id}/{state} 没有源帧（{ext_dir / 'source' / state}）")
            return 1
        prepared.append((state, spec, paths, measure_facing(paths)))

    total = sum(len(paths) for _, _, paths, _ in prepared)
    columns = choose_columns(total)
    rows = math.ceil(total / columns)
    width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
    atlas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    out = ext_dir / "sprites"
    out.mkdir(parents=True, exist_ok=True)

    frames: list[dict] = []
    metas: dict[str, dict] = {}
    digest_chunks: list[str] = []
    global_index = 0
    for state, spec, paths, measured in prepared:
        frame_start = global_index
        for i, p in enumerate(paths):
            im = Image.open(p).convert("RGBA")
            if im.size != (FRAME_SIZE, FRAME_SIZE):
                print(f"[ext-sprites] ABORT {p} 尺寸 {im.size}，应为 256×256")
                return 1
            raw = im.tobytes()
            sha = hashlib.sha256(raw).hexdigest()
            x, y = (global_index % columns) * FRAME_SIZE, (global_index // columns) * FRAME_SIZE
            atlas.paste(im, (x, y))
            frames.append({
                "index": global_index,
                "state": state,
                "stateIndex": i,
                "source": p.name,
                "sha256": sha,
                "x": x, "y": y, "w": FRAME_SIZE, "h": FRAME_SIZE,
            })
            digest_chunks.append(f"{state}/{i}:{p.name}:{sha}")
            global_index += 1
        metas[state] = {
            "fps": spec["fps"],
            "loop": bool(spec.get("loop", False)),
            "priority": spec["priority"],
            "facing": spec.get("facing", "front"),
            "facingMeasured": measured["facing"],
            "tailBiasPx": measured["tailBiasPx"],
            "mirrorOnMove": False,
            "frames": len(paths),
            "frameStart": frame_start,
        }
        print(f"[ext-sprites] {ext_id}/{state:<11} frames={len(paths):>2} "
              f"atlas={width}×{height} columns={columns} rows={rows} "
              f"facing={metas[state]['facing']}/{measured['facing']} bias={measured['tailBiasPx']}")

    # 单图集是唯一存储：清掉旧分状态 sheet 和 manifest。
    for old in list(out.glob("*.png")) + list(out.glob("*.webp")):
        old.unlink()
    old_manifest = out / "manifest.json"
    if old_manifest.is_file():
        old_manifest.unlink()
    atlas_path = out / ATLAS_FILE
    atlas.save(atlas_path, format="WEBP", lossless=True, method=6, exact=True)
    atlas_sha = hashlib.sha256(atlas_path.read_bytes()).hexdigest()

    decoded = Image.open(atlas_path).convert("RGBA")
    if decoded.size != (width, height):
        print(f"[ext-sprites] ABORT 输出尺寸 {decoded.size}，应为 {width}×{height}")
        return 1
    for frame in frames:
        crop = decoded.crop((frame["x"], frame["y"], frame["x"] + FRAME_SIZE, frame["y"] + FRAME_SIZE))
        if hashlib.sha256(crop.tobytes()).hexdigest() != frame["sha256"]:
            print(f"[ext-sprites] ABORT 单图集回读不一致：{frame['state']} 帧 {frame['stateIndex']}")
            return 1

    manifest = {
        "format": "xpet-single-atlas",
        "formatVersion": 1,
        "generatedBy": "tools/assets/build_ext_sprites.py",
        "packId": ext_id,
        "skinId": None,
        "atlas": {
            "file": ATLAS_FILE,
            "format": "webp",
            "lossless": True,
            "sha256": atlas_sha,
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
        "roles": {},
        "frames": frames,
        "source": {
            "packId": ext_id,
            "extensionId": ext_id,
            "frameCount": total,
            "digest": digest_of(digest_chunks),
        },
    }
    (out / ATLAS_JSON).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    ext_path = ext_dir / "extension.json"
    ext_meta = json.loads(ext_path.read_text(encoding="utf-8"))
    if ext_meta.get("sprites") != EXT_ATLAS:
        ext_meta["sprites"] = EXT_ATLAS
        ext_path.write_text(json.dumps(ext_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[ext-sprites] wrote {ext_id}/sprites/{ATLAS_JSON} + {ATLAS_FILE}  "
          f"states={len(metas)} frames={total} atlas={width}×{height} "
          f"size={atlas_path.stat().st_size / 1024:.0f}KB")
    return 0


def check_atlas(ext_id: str, specs: dict, out: Path, ext_dir: Path) -> int:
    atlas_path = out / ATLAS_JSON
    if not atlas_path.is_file():
        print(f"[ext-check] FAIL {ext_id} 缺少 {atlas_path}")
        return 1
    manifest = json.loads(atlas_path.read_text(encoding="utf-8"))
    issues: list[str] = []
    atlas = mapping(manifest.get("atlas"))
    frames_all = manifest.get("frames")
    metas = mapping(manifest.get("states"))
    if not isinstance(frames_all, list) or not frames_all:
        print(f"[ext-check] FAIL {ext_id} atlas.frames 缺失或为空")
        return 1
    if manifest.get("format") != "xpet-single-atlas" or manifest.get("formatVersion") != 1:
        issues.append("格式必须是 xpet-single-atlas v1")
    if manifest.get("packId") != ext_id or manifest.get("skinId") is not None:
        issues.append("packId/skinId 与扩展不一致")
    if atlas.get("file") != ATLAS_FILE or atlas.get("format") != "webp" or atlas.get("lossless") is not True:
        issues.append("atlas.file/format/lossless 非法")
    if atlas.get("frameSize") != {"w": FRAME_SIZE, "h": FRAME_SIZE} or atlas.get("padding") != PADDING:
        issues.append("frameSize/padding 非法")
    if atlas.get("layout") != LAYOUT:
        issues.append(f"layout 必须是 {LAYOUT}")
    columns, rows = atlas.get("columns"), atlas.get("rows")
    width, height = atlas.get("width"), atlas.get("height")
    if not (isinstance(columns, int) and columns > 0 and isinstance(rows, int) and rows > 0
            and width == columns * FRAME_SIZE and height == rows * FRAME_SIZE
            and width <= MAX_SIDE and height <= MAX_SIDE
            and rows == math.ceil(len(frames_all) / columns)):
        issues.append(f"atlas 几何不满足 packed 排布：{width}×{height} cols={columns}")
    if manifest.get("frameCount") != len(frames_all):
        issues.append("frameCount 与 frames 长度不一致")
    generated = sorted(p.name for p in out.iterdir() if p.is_file())
    if generated != [ATLAS_JSON, ATLAS_FILE]:
        issues.append(f"sprites 只应有 atlas.json + atlas.webp：{generated}")
    if set(metas) != set(specs):
        issues.append(f"状态集合不一致：manifest={sorted(metas)} specs={sorted(specs)}")

    image = None
    image_path = out / ATLAS_FILE
    if not image_path.is_file():
        issues.append("缺少 atlas.webp")
    else:
        try:
            image = Image.open(image_path).convert("RGBA")
            if image.size != (width, height):
                issues.append(f"atlas.webp 尺寸 {image.size} 与 manifest 不符")
            actual_sha = hashlib.sha256(image_path.read_bytes()).hexdigest()
            if actual_sha != atlas.get("sha256"):
                issues.append("atlas.webp sha256 与 manifest 不符")
        except Exception as error:
            issues.append(f"无法读取 atlas.webp：{error}")
            image = None

    frames_by_state: dict[str, list[dict]] = {state: [] for state in specs}
    for i, frame in enumerate(frames_all):
        if not isinstance(frame, dict):
            issues.append(f"frames[{i}] 不是对象")
            continue
        state = frame.get("state")
        if state not in frames_by_state:
            issues.append(f"frames[{i}] 状态非法：{state}")
            continue
        frames_by_state[state].append(frame)
        expect_x = (i % columns) * FRAME_SIZE if isinstance(columns, int) and columns > 0 else None
        expect_y = (i // columns) * FRAME_SIZE if isinstance(columns, int) and columns > 0 else None
        if (frame.get("index") != i or frame.get("x") != expect_x or frame.get("y") != expect_y
                or frame.get("w") != FRAME_SIZE or frame.get("h") != FRAME_SIZE):
            issues.append(f"frames[{i}] 索引/rect 与 packed 布局不符")

    chunks: list[str] = []
    for state, spec in specs.items():
        paths = source_paths(ext_dir, state)
        frames = frames_by_state.get(state, [])
        meta = mapping(metas.get(state))
        if not paths:
            issues.append(f"{state}: 没有源帧")
            continue
        if len(frames) != len(paths) or meta.get("frames") != len(paths):
            issues.append(f"{state}: 帧数不一致")
            continue
        expected_start = frames[0].get("index")
        if meta.get("frameStart") != expected_start:
            issues.append(f"{state}: frameStart={meta.get('frameStart')} 应为 {expected_start}")
        measured = measure_facing(paths)
        for key in ("fps", "loop", "priority", "facing"):
            want = spec.get(key)
            if meta.get(key) != want:
                issues.append(f"{state}: {key}={meta.get(key)}，spec={want}")
        if meta.get("facingMeasured") != measured["facing"]:
            issues.append(f"{state}: facingMeasured={meta.get('facingMeasured')}，实测={measured['facing']}")
        if abs(float(meta.get("tailBiasPx", 0)) - measured["tailBiasPx"]) > 0.01:
            issues.append(f"{state}: tailBiasPx={meta.get('tailBiasPx')}，实测={measured['tailBiasPx']}")
        if meta.get("mirrorOnMove") is not False:
            issues.append(f"{state}: mirrorOnMove 必须为 false")
        if image is not None:
            for i, p in enumerate(paths):
                src = Image.open(p).convert("RGBA")
                raw = src.tobytes()
                sha = hashlib.sha256(raw).hexdigest()
                chunks.append(f"{state}/{i}:{p.name}:{sha}")
                frame = frames[i]
                if frame.get("stateIndex") != i or frame.get("source") != p.name or frame.get("sha256") != sha:
                    issues.append(f"{state}#{i}: 帧元数据/哈希与源帧不一致")
                    continue
                crop = image.crop((frame["x"], frame["y"], frame["x"] + FRAME_SIZE, frame["y"] + FRAME_SIZE))
                if crop.tobytes() != raw:
                    issues.append(f"{state}#{i}: 图集像素与源帧不一致")

    source = mapping(manifest.get("source"))
    if source.get("extensionId") != ext_id or source.get("packId") != ext_id:
        issues.append("source.extensionId/packId 与扩展不一致")
    if source.get("frameCount") != len(frames_all):
        issues.append("source.frameCount 与帧数不一致")
    if source.get("digest") != digest_of(chunks):
        issues.append("source.digest 与源帧不一致")

    if issues:
        for item in issues:
            print(f"[ext-check] FAIL {ext_id} {item}")
        return 1
    print(f"[ext-check] PASS {ext_id} states={len(specs)} frames={len(frames_all)}")
    return 0


def check_legacy(ext_id: str, specs: dict, out: Path, ext_dir: Path) -> int:
    manifest_path = out / "manifest.json"
    if not manifest_path.is_file():
        print(f"[ext-check] FAIL {ext_id} 缺少 {manifest_path}")
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    sheets = manifest.get("sheets") if isinstance(manifest.get("sheets"), dict) else {}
    metas = manifest.get("states") if isinstance(manifest.get("states"), dict) else {}
    issues: list[str] = []

    for state, spec in specs.items():
        paths = source_paths(ext_dir, state)
        if not paths:
            issues.append(f"{state}: 没有源帧")
            continue
        sheet = sheets.get(state)
        meta = metas.get(state)
        if not isinstance(sheet, dict) or not isinstance(meta, dict):
            issues.append(f"{state}: manifest 缺少 sheet/state")
            continue
        rows = (len(paths) + COLUMNS - 1) // COLUMNS
        if sheet.get("width") != COLUMNS * FRAME_SIZE or sheet.get("height") != rows * FRAME_SIZE:
            issues.append(f"{state}: sheet 尺寸 {sheet.get('width')}×{sheet.get('height')}，应为 "
                          f"{COLUMNS * FRAME_SIZE}×{rows * FRAME_SIZE}")
        frames = sheet.get("frames")
        if not isinstance(frames, list) or len(frames) != len(paths):
            issues.append(f"{state}: 帧数 {len(frames) if isinstance(frames, list) else '?'}，应为 {len(paths)}")
            continue
        try:
            sheet_img = Image.open(out / sheet["file"]).convert("RGBA")
        except Exception as error:
            issues.append(f"{state}: 无法读取 {sheet.get('file')}：{error}")
            continue
        for i, p in enumerate(paths):
            src = Image.open(p).convert("RGBA")
            if src.size != (FRAME_SIZE, FRAME_SIZE):
                issues.append(f"{state}#{i}: 源帧尺寸 {src.size}，应为 {FRAME_SIZE}×{FRAME_SIZE}")
                continue
            frame = frames[i]
            rect = (frame.get("x"), frame.get("y"), frame.get("w"), frame.get("h"))
            if rect != ((i % COLUMNS) * FRAME_SIZE, (i // COLUMNS) * FRAME_SIZE, FRAME_SIZE, FRAME_SIZE):
                issues.append(f"{state}#{i}: rect {rect} 与列布局不符")
                continue
            crop = sheet_img.crop((rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]))
            if crop.tobytes() != src.tobytes():
                issues.append(f"{state}#{i}: sheet 像素与源帧不一致")
            if frame.get("sha256") != hashlib.sha256(src.tobytes()).hexdigest():
                issues.append(f"{state}#{i}: sha256 与源帧不一致")
        for key in ("fps", "loop", "priority", "facing"):
            if meta.get(key) != spec.get(key):
                issues.append(f"{state}: {key}={meta.get(key)}，spec={spec.get(key)}")
        if meta.get("frames") != len(paths):
            issues.append(f"{state}: frames={meta.get('frames')}，源帧={len(paths)}")

    extra = sorted(set(sheets) - set(specs))
    if extra:
        issues.append(f"manifest 多出状态：{', '.join(extra)}")
    if issues:
        for item in issues:
            print(f"[ext-check] FAIL {ext_id} {item}")
        return 1
    print(f"[ext-check] PASS {ext_id} states={len(specs)}")
    return 0


def check(ext_id: str, specs: dict) -> int:
    ext_dir = EXTENSIONS / ext_id
    out = ext_dir / "sprites"
    ext_path = ext_dir / "extension.json"
    sprites_rel = EXT_MANIFEST
    if ext_path.is_file():
        try:
            sprites_rel = json.loads(ext_path.read_text(encoding="utf-8")).get("sprites") or EXT_MANIFEST
        except Exception:
            sprites_rel = EXT_MANIFEST
    if sprites_rel == EXT_ATLAS:
        return check_atlas(ext_id, specs, out, ext_dir)
    return check_legacy(ext_id, specs, out, ext_dir)


def main() -> int:
    all_specs = json.loads(SPECS.read_text(encoding="utf-8"))
    all_specs = {k: v for k, v in all_specs.items() if not k.startswith("_")}
    check_only = "--check" in sys.argv[1:]
    wanted = [a for a in sys.argv[1:] if not a.startswith("-")] or list(all_specs)
    rc = 0
    for ext_id in wanted:
        if ext_id not in all_specs:
            print(f"[ext-sprites] ABORT 未知扩展 {ext_id}（{SPECS.name} 里没有）")
            rc = 1
            continue
        rc |= check(ext_id, all_specs[ext_id]) if check_only else build(ext_id, all_specs[ext_id])
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
