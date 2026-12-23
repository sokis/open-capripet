#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把工程打包成可双击运行的 macOS .app（无需 electron-builder、无需联网）。

做法：以本地 Electron.app 为壳，把零依赖的工程代码放进 Contents/Resources/app/，
改 Info.plist 为菜单栏应用，换上小羯图标，最后做 ad-hoc 签名。
产物在工作区上级目录：小羯桌宠.app
"""
import hashlib
import importlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_layout as release  # noqa: E402


def _missing_python_deps() -> list[str]:
    missing = []
    for mod in ("PIL", "numpy"):
        try:
            importlib.import_module(mod)
        except ImportError:
            missing.append(mod)
    return missing


def _preflight_python_deps() -> None:
    """一次校验全部 Python 依赖；缺任何一个都切 venv 或给出修复命令。

    以前只按 Pillow 判断：Pillow 在、numpy 缺时，构建跑到 art_check 才炸，
    用户已经等了很久；这里把失败提前到第一步。
    """
    missing = _missing_python_deps()
    if not missing:
        return
    venv = Path(__file__).resolve().parents[2] / ".pet-venv" / "bin" / "python"
    if os.environ.get("PET_BUILD_REEXEC") != "1" and venv.is_file():
        os.environ["PET_BUILD_REEXEC"] = "1"
        raise SystemExit(subprocess.run(
            [str(venv), str(Path(__file__).resolve()), *sys.argv[1:]], check=False
        ).returncode)
    raise SystemExit(
        "[app] ABORT 缺少 Python 依赖：" + ", ".join(missing) + "\n"
        "  修复：python3 -m venv .pet-venv\n"
        "        .pet-venv/bin/pip install pillow numpy\n"
        "  然后重跑 pnpm app:build（脚本会自动切到 .pet-venv）。"
    )


_preflight_python_deps()

from PIL import Image, ImageDraw, ImageFilter  # noqa: E402
import numpy as np  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
VENDOR_ROOT = ROOT / "dist" / "vendor"
VENDOR_MANIFEST = REPO / "tools" / "build" / "runtime-vendor-manifest.json"
OUT = REPO / "小羯桌宠.app"
ELECTRON_APP = ROOT / "node_modules" / "electron" / "dist" / "Electron.app"
FRAME = REPO / "packs" / "capricorn" / "source" / "idle" / "frame_000.png"
TMP = Path("/tmp/capricorn-icon-build")


def source_vendor_dirs(runtime_root: Path) -> list[Path]:
    """runtime/src 下任何名为 vendor 的目录都不允许：生成物只能落 dist/vendor。"""
    src = runtime_root / "src"
    if not src.is_dir():
        return []
    return sorted(p for p in src.rglob("vendor") if p.is_dir())


# 打包前完整性闸门：曾发生过「另一路改动的入口文件被顺手打进 .app」，
# 交付出去的包变成没有帧序列的 solid-3d 版本。这里硬性拦截，宁可打包失败也不发坏包。
def assert_renderer_intact() -> dict:
    cfg_path = ROOT / "src" / "renderer" / "config.json"
    rd_path = ROOT / "src" / "renderer" / "renderer.js"
    html_path = ROOT / "src" / "renderer" / "index.html"
    problems = []

    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception as e:
        raise SystemExit(f"[app] ABORT 配置无法解析：{e}")
    anims = cfg.get("animations") or {}
    if len(anims) < 7:
        problems.append(f"config.json 只有 {len(anims)} 个动画状态（应 >= 7）")
    renderer_kind = (cfg.get("character") or {}).get("renderer")
    if renderer_kind == "solid-3d":
        problems.append("config.json character.renderer = solid-3d（当前主线是帧序列 + WebGL 2.5D）")
    # 渲染器已拆成 renderer.js（启动编排）+ runtime/*.js；校验总和，防止被空壳替换。
    rd_parts = [rd_path, *sorted((ROOT / "src" / "renderer" / "runtime").glob("*.js"))]
    rd_size = sum(p.stat().st_size for p in rd_parts if p.is_file())
    if rd_size < 20000:
        problems.append(f"renderer 实现仅 {rd_size} 字节（应 > 20000，疑似被替换）")
    # 生成物在源码树外：index.html 经 xpet:// 解析到 dist/vendor/renderer/。
    if "dist/vendor/renderer/three.min.js" not in html_path.read_text(encoding="utf-8"):
        problems.append("index.html 未引用 dist/vendor/renderer/three.min.js")
    if not (VENDOR_ROOT / "renderer" / "three.min.js").is_file():
        problems.append("缺少 dist/vendor/renderer/three.min.js，请先跑 pnpm core:vendor")
    if "dist/vendor/renderer/pet-kernel.js" not in html_path.read_text(encoding="utf-8"):
        problems.append("index.html 未引用 dist/vendor/renderer/pet-kernel.js，请先跑 pnpm core:vendor")
    if not (VENDOR_ROOT / "renderer" / "pet-kernel.js").is_file():
        problems.append("缺少 dist/vendor/renderer/pet-kernel.js，请先跑 pnpm core:vendor")
    for stale in source_vendor_dirs(ROOT):
        problems.append(
            f"源码树里不应再有 {stale.relative_to(ROOT).as_posix()}/；"
            "生成物只落 dist/vendor，请删除旧目录"
        )
    source_dir = REPO / "packs" / "capricorn" / "source"
    frames = list(source_dir.glob("*/frame_*.png")) if source_dir.is_dir() else None
    if frames is not None and len(frames) < 100:
        problems.append(f"帧资产只有 {len(frames)} 张（应 >= 100）")

    if problems:
        raise SystemExit(
            "[app] ABORT 渲染层不完整，拒绝打包：\n  - " + "\n  - ".join(problems) +
            "\n  修复：生成物缺失/过期先跑 pnpm core:vendor；"
            "源文件缺失/被替换则从 git 或上一份可用产物恢复。"
        )
    frame_label = str(len(frames)) if frames is not None else "source-free"
    print(f"[app] precheck OK  config v{cfg.get('version')} states={len(anims)} frames={frame_label}")
    return cfg


def assert_art_intact(cfg: dict) -> None:
    """角色完整性 / 画风一致性门禁 —— 打包前的硬闸门。

    事故背景：v15 用图生视频生成了 5 套「侧面 / 斜前方 / 背面」帧，
    AI 自由重绘把角色画崩了（羊角断成悬空碎块、头部被削、鱼尾变纸片、
    满屏噪点）。当时 --gate-view 只验「六套像素指纹不一样」，于是 203 张
    崩坏帧全部 PASS 并被交付到用户桌面。像素差异只能证明「是不同的画」，
    证明不了「是同一个角色、没画崩」。

    现在以原版 walk 为自适应基准，逐套检查最大连通域占比、大碎片数量、
    主体面积、噪点数量、色彩直方图距离；任何一套不过就拒绝打包。
    """
    pet_dir = REPO / "packs" / "capricorn" / "source"
    if not pet_dir.is_dir():
        print("[app][art] 公开快照不含制作源帧，跳过源帧画风比对（pack / atlas 校验仍执行）")
        return
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets"))
    import art_check

    base_paths = sorted(art_check.BASE.glob("frame_*.png"))
    if not base_paths:
        raise SystemExit("[app] ABORT 原版 walk 帧缺失，无法建立美术基准")
    base = art_check.median_stats(base_paths)
    print(f"[app][art] 基准 = 原版 walk（{len(base_paths)} 帧）"
          f" area={base['area']:.0f} largest>={base['largest']:.3f}")

    targets = art_check.frame_dirs(pet_dir)
    bad = []
    for d in targets:
        ok, line = art_check.check_dir(d, base)
        print(f"[app][art] {'PASS' if ok else 'FAIL'}  {line}")
        if not ok:
            bad.append(d.name)
    if bad:
        raise SystemExit(
            "[app] ABORT 角色完整性门禁未过，拒绝打包：\n  - " + "\n  - ".join(bad) +
            "\n  说明：这些素材与用户认可的原版角色结构/画风不一致。\n"
            "  修复：撤掉 AI 自由重绘的素材，或用可控逐帧/分层方式重做后重跑\n"
            "        python tools/assets/art_check.py --all"
        )

    # 配置与素材一致性：viewSets 开着却没把视角库打进包 = 移动时半残
    vs = cfg.get("viewSets") or {}
    if vs.get("enabled") is True:
        miss = [k for k, d in (vs.get("sets") or {}).items()
                if not (pet_dir / (d or {}).get("dir", "")).is_dir()]
        if miss:
            raise SystemExit(f"[app] ABORT viewSets 已启用但素材目录缺失：{', '.join(miss)}")
    print(f"[app] art-check OK  {len(targets)} 套素材均与原版角色一致；"
          f"viewSets.enabled={vs.get('enabled', False)}")


def assert_sprites_intact() -> None:
    """雪碧图规范硬闸门：单图集与逐帧像素 round-trip 必须过，才允许出包。

    打包会把 packs/capricorn/sprites 一起塞进 .app，运行时按单图集取帧；
    如果图集与源帧有任何一像素不同，用户看到的就是「规范说得很好但画面变了」。
    """
    script = REPO / "packages" / "pet-assets" / "scripts" / "check_sprites.py"
    if not script.is_file():
        raise SystemExit(f"[app] ABORT 缺少雪碧图校验脚本 {script}")
    r = subprocess.run([sys.executable, str(script)], capture_output=True, text=True)
    lines = [l for l in (r.stdout + r.stderr).splitlines() if "PASS" in l or "FAIL" in l]
    for line in lines[-3:]:
        print(f"[app][sprites] {line}")
    if r.returncode != 0:
        raise SystemExit(
            "[app] ABORT 雪碧图规范未过，拒绝打包。\n"
            "  修复：pnpm sprites:build && pnpm sprites:check"
        )
    if (REPO / "packs" / "capricorn" / "source").is_dir():
        print("[app] sprites-check OK  单图集 atlas.webp 与源帧逐像素一致")
    else:
        print("[app] sprites-check OK（source-free：只校验 atlas / pack 自洽）")


def assert_extensions_intact() -> None:
    """资料片图集与源帧一致；使用已完成依赖预检的当前 Python。"""
    ext_root = REPO / "extensions"
    if not ext_root.is_dir() or not any(p.is_dir() for p in ext_root.iterdir()):
        print("[app][ext] 公开快照不含资料片，跳过扩展图集校验")
        return
    script = REPO / "tools" / "assets" / "build_ext_sprites.py"
    if not script.is_file():
        raise SystemExit(f"[app] ABORT 缺少资料片图集校验脚本 {script}")
    r = subprocess.run([sys.executable, str(script), "--check"], cwd=REPO,
                       capture_output=True, text=True)
    for line in (r.stdout + r.stderr).splitlines()[-8:]:
        print(f"[app][ext] {line}")
    if r.returncode != 0:
        raise SystemExit("[app] ABORT 资料片图集校验未过，拒绝打包。\n  修复：pnpm ext:check")


def run_node_gate(label: str, script_rel: str, args: list[str], fix_hint: str) -> None:
    """跑 pet-core 的 Node 校验脚本；失败时打印末尾输出并硬中断出包。"""
    node = shutil.which("node")
    if not node:
        raise SystemExit("[app] ABORT 找不到 node，无法运行 pack 校验脚本（需要 Node.js 22+）")
    core_dist = REPO / "packages" / "pet-core" / "dist" / "pet-core.cjs"
    if not core_dist.is_file():
        raise SystemExit(f"[app] ABORT 缺少 {core_dist}，请先跑 pnpm core:vendor")
    script = REPO / script_rel
    if not script.is_file():
        raise SystemExit(f"[app] ABORT 缺少校验脚本 {script}")
    r = subprocess.run([node, str(script), *args], cwd=REPO,
                       capture_output=True, text=True)
    for line in (r.stdout + r.stderr).splitlines()[-8:]:
        print(f"[app][{label}] {line}")
    if r.returncode != 0:
        raise SystemExit(f"[app] ABORT {label} 未过，拒绝打包。\n  修复：{fix_hint}")


def assert_pack_intact() -> None:
    """内置包与运行时生成物完整性闸门：坏包/旧生成物宁可不出包。"""
    stale_dirs = source_vendor_dirs(ROOT)
    if stale_dirs:
        rels = ", ".join(p.relative_to(ROOT).as_posix() + "/" for p in stale_dirs)
        raise SystemExit(f"[app] ABORT 源码树里不应再有 {rels}；生成物只落 dist/vendor/")
    if not VENDOR_MANIFEST.is_file():
        raise SystemExit(f"[app] ABORT 缺少生成物清单 {VENDOR_MANIFEST}")
    manifest = json.loads(VENDOR_MANIFEST.read_text(encoding="utf-8"))
    manifest_root = (REPO / manifest.get("root", "")).resolve()
    if manifest_root != VENDOR_ROOT.resolve():
        raise SystemExit(
            f"[app] ABORT 生成物清单 root 不是 dist/vendor：{manifest.get('root')!r}"
        )
    artifacts = manifest.get("artifacts") or []
    if not artifacts:
        raise SystemExit("[app] ABORT 生成物清单为空")
    expected_files = set()
    expected_sha = set()
    for item in artifacts:
        rel = str(item.get("file") or "")
        sha_rel = str(item.get("sha") or "")
        label = str(item.get("label") or rel)
        if not rel or not sha_rel or ".." in Path(rel).parts or ".." in Path(sha_rel).parts:
            raise SystemExit(f"[app] ABORT 生成物清单条目非法：{item!r}")
        target = VENDOR_ROOT / rel
        sha_file = target.parent / sha_rel
        expected_files.add(target.resolve())
        expected_sha.add(sha_file.resolve())
        rel_display = target.relative_to(REPO).as_posix()
        if not target.is_file() or not sha_file.is_file():
            raise SystemExit(
                f"[app] ABORT 缺少 {rel_display} 或哈希，请先跑 pnpm core:vendor"
            )
        actual = hashlib.sha256(target.read_bytes()).hexdigest()
        expected = sha_file.read_text(encoding="utf-8").strip()
        if actual != expected:
            raise SystemExit(
                f"[app] ABORT {label}哈希不一致：actual={actual[:12]} expected={expected[:12]}"
                "\n  修复：pnpm core:vendor"
            )
    expected = expected_files | expected_sha
    extras = sorted(
        p.relative_to(VENDOR_ROOT).as_posix()
        for p in VENDOR_ROOT.rglob("*")
        if p.is_file() and p.resolve() not in expected
    )
    if extras:
        raise SystemExit(
            "[app] ABORT dist/vendor 含清单外文件，拒绝打包（请跑 pnpm core:vendor 重新生成）：\n  - "
            + "\n  - ".join(extras[:10])
        )

    pack_dir = REPO / "packs" / "capricorn"
    pack_file = pack_dir / "pack.json"
    atlas_file = pack_dir / "sprites" / "atlas.json"
    atlas_image = pack_dir / "sprites" / "atlas.webp"
    manifest_file = pack_dir / "sprites" / "manifest.json"
    persona_dir = pack_dir / "persona"
    if not pack_file.is_file():
        raise SystemExit(f"[app] ABORT 内置包缺少 {pack_file}，请先跑 pnpm pack:gen")
    if not persona_dir.is_dir():
        raise SystemExit(f"[app] ABORT 内置包缺少 persona 目录 {persona_dir}")

    pack = json.loads(pack_file.read_text(encoding="utf-8"))
    states = set((pack.get("animations") or {}).keys())
    if atlas_file.is_file():
        for p in (pack_file, atlas_file, atlas_image):
            if not p.is_file():
                raise SystemExit(
                    f"[app] ABORT 内置包缺少 {p}，请先跑 pnpm pack:gen && pnpm sprites:build"
                )
        if manifest_file.exists():
            raise SystemExit("[app] ABORT 同时存在 atlas.json 与 manifest.json，保留唯一真相")
        mf = json.loads(atlas_file.read_text(encoding="utf-8"))
        if mf.get("format") != "xpet-single-atlas" or mf.get("formatVersion") != 1:
            raise SystemExit("[app] ABORT atlas.json 不是 xpet-single-atlas v1")
        if mf.get("packId") != pack.get("id"):
            raise SystemExit("[app] ABORT atlas.json packId 与 pack.json 不一致")
        if set((mf.get("states") or {}).keys()) != states:
            raise SystemExit("[app] ABORT atlas states 与 pack.animations 不一致")
        frame_count = mf.get("frameCount")
    else:
        for p in (pack_file, manifest_file):
            if not p.is_file():
                raise SystemExit(
                    f"[app] ABORT 内置包缺少 {p}，请先跑 pnpm pack:gen && pnpm sprites:build"
                )
        mf = json.loads(manifest_file.read_text(encoding="utf-8"))
        if mf.get("schemaVersion") != 2:
            raise SystemExit(f"[app] ABORT manifest schemaVersion={mf.get('schemaVersion')}，应为 2")
        if set((mf.get("sheets") or {}).keys()) != states:
            raise SystemExit("[app] ABORT manifest sheets 与 pack.animations 不一致")
        for state, sheet in (mf.get("sheets") or {}).items():
            if not (pack_dir / "sprites" / sheet.get("file", "")).is_file():
                raise SystemExit(f"[app] ABORT 缺少 sheet：{state}/{sheet.get('file')}")
        frame_count = mf.get("source", {}).get("frameCount")

    # 完整规范口径交给 pet-core 自己的校验：validatePack / manifest / PNG / digest / roles
    run_node_gate("pack:check", "packages/pet-core/scripts/pack-check.mjs",
                  ["packs/capricorn", "--assets"],
                  "pnpm pack:check packs/capricorn --assets")
    # pack.json 与 persona 的生成源是制作素材；本仓库不随附这些源，改由 pack:check
    # 校验已提交的生成物。包含源素材的工作区仍跑完整的 gen-pack --check 漂移闸门。
    if (REPO / "packs" / "capricorn" / "source" / "bubbles").is_dir():
        run_node_gate("pack:gen", "packages/pet-core/scripts/gen-pack.mjs", ["--check"], "pnpm pack:gen")
    else:
        print("[app][pack:gen] 未包含制作源，跳过生成源漂移检查")

    print(f"[app] pack-check OK  id={pack.get('id')} states={len(states)} "
          f"frames={frame_count}")


ICON_CANVAS = 1024
ICON_RADIUS_RATIO = 0.22      # 圆角半径占画布比例（满幅圆角方，不缩小图标占地）
ICON_CHAR_RATIO = 0.84        # 角色最长边占画布比例（旧实现只有 ~19%）
ICON_CHAR_CENTER_Y = 0.52     # 角色视觉中心略低于正中，给头顶羊角留呼吸
ICON_MIN_CHAR_RATIO = 0.75    # 回归闸门：角色最长边低于 75% 画布即判定「图标又变小了」
ICON_BBOX_ALPHA = 8           # 裁 alpha bbox 的阈值：滤掉 1~7 级近透明噪点，不裁掉软边
ICON_TILE_TOP = (10, 34, 76)  # 深蓝底顶部（比旧底略深，让中间的蓝光更跳）
ICON_TILE_BOTTOM = (22, 66, 124)
BRAND_HEAD_RATIO = 0.60       # 徽标取角色 bbox 顶部 60%（羊角 + 脸）
BRAND_SIZE = (176, 116)       # 原生尺寸，与 assistant.html 的 width/height 属性一致
BRAND_OUT = ROOT / "src" / "renderer" / "assets" / "brand.png"
ABOUT_ICON_SIZE = (256, 256)  # 「关于小羯」对话框左侧图标（NSAlert 需要显式传图，系统图标缓存可能还是旧图）
ABOUT_ICON_OUT = ROOT / "src" / "renderer" / "assets" / "about-icon.png"


def _alpha_bbox(im: Image.Image) -> tuple[int, int, int, int]:
    """返回 (x0, y0, x1, y1) 的 alpha 边界（右/下不含），空图直接中止。"""
    a = np.array(im.convert("RGBA"))[:, :, 3]
    ys, xs = np.where(a > ICON_BBOX_ALPHA)
    if xs.size == 0:
        raise SystemExit("[app] ABORT 角色素材全透明，找不到 alpha 边界")
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _character_layer() -> Image.Image:
    """按 alpha bbox 裁出角色本体（idle 首帧）；图标与徽标共用同一张角色图。"""
    if FRAME.is_file():
        src = Image.open(FRAME).convert("RGBA")
    else:
        # 公开快照不包含制作源帧；图标/徽标必须仍能从发布用图集的首帧重建。
        atlas_dir = REPO / "packs" / "capricorn" / "sprites"
        atlas_json = atlas_dir / "atlas.json"
        atlas_image = atlas_dir / "atlas.webp"
        if not atlas_json.is_file() or not atlas_image.is_file():
            raise SystemExit("[app] ABORT 缺少 idle 源帧，也没有可用的 capricorn 单图集")
        meta = json.loads(atlas_json.read_text(encoding="utf-8"))
        frames = [f for f in meta.get("frames", []) if f.get("state") == "idle" and f.get("stateIndex") == 0]
        if not frames:
            raise SystemExit("[app] ABORT 单图集缺 idle 首帧，无法生成图标")
        f = frames[0]
        with Image.open(atlas_image) as whole:
            src = whole.crop((f["x"], f["y"], f["x"] + f["w"], f["y"] + f["h"])).convert("RGBA")
    x0, y0, x1, y1 = _alpha_bbox(src)
    return src.crop((x0, y0, x1, y1))


def _rounded_mask(size: int) -> Image.Image:
    """超采样圆角蒙版：2x 画圆角再 LANCZOS 缩回，缩到 16px 时边缘不发毛。"""
    ss = 2
    m = Image.new("L", (size * ss, size * ss), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        (0, 0, size * ss - 1, size * ss - 1), radius=int(size * ss * ICON_RADIUS_RATIO), fill=255
    )
    return m.resize((size, size), Image.LANCZOS)


def _icon_tile(size: int) -> Image.Image:
    """深蓝竖向渐变底（不透明 RGB；圆角在合成完后用蒙版一次性裁）。"""
    ramp = np.linspace(0.0, 1.0, size, dtype=np.float32)
    top, bottom = ICON_TILE_TOP, ICON_TILE_BOTTOM
    col = np.stack([top[i] + (bottom[i] - top[i]) * ramp for i in range(3)], axis=1)
    rgb = np.repeat(col[:, None, :], size, axis=1).astype(np.uint8)
    alpha = np.full((size, size, 1), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([rgb, alpha], axis=2), "RGBA")


def _composite_glow(base: Image.Image, *, center=(0.5, 0.56), radius=0.72,
                    color=(94, 174, 255), strength=0.65, power=1.7) -> None:
    """角色背后的柔和径向蓝光：把深蓝底从躯干周围提亮，小尺寸下角色轮廓才跳得出来。"""
    size = base.size[0]
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx, cy = center[0] * size, center[1] * size
    d = np.sqrt(((xx - cx) / (radius * size)) ** 2 +
                ((yy - cy) / (radius * size * 0.95)) ** 2)
    falloff = np.clip(1.0 - d, 0.0, 1.0) ** power
    layer = np.zeros((size, size, 4), dtype=np.uint8)
    layer[:, :, :3] = color
    layer[:, :, 3] = (falloff * strength * 255).astype(np.uint8)
    base.alpha_composite(Image.fromarray(layer, "RGBA"))


def _composite_shadow(base: Image.Image, alpha: Image.Image, *,
                      blur: float, strength: float, offset_y: int) -> None:
    """按角色 alpha 生成柔和投影：把白绒毛角色从发光底上托起来。"""
    shade = alpha.filter(ImageFilter.GaussianBlur(radius=blur)).point(
        lambda v: int(v * strength)
    )
    layer = Image.new("RGBA", base.size, (4, 10, 26, 0))
    layer.putalpha(shade)
    base.alpha_composite(layer, (0, offset_y))


def render_icon_image():
    """深蓝圆角底 + 小羯角色，1024×1024 RGBA；macOS/Windows/Linux 共用。

    旧实现对 256px 源帧调 Image.thumbnail()：thumbnail 只缩不放，角色只占画布
    ~19%，在 Dock 里就是「背景里一个很小的图标」。现在按 alpha bbox 裁出角色，
    等比放大到最长边 84% 画布、重心略低（52%），背后垫径向蓝光（中心落在
    躯干/鱼尾后方）+ 双层投影。任何一步退回不放大（例如再换回 thumbnail）
    都会被下方占比闸门拦下。
    """
    S = ICON_CANVAS
    base = _icon_tile(S)
    _composite_glow(base)

    char = _character_layer()
    cw, ch = char.size
    scale = S * ICON_CHAR_RATIO / max(cw, ch)
    nw, nh = max(1, round(cw * scale)), max(1, round(ch * scale))
    up = char.resize((nw, nh), Image.LANCZOS)
    # 源帧只有 256px，放大 4.4 倍会软：只对 RGB 做轻微 USM 补边，alpha 保持原样防振铃
    sharp = up.convert("RGB").filter(
        ImageFilter.UnsharpMask(radius=S * 0.004, percent=70, threshold=2)
    )
    sharp.putalpha(up.getchannel("A"))
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    layer.alpha_composite(sharp, (
        round(S * 0.5 - nw / 2),
        round(S * ICON_CHAR_CENTER_Y - nh / 2),
    ))

    alpha = layer.getchannel("A")
    _composite_shadow(base, alpha, blur=S * 0.032, strength=0.60, offset_y=round(S * 0.018))
    _composite_shadow(base, alpha, blur=S * 0.010, strength=0.45, offset_y=round(S * 0.007))
    base.alpha_composite(layer)

    # 回归闸门：量的是真正要合成进图标的角色层 alpha bbox，不是「我以为放大了多少」。
    ys, xs = np.where(np.array(alpha) > ICON_BBOX_ALPHA)
    coverage = max(xs.max() - xs.min() + 1, ys.max() - ys.min() + 1) / S
    print(f"[app][icon] 角色最长边占画布 {coverage * 100:.1f}%"
          f"（下限 {ICON_MIN_CHAR_RATIO * 100:.0f}%）")
    if coverage < ICON_MIN_CHAR_RATIO:
        raise SystemExit(
            f"[app] ABORT 应用图标角色占比过小：最长边仅 {coverage * 100:.1f}% 画布，"
            f"要求 >= {ICON_MIN_CHAR_RATIO * 100:.0f}%。\n"
            "  修复：render_icon_image() 必须按 alpha bbox 放大角色（不要退回 thumbnail / 只缩不放）。"
        )

    out = base.copy()
    out.putalpha(_rounded_mask(S))
    return out


def render_brand_image() -> Image.Image:
    """透明底的小羯头像徽标：羊角 + 脸（角色 bbox 顶部 ~60%），裁到 alpha 边界。

    给助理面板页眉当品牌标记用，不做圆角底板、不带投影，直接叠在页眉背景上。
    原生 BRAND_SIZE（176×116），与 assistant.html 的 <img width/height> 一致，26pt 下清晰。
    """
    char = _character_layer()
    w, h = char.size
    head = char.crop((0, 0, w, max(1, round(h * BRAND_HEAD_RATIO))))
    x0, y0, x1, y1 = _alpha_bbox(head)
    head = head.crop((x0, y0, x1, y1))
    return head.resize(BRAND_SIZE, Image.LANCZOS)


def write_brand_asset(target: Path = BRAND_OUT) -> tuple[int, int]:
    """把 render_brand_image() 写到目标路径；仓库源资产与打包副本共用这条生成链。"""
    img = render_brand_image()
    target.parent.mkdir(parents=True, exist_ok=True)
    img.save(target, optimize=True)
    return img.size


def render_about_icon() -> Image.Image:
    """关于对话框图标：直接缩小 render_icon_image()，与 .app 图标视觉一致。

    macOS 的 NSAlert 会读系统缓存的应用图标；不显式传 icon 时，换新图标后
    关于页仍可能显示旧图。hostkit/about.js 会把这张 PNG 传给 showMessageBox。
    """
    return render_icon_image().resize(ABOUT_ICON_SIZE, Image.LANCZOS)


def write_about_icon(target: Path = ABOUT_ICON_OUT) -> tuple[int, int]:
    """写入关于页图标；打包时和页眉徽标一起重生成，避免旧图残留。"""
    img = render_about_icon()
    target.parent.mkdir(parents=True, exist_ok=True)
    img.save(target, optimize=True)
    return img.size


def make_icon(icns: Path) -> None:
    """深蓝圆角底 + 小羯角色，生成 macOS .icns。"""
    if TMP.exists():
        shutil.rmtree(TMP)
    iconset = TMP / "icon.iconset"
    iconset.mkdir(parents=True)

    bg = render_icon_image()
    # Apple 要求的 10 个固定名字与像素尺寸；多一个少一个都不算合规 iconset。
    for name, size in (
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
        ("icon_512x512@2x.png", 1024),
    ):
        bg.resize((size, size), Image.LANCZOS).save(iconset / name)
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(icns)], check=True)
    print(f"[app] icon -> {icns}")


SIGN_MODES = ("dev", "release")


def sign_mode() -> str:
    mode = os.environ.get("PET_SIGN_MODE", "dev").strip().lower() or "dev"
    if mode not in SIGN_MODES:
        raise SystemExit(f"[app] ABORT PET_SIGN_MODE 只能是 {'/'.join(SIGN_MODES)}，收到 {mode!r}")
    return mode


def release_identity() -> str:
    """release 模式必须能从钥匙串找到 Developer ID；证书只在本机/CI secret。"""
    ident = os.environ.get("PET_SIGN_IDENTITY", "").strip()
    if not ident:
        raise SystemExit(
            "[app] ABORT release 模式缺少 PET_SIGN_IDENTITY。\n"
            "  示例：PET_SIGN_IDENTITY='Developer ID Application: Your Name (TEAMID)' pnpm app:build\n"
            "  证书只走本机钥匙串或 CI secret，不写入仓库/日志。"
        )
    try:
        found = subprocess.run(
            ["security", "find-identity", "-v", "-p", "codesigning"],
            capture_output=True, text=True, check=False
        )
    except OSError as e:
        raise SystemExit(f"[app] ABORT 无法调用 security 检查签名身份：{e}")
    if ident not in (found.stdout + found.stderr):
        raise SystemExit(f"[app] ABORT 钥匙串里找不到签名身份：{ident}")
    return ident


def notary_profile() -> str:
    profile = os.environ.get("PET_NOTARY_PROFILE", "").strip()
    if not profile:
        raise SystemExit(
            "[app] ABORT release 模式缺少 PET_NOTARY_PROFILE。\n"
            "  先用 xcrun notarytool store-credentials 配置本机钥匙串，或让 CI 创建该 profile。"
        )
    return profile


def write_build_info(app: Path, mode: str, version: str) -> None:
    info = release.build_info(
        version,
        "macos",
        release.host_arch(),
        sign_mode=mode,
        electron=release.electron_version(ELECTRON_APP.parent),
    )
    (app / "Contents" / "Resources" / "BUILD_INFO.json").write_text(
        json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def sign_app(app: Path, version: str) -> None:
    mode = sign_mode()
    # 先落构建模式标记再签名：签完再改包内文件会让签名失效。
    marker = app / "Contents" / "Resources" / "BUILD_MODE.txt"
    write_build_info(app, mode, version)
    if mode == "dev":
        marker.write_text("dev-adhoc：仅本机开发版，不能对外分发\n", encoding="utf-8")
        r = subprocess.run(
            ["codesign", "-s", "-", "--deep", "--force", str(app)],
            capture_output=True, text=True, check=False
        )
        if r.returncode != 0:
            print(f"[app] 警告：ad-hoc 签名失败（不影响本机开发标记）：{(r.stderr or '').strip()[:200]}")
        print("[app] 签名：ad-hoc（仅本机开发版，不可对外分发）")
        return
    ident = release_identity()
    profile = notary_profile()
    marker.write_text("release：Developer ID + 公证（全部校验完成后方可分发）\n", encoding="utf-8")
    subprocess.run(["xattr", "-cr", str(app)], check=False)
    r = subprocess.run(
        ["codesign", "--sign", ident, "--deep", "--force", "--options", "runtime", "--timestamp", str(app)],
        capture_output=True, text=True, check=False
    )
    if r.returncode != 0:
        raise SystemExit(f"[app] ABORT release 签名失败：\n{(r.stderr or r.stdout).strip()[:600]}")
    verified = subprocess.run(
        ["codesign", "--verify", "--deep", "--strict", "--verbose=2", str(app)],
        capture_output=True, text=True, check=False
    )
    if verified.returncode != 0:
        raise SystemExit(f"[app] ABORT codesign 完整性校验失败：\n{(verified.stdout + verified.stderr).strip()[:600]}")

    archive = Path("/tmp") / f"xiaojie-notary-{os.getpid()}.zip"
    try:
        subprocess.run(["ditto", "-c", "-k", "--keepParent", str(app), str(archive)], check=True)
        submitted = subprocess.run(
            ["xcrun", "notarytool", "submit", str(archive), "--keychain-profile", profile, "--wait"],
            capture_output=True, text=True, check=False
        )
        if submitted.returncode != 0:
            raise SystemExit(f"[app] ABORT 公证失败：\n{(submitted.stdout + submitted.stderr).strip()[-1200:]}")
        for cmd in (
            ["xcrun", "stapler", "staple", str(app)],
            ["xcrun", "stapler", "validate", str(app)],
            ["spctl", "-a", "-vv", "-t", "execute", str(app)],
        ):
            result = subprocess.run(cmd, capture_output=True, text=True, check=False)
            if result.returncode != 0:
                raise SystemExit(
                    f"[app] ABORT release 校验失败：{' '.join(cmd)}\n"
                    f"{(result.stdout + result.stderr).strip()[:600]}"
                )
    finally:
        archive.unlink(missing_ok=True)
    print(f"[app] 签名：release Developer ID + 公证 + Gatekeeper 校验通过（{ident}）")


def copy_payload(app_dir: Path) -> None:
    """把零依赖的工程载荷复制进 resources/app。

    macOS .app 与 Windows/Linux 便携包共用这一份清单：packs/assets/envs/
    plugins/examples 与 plugins/builtin 少一样都不出包，避免三个平台各自漂移。
    """
    app_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "package.json", app_dir / "package.json")
    # MITNC-1.0 要求随副本保留版权/许可声明；.app / 便携包统一带上根 LICENSE。
    shutil.copyfile(REPO / "LICENSE", app_dir / "LICENSE")
    shutil.copytree(ROOT / "src", app_dir / "src")
    # TS 包与 three 的生成物不在源码树里；随包复制到 app/dist/vendor，
    # 使 src 里的相对引用（../dist/vendor、../../../dist/vendor/renderer）在 .app 内成立。
    if not VENDOR_ROOT.is_dir():
        raise SystemExit("[app] ABORT 缺少 apps/desktop/runtime/dist/vendor，请先跑 pnpm core:vendor")
    shutil.copytree(VENDOR_ROOT, app_dir / "dist" / "vendor")
    print(f"[app] dist/vendor -> dist/vendor  files={sum(1 for p in (app_dir / 'dist' / 'vendor').rglob('*') if p.is_file())}")
    # 面板页眉品牌徽标与图标同源（同一张 idle 首帧、同一套裁切规则）：打包时重生成，
    # 不让 .app 里留着旧徽标；仓库源资产用 `build_app.py --brand` 刷新。
    brand_size = write_brand_asset(app_dir / "src" / "renderer" / "assets" / "brand.png")
    print(f"[app] brand -> src/renderer/assets/brand.png  {brand_size[0]}x{brand_size[1]}")
    about_size = write_about_icon(app_dir / "src" / "renderer" / "assets" / "about-icon.png")
    print(f"[app] about icon -> src/renderer/assets/about-icon.png  {about_size[0]}x{about_size[1]}")
    # 交付包不得携带测试：测试属于仓库，不属于运行时。
    leaked = [
        p for tree in (app_dir / "src", app_dir / "dist")
        for p in tree.rglob("*")
        if p.is_file() and (p.name.endswith(".test.js") or p.name.endswith(".test.ts"))
    ]
    if leaked:
        raise SystemExit(f"[app] ABORT 测试文件被打进交付包：{leaked[:3]}")
    # 门禁实现只在仓库的 apps/desktop/gates，验收时由 gate.mjs 经 PET_GATE_ROOT 加载；
    # 它不属于生产运行时，复制 src 后若再出现就说明有人把门禁放回了交付树。
    if (app_dir / "src" / "gates").exists():
        raise SystemExit("[app] ABORT 门禁实现被打进交付包（应在 apps/desktop/gates/）")
    for stale in source_vendor_dirs(app_dir):
        raise SystemExit(
            f"[app] ABORT 交付包源码树不应再有 {stale.relative_to(app_dir).as_posix()}/"
        )
    # 只随包运行时兜底资源；源帧（assets/pet）、台词源（assets/bubbles）属构建期输入，不进交付。
    for name in ("fallback", "tray"):
        asset_src = ROOT / "assets" / name
        if asset_src.is_dir():
            shutil.copytree(asset_src, app_dir / "assets" / name)
            print(f"[app] assets/{name} -> assets/{name}")
    # 只有 capricorn 内置包进交付；test-pixel 是仓库夹具，绝不打包。
    pack_src = REPO / "packs" / "capricorn"
    if not pack_src.is_dir():
        raise SystemExit(f"[app] ABORT 内置包目录缺失 {pack_src}")
    # source/ 是构建输入（源帧 / 台词源 / profile），运行时不需要，不进交付包。
    shutil.copytree(pack_src, app_dir / "packs" / "capricorn", ignore=shutil.ignore_patterns("source"))
    copied_pack = app_dir / "packs" / "capricorn"
    sprites_dir = copied_pack / "sprites"
    animations = json.loads((copied_pack / "pack.json").read_text(encoding="utf-8")).get("animations") or {}
    if (sprites_dir / "atlas.json").is_file():
        if not (sprites_dir / "atlas.webp").is_file():
            raise SystemExit("[app] ABORT 单图集拷贝缺 atlas.webp")
        atlas_copy = json.loads((sprites_dir / "atlas.json").read_text(encoding="utf-8"))
        if set((atlas_copy.get("states") or {}).keys()) != set(animations.keys()):
            raise SystemExit("[app] ABORT 单图集 states 与 animations 不一致")
        print(f"[app] packs -> packs/capricorn  single-atlas atlas.webp states={len(animations)}")
    else:
        n = sum(len(list(sprites_dir.glob(f"*.{ext}"))) for ext in ("webp", "png"))
        want = len(animations)
        if n != want:
            raise SystemExit(f"[app] ABORT 包拷贝不完整：sheets={n} 应等于 animations={want}")
        print(f"[app] packs -> packs/capricorn  sheets={n}")

    envs_src = REPO / "envs"
    if envs_src.is_dir():
        shutil.copytree(envs_src, app_dir / "envs")
        print(f"[app] envs -> envs  count={len(list((app_dir / 'envs').iterdir()))}")
    else:
        print("[app] envs 未提供，跳过")

    # 示例插件是插件中心「一键安装」的唯一来源，必须随包；缺了宁可不出包。
    examples_src = REPO / "plugins" / "examples"
    if not examples_src.is_dir():
        raise SystemExit(f"[app] ABORT 示例插件目录缺失 {examples_src}")
    shutil.copytree(examples_src, app_dir / "plugins" / "examples")
    n_examples = len([p for p in (app_dir / "plugins" / "examples").iterdir() if p.is_dir()])
    if n_examples < 4:
        raise SystemExit(f"[app] ABORT 示例插件不完整：只有 {n_examples} 个")
    print(f"[app] plugins/examples -> plugins/examples  count={n_examples}")

    builtin_src = REPO / "plugins" / "builtin"
    if builtin_src.is_dir():
        shutil.copytree(builtin_src, app_dir / "plugins" / "builtin")
        n_builtin = len([p for p in (app_dir / "plugins" / "builtin").iterdir() if p.is_dir()])
        print(f"[app] plugins/builtin -> plugins/builtin  count={n_builtin}")
    else:
        print("[app] plugins/builtin 未提供（open-core 快照），跳过")

    # 内置内容扩展包（DLC）可选：有就随包，没有则跳过（用户仍可从目录安装）。
    extensions_src = REPO / "extensions"
    if extensions_src.is_dir():
        # source/ 是重建用源帧，体积大且运行时不需要，不进交付包。
        shutil.copytree(extensions_src, app_dir / "extensions", ignore=shutil.ignore_patterns("source"))
        n_ext = len([p for p in (app_dir / "extensions").iterdir() if p.is_dir()])
        print(f"[app] extensions -> extensions  count={n_ext}")
    else:
        print("[app] extensions 未提供，跳过")


def main() -> None:
    if "--check-env" in sys.argv:
        print(f"[app] python {sys.version.split()[0]} · Pillow {Image.__version__} · numpy {np.__version__}")
        return
    if "--check-sign" in sys.argv:
        mode = sign_mode()
        if mode == "dev":
            print("[app] sign-mode=dev（ad-hoc，仅本机开发版）")
        else:
            ident = release_identity()
            notary_profile()
            print(f"[app] sign-mode=release identity={ident} notary=configured")
        return
    if "--brand" in sys.argv:
        size = write_brand_asset(BRAND_OUT)
        about = write_about_icon(ABOUT_ICON_OUT)
        print(f"[app] brand -> {BRAND_OUT.relative_to(REPO)}  {size[0]}x{size[1]}")
        print(f"[app] about icon -> {ABOUT_ICON_OUT.relative_to(REPO)}  {about[0]}x{about[1]}")
        return
    mode = sign_mode()
    version = release.app_version(release.cli_version())
    if mode == "release":
        release_identity()   # 证书/公证配置缺失时在动旧版本前失败，不产出半成品
        notary_profile()
    print("[app] 提示：优先使用 pnpm app:build；单独跑 build:app 前请先 pnpm core:vendor（生成 dist/vendor）")
    print(f"[app] 签名模式：{mode}" + ("（仅本机开发版）" if mode == "dev" else "（正式发布）"))
    print(f"[app] 版本：{version}  Electron {release.electron_version(ELECTRON_APP.parent)}")
    if not ELECTRON_APP.is_dir():
        raise SystemExit("[app] 缺少 Electron.app，请先运行 pnpm runtime:electron")
    cfg = assert_renderer_intact()    # 先验证再动旧版本，失败时旧 .app 保持可用
    assert_art_intact(cfg)            # 角色完整性：拦住「AI 重绘崩坏但像素确实不同」的素材
    assert_sprites_intact()           # 雪碧图规范：sheet 与源帧逐像素一致 + 配置真值对账
    assert_extensions_intact()        # 资料片图集：使用预检后的 Python，避免裸 app:build 缺 numpy
    assert_pack_intact()              # 内置包 + vendor 哈希：坏包不出包
    if OUT.exists():
        shutil.rmtree(OUT)            # 直接删除旧版本，不再往 /tmp 堆积备份
        print(f"[app] 移除旧版本 {OUT}")

    # macOS 用 ditto 复制 .app：保留符号链接与资源分支，且绕开 Python 沙箱 shim
    # 对 default_app.asar 等大文件的复制限制（shutil.copytree 会报 token refused）
    subprocess.run(["ditto", str(ELECTRON_APP), str(OUT)], check=True)
    app_dir = OUT / "Contents" / "Resources" / "app"
    copy_payload(app_dir)

    make_icon(OUT / "Contents" / "Resources" / "icon.icns")

    plist_path = OUT / "Contents" / "Info.plist"
    with plist_path.open("rb") as f:
        info = plistlib.load(f)
    info.update({
        "CFBundleIdentifier": "com.zeng.capricorn-pet",
        "CFBundleName": "小羯桌宠",
        "CFBundleDisplayName": "小羯桌宠",
        "CFBundleIconFile": "icon.icns",
        "CFBundleShortVersionString": version,
        "CFBundleVersion": version,
        "LSUIElement": True,           # 菜单栏应用，不占 Dock
        "NSHighResolutionCapable": True
    })
    with plist_path.open("wb") as f:
        plistlib.dump(info, f)

    # 本地生成的 app 无 quarantine；dev=ad-hoc（仅本机），release=Developer ID 且校验失败即中止
    subprocess.run(["xattr", "-cr", str(OUT)], check=False)
    sign_app(OUT, version)
    size = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print(f"[app] ready -> {OUT}  ({size / 1024 / 1024:.0f} MB)")

    if "--archive" in sys.argv:
        import archive_macos
        print(f"[app] archive -> {archive_macos.archive_app(version=version)}")


if __name__ == "__main__":
    main()
