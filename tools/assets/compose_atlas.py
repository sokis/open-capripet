#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把宠物包按动作拆分的 sheet 合并成一张无损 WebP，并生成 atlas.json。

这是单图集迁移的第一步：只做「分动作 sheet → 单图集」的确定性合成与自校验，
不改变现有运行时/pack 的读取格式。产物默认落 work/（不入库）。

约定：
  - 输入仍是现有 v2 manifest 的逐状态 sheet；帧统一为 256×256 RGBA；
  - 输出 atlas.webp：WebP lossless(exact=True)，与输入帧逐像素一致；
  - 输出 atlas.json：记录全局帧坐标、状态起始帧、原始 fps/loop/facing 等元数据；
  - layout=packed：所有帧连续紧密排布；state-rows：每个状态另起一行；
  - 不写时间戳：相同输入、参数重复生成字节一致。

用法：
  compose_atlas.py --pack test-pixel
  compose_atlas.py --pack packs/test-pixel --columns 10 --layout state-rows
  compose_atlas.py --pack test-pixel --skin alt --out work/atlas/test-pixel-alt
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
FRAME_SIZE = 256
PADDING = 0
ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{1,31}$")


def die(message: str) -> "NoReturn":
    print(f"[atlas] ABORT {message}", file=sys.stderr)
    raise SystemExit(1)


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        die(f"缺少文件：{path}")
    except json.JSONDecodeError as exc:
        die(f"JSON 非法：{path}（{exc}）")


def resolve_pack(value: str) -> tuple[Path, str]:
    candidate = Path(value)
    if candidate.is_dir():
        pack_dir = candidate.resolve()
        pack = read_json(pack_dir / "pack.json")
        pack_id = pack.get("id")
        if not isinstance(pack_id, str) or not ID_PATTERN.match(pack_id):
            die(f"pack.json id 非法：{pack_id!r}")
        return pack_dir, pack_id
    if not ID_PATTERN.match(value):
        die(f"--pack 需要包 id 或目录路径，收到：{value}")
    pack_dir = ROOT / "packs" / value
    if not pack_dir.is_dir():
        die(f"包不存在：{pack_dir}")
    return pack_dir, value


def choose_columns(counts: list[int], layout: str, max_side: int) -> tuple[int, bool]:
    """选一个接近方形、且不超过 max_side 的列数。返回 (列数, 是否在边长限制内)。"""
    total = sum(counts)
    best: tuple[tuple[int, int, int, int], int, bool] | None = None
    for columns in range(1, total + 1):
        rows = atlas_rows(counts, columns, layout)
        width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
        within = width <= max_side and height <= max_side
        score = (
            0 if within else 1,
            max(width, height),
            abs(width - height),
            columns,
        )
        if best is None or score < best[0]:
            best = (score, columns, within)
    if best is None:
        die("没有可排布的帧")
    return best[1], best[2]


def atlas_rows(counts: list[int], columns: int, layout: str) -> int:
    if columns <= 0:
        die("列数必须是正整数")
    if layout == "state-rows":
        return sum(math.ceil(n / columns) for n in counts)
    return math.ceil(sum(counts) / columns)


def sha256_rgba(image: Image.Image) -> str:
    return hashlib.sha256(image.tobytes()).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description="合并按动作拆分的宠物 sheet 为单张无损 WebP")
    ap.add_argument("--pack", required=True, help="包 id（如 capricorn）或包目录")
    ap.add_argument("--skin", help="可选：把该皮肤的覆盖帧合入图集")
    ap.add_argument("--out", help="输出目录（默认 work/atlas/<pack>，皮肤为 <pack>/skin-<id>）")
    ap.add_argument("--layout", choices=("packed", "state-rows"), default="packed")
    ap.add_argument("--columns", default="auto", help="列数；auto 自动选接近方形的排布")
    ap.add_argument("--max-side", type=int, default=8192, help="单边上限（默认 8192）")
    ap.add_argument("--allow-oversize", action="store_true", help="允许超过单边上限")
    args = ap.parse_args()

    pack_dir, pack_id = resolve_pack(args.pack)
    pack = read_json(pack_dir / "pack.json")
    base_manifest_path = pack_dir / "sprites" / "manifest.json"
    if not base_manifest_path.is_file() and (pack_dir / "sprites" / "atlas.json").is_file():
        die(f"{pack_id} 已经是单图集（sprites/atlas.json），无需再合并")
    base_manifest = read_json(base_manifest_path)

    skin_id = args.skin
    skin_manifest = None
    skin_image_dir = None
    if skin_id is not None:
        if not ID_PATTERN.match(skin_id):
            die(f"皮肤 id 非法：{skin_id!r}")
        skin_dir = pack_dir / "skins" / skin_id
        skin_meta = read_json(skin_dir / "skin.json")
        manifest_rel = skin_meta.get("sprites")
        if not isinstance(manifest_rel, str):
            die(f"皮肤 {skin_id} 缺少 sprites 路径")
        skin_manifest_path = skin_dir / manifest_rel
        skin_manifest = read_json(skin_manifest_path)
        skin_image_dir = skin_manifest_path.parent

    animations = pack.get("animations")
    if not isinstance(animations, dict) or not animations:
        die("pack.json 缺少 animations")
    states = list(animations.keys())
    base_sheets = base_manifest.get("sheets")
    states_meta = base_manifest.get("states")
    if not isinstance(base_sheets, dict) or not isinstance(states_meta, dict):
        die("manifest.json 缺少 sheets/states")

    # 逐状态找有效 sheet：皮肤只覆盖部分状态，其余仍读基础包。
    effective: list[tuple[str, dict, Path, Image.Image]] = []
    for state in states:
        base_sheet = base_sheets.get(state)
        if not isinstance(base_sheet, dict):
            die(f"manifest 缺少状态 {state}")
        sheet = base_sheet
        image_path = pack_dir / "sprites" / base_sheet["file"]
        if skin_manifest is not None:
            skin_sheets = skin_manifest.get("sheets", {})
            if state in skin_sheets:
                sheet = skin_sheets[state]
                image_path = skin_image_dir / sheet["file"]
        try:
            image = Image.open(image_path).convert("RGBA")
        except FileNotFoundError:
            die(f"{state}: sheet 不存在：{image_path}")
        if image.size != (sheet["width"], sheet["height"]):
            die(f"{state}: sheet 实际 {image.size}，manifest 写 {sheet['width']}×{sheet['height']}")
        effective.append((state, sheet, image_path, image))

    counts = [len(sheet["frames"]) for _, sheet, _, _ in effective]
    total = sum(counts)
    if args.columns == "auto":
        columns, within = choose_columns(counts, args.layout, args.max_side)
    else:
        try:
            columns = int(args.columns)
        except ValueError:
            die(f"--columns 必须是正整数或 auto：{args.columns!r}")
        if columns <= 0:
            die("--columns 必须是正整数")
        rows = atlas_rows(counts, columns, args.layout)
        within = (
            columns * FRAME_SIZE <= args.max_side
            and rows * FRAME_SIZE <= args.max_side
        )
    if not within and not args.allow_oversize:
        rows = atlas_rows(counts, columns, args.layout)
        die(
            f"排布 {columns} 列 × {rows} 行（{columns * FRAME_SIZE}×{rows * FRAME_SIZE}）"
            f"超过 max-side={args.max_side}；可减小帧数/调整 columns，或显式 --allow-oversize"
        )
    rows = atlas_rows(counts, columns, args.layout)
    width, height = columns * FRAME_SIZE, rows * FRAME_SIZE
    atlas_image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    frames_out: list[dict] = []
    states_out: dict = {}
    input_bytes = 0
    seen_files: set[Path] = set()

    row_cursor = 0
    global_index = 0
    for (state, sheet, image_path, sheet_image), count in zip(effective, counts):
        if image_path not in seen_files:
            input_bytes += image_path.stat().st_size
            seen_files.add(image_path)
        meta = states_meta.get(state)
        if not isinstance(meta, dict):
            die(f"manifest.states 缺少 {state}")
        if count == 0:
            die(f"{state} 没有帧")
        state_meta = dict(meta)
        state_meta["frameStart"] = global_index
        state_meta["frames"] = count
        states_out[state] = state_meta
        for local_index, frame in enumerate(sheet["frames"]):
            local_x, local_y = frame["x"], frame["y"]
            frame_w, frame_h = frame["w"], frame["h"]
            if frame_w != FRAME_SIZE or frame_h != FRAME_SIZE:
                die(f"{state} 帧 {local_index} 不是 {FRAME_SIZE}×{FRAME_SIZE}")
            if (
                local_x < 0
                or local_y < 0
                or local_x + frame_w > sheet["width"]
                or local_y + frame_h > sheet["height"]
            ):
                die(f"{state} 帧 {local_index} 越出原 sheet")
            crop = sheet_image.crop((local_x, local_y, local_x + frame_w, local_y + frame_h))
            digest = sha256_rgba(crop)
            if digest != frame.get("sha256"):
                die(
                    f"{state} 帧 {local_index} 像素 sha 与 manifest 不符；"
                    "sheet 可能已被手工替换，先重跑对应的 sprites 构建"
                )
            if args.layout == "state-rows":
                x = (local_index % columns) * FRAME_SIZE
                y = (row_cursor + local_index // columns) * FRAME_SIZE
            else:
                x = (global_index % columns) * FRAME_SIZE
                y = (global_index // columns) * FRAME_SIZE
            atlas_image.paste(crop, (x, y))
            out_frame = {
                "index": global_index,
                "state": state,
                "stateIndex": local_index,
                "x": x,
                "y": y,
                "w": frame_w,
                "h": frame_h,
                "sha256": digest,
            }
            if "source" in frame:
                out_frame["source"] = frame["source"]
            frames_out.append(out_frame)
            global_index += 1
        if args.layout == "state-rows":
            row_cursor += math.ceil(count / columns)

    out_dir = (
        Path(args.out).resolve()
        if args.out
        else ROOT / "work" / "atlas" / pack_id / (f"skin-{skin_id}" if skin_id else "")
    )
    out_dir.mkdir(parents=True, exist_ok=True)
    image_path = out_dir / "atlas.webp"
    atlas_image.save(
        image_path,
        format="WEBP",
        lossless=True,
        method=6,
        exact=True,
    )
    atlas_sha256 = hashlib.sha256(image_path.read_bytes()).hexdigest()

    # 编码后逐帧回读，确保单图集没有在 WebP 编解码阶段丢像素/串色。
    decoded = Image.open(image_path).convert("RGBA")
    if decoded.size != (width, height):
        die(f"输出图尺寸 {decoded.size} 与期望 {width}×{height} 不符")
    for frame in frames_out:
        crop = decoded.crop(
            (frame["x"], frame["y"], frame["x"] + frame["w"], frame["y"] + frame["h"])
        )
        if sha256_rgba(crop) != frame["sha256"]:
            die(f"输出图回读校验失败：{frame['state']} 帧 {frame['stateIndex']}")

    output_bytes = image_path.stat().st_size
    manifest = {
        "format": "xpet-single-atlas",
        "formatVersion": 1,
        "generatedBy": "tools/assets/compose_atlas.py",
        "packId": pack_id,
        "skinId": skin_id,
        "atlas": {
            "file": "atlas.webp",
            "format": "webp",
            "lossless": True,
            "sha256": atlas_sha256,
            "width": width,
            "height": height,
            "columns": columns,
            "rows": rows,
            "layout": args.layout,
            "frameSize": {"w": FRAME_SIZE, "h": FRAME_SIZE},
            "padding": PADDING,
        },
        "frameCount": total,
        "states": states_out,
        "roles": base_manifest.get("roles", {}),
        "frames": frames_out,
        "source": {
            "inputBytes": input_bytes,
            "outputBytes": output_bytes,
            "sheetCount": len(effective),
        },
    }
    (out_dir / "atlas.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        f"[atlas] {pack_id}{'/' + skin_id if skin_id else ''}: "
        f"states={len(states)} frames={total} "
        f"atlas={width}×{height} columns={columns} rows={rows} layout={args.layout} "
        f"input={input_bytes / 1048576:.2f}MB output={output_bytes / 1048576:.2f}MB"
    )
    def display(path: Path) -> str:
        try:
            return str(path.relative_to(ROOT))
        except ValueError:
            return str(path)

    print(f"[atlas] wrote {display(image_path)}")
    print(f"[atlas] wrote {display(out_dir / 'atlas.json')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
