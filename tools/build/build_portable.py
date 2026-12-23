#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把工程打包成 Windows / Linux(UOS) 便携开发包（无需 electron-builder、无需联网）。

做法：以目标平台的 Electron dist 为壳（同平台构建时用 runtime 里 npm 装好的，
交叉构建时用 --electron-dist 指向解压好的官方 dist），把工程载荷放进
resources/app，再补齐图标、BUILD_INFO 与启动说明，最后压成 zip / tar.gz。

产物统一落到 release/<version>/<platform>-<arch>/（规则见 release_layout.py），
中间解压目录留在 work/portable/ 下，不混进交付目录。

macOS 仍走 build_app.py（Electron.app 外壳 + codesign）；这里复用它的
预检与 copy_payload，保证三个平台打进包里的东西完全一致。

用法：
    python tools/build/build_portable.py --platform win32
    python tools/build/build_portable.py --platform linux

交叉构建（在 macOS 上出 Windows 包）：从镜像下载对应平台的 Electron
（https://npmmirror.com/mirrors/electron/<version>/electron-v<version>-win32-x64.zip），
解压后用 --electron-dist 指过去（也可用 PET_ELECTRON_DIST 环境变量）：

    python tools/build/build_portable.py --platform win32 --arch x64 \
        --electron-dist work/portable/electron-win32-x64
"""
import argparse
import os
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

# build_app 在模块加载时会检查 Python 依赖；置位后缺依赖直接报错，
# 不会把本脚本的 argv 透传给 build_app 去跑 macOS 打包。
os.environ.setdefault("PET_BUILD_REEXEC", "1")
sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_app  # noqa: E402
import release_layout as release  # noqa: E402

REPO = build_app.REPO
ROOT = build_app.ROOT
ELECTRON_DIST = ROOT / "node_modules" / "electron" / "dist"
STAGE_ROOT = REPO / "work" / "portable" / "stage"
APP_NAME = "小羯桌宠"

PLATFORMS = {
    "win32": {"kind": "windows", "binary": "electron.exe", "archive": "zip"},
    "linux": {"kind": "linux", "binary": "electron", "archive": "tar.gz"},
}

README = """{name} · 开发构建（未签名）

这是 CI / 本地构建的开发包，不是正式发布版；没有代码签名，首次运行可能被系统提示。

运行方式：
- Windows：双击 {exe}。
- Linux / UOS：执行 ./install.sh 安装到用户目录（注册图标与应用菜单），
  或直接 ./xiaojie-pet 运行（权限不足时先 chmod +x xiaojie-pet）。
  若出现 “SUID sandbox helper binary ...” 错误，可临时用
  ./xiaojie-pet --no-sandbox 启动。

说明：Windows/Linux 运行时尚未在真机上做完整门禁验证（门禁只在 macOS 打包版上
执行），声音（TTS）、前台应用感知等平台相关能力可能降级。

构建信息见 resources/app/BUILD_INFO.json（版本、平台、源码 revision、Electron 版本）。
"""

LINUX_ICON_SIZES = (16, 22, 24, 32, 48, 64, 96, 128, 256, 512)

INSTALL_SH = """#!/bin/sh
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA=${XDG_DATA_HOME:-$HOME/.local/share}
BIN=${XDG_BIN_HOME:-$HOME/.local/bin}
APP="$DATA/xiaojie-pet"
mkdir -p "$APP" "$DATA/applications" "$BIN"
for item in xiaojie-pet resources icons README.txt BUILD_INFO.json; do
  rm -rf "$APP/$item"
  cp -R "$HERE/$item" "$APP/"
done
chmod +x "$APP/xiaojie-pet"
ln -sf "$APP/xiaojie-pet" "$BIN/xiaojie-pet"
# freedesktop 规范：图标按尺寸装进 hicolor 主题，桌面项只写 Icon 名称。
for dir in "$HERE"/icons/hicolor/*/apps; do
  size=$(basename "$(dirname "$dir")")
  mkdir -p "$DATA/icons/hicolor/$size/apps"
  cp "$dir/xiaojie-pet.png" "$DATA/icons/hicolor/$size/apps/xiaojie-pet.png"
done
cat > "$DATA/applications/xiaojie-pet.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=小羯桌宠
Comment=桌面宠物
Exec=$APP/xiaojie-pet
Icon=xiaojie-pet
Terminal=false
Categories=Utility;
StartupWMClass=xiaojie-pet
EOF
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DATA/applications" || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$DATA/icons/hicolor" || true
echo "已安装到 $APP；可从应用菜单启动，或执行 $BIN/xiaojie-pet"
"""


def ensure_runtime_vendor() -> None:
    """干净检出或单平台 release 直跑时补建 runtime 生成物（与 pnpm app:build 同等前提）。"""
    pnpm = shutil.which("pnpm")
    if not pnpm:
        raise SystemExit(
            "[portable] ABORT 找不到 pnpm，无法准备 runtime/dist/vendor；"
            "请安装 pnpm 后重跑（或先 pnpm core:vendor）"
        )
    # Windows 下 shutil.which 返回 pnpm.CMD，需要经 shell 才能启动。
    r = subprocess.run([pnpm, "vendor:ensure"], cwd=REPO, check=False, shell=(os.name == "nt"))
    if r.returncode != 0:
        raise SystemExit("[portable] ABORT pnpm vendor:ensure 失败，无法继续打包")


def make_icons(out: Path, kind: str) -> Path:
    icon = build_app.render_icon_image()
    if kind == "windows":
        # Windows 资源管理器/任务栏常用 16/20/24/32/40/48/64/256；ICO 上限 256。
        ico = out / f"{APP_NAME}.ico"
        icon.save(ico, sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
        return ico

    for size in LINUX_ICON_SIZES:
        target = out / "icons" / "hicolor" / f"{size}x{size}" / "apps" / "xiaojie-pet.png"
        target.parent.mkdir(parents=True, exist_ok=True)
        icon.resize((size, size), build_app.Image.LANCZOS).save(target)
    icon.resize((512, 512), build_app.Image.LANCZOS).save(out / "xiaojie-pet.png")
    install = out / "install.sh"
    install.write_text(INSTALL_SH, encoding="utf-8")
    os.chmod(install, 0o755)
    return out / "xiaojie-pet.png"


def embed_windows_icon(out: Path, ico: Path) -> None:
    """把 .ico 写进 electron.exe 的 PE 资源；否则资源管理器只显示 Electron 图标。"""
    cli = ROOT / "node_modules" / "resedit-cli" / "dist" / "cli.js"
    node = shutil.which("node")
    if not cli.is_file() or not node:
        raise SystemExit("[portable] ABORT 缺少 resedit-cli 或 node，无法写入 exe 图标")
    src = out / "electron.exe"
    tmp = out / "electron-icon.exe"
    r = subprocess.run(
        [node, str(cli), "--in", str(src), "--out", str(tmp),
         "--icon", f"1,{ico}", "--allow-shrink", "--ignore-signed",
         "--file-description", APP_NAME, "--product-name", APP_NAME],
        capture_output=True, text=True, check=False,
    )
    if r.returncode != 0:
        raise SystemExit(f"[portable] ABORT 写入 exe 图标失败：\n{(r.stdout + r.stderr)[-800:]}")
    tmp.replace(src)
    print(f"[portable] exe icon -> {APP_NAME}.exe")


def archive(out: Path, target: Path, kind: str) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    target.unlink(missing_ok=True)
    if kind == "windows":
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for p in sorted(out.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(out.parent))
    else:
        with tarfile.open(target, "w:gz") as t:
            t.add(out, arcname=out.name)
    release.write_sha256(target)
    return target


def build(target_platform: str, arch: str, electron_dist: Path | None = None,
          version: str | None = None, release_root: Path | None = None) -> Path:
    spec = PLATFORMS.get(target_platform)
    if not spec:
        raise SystemExit(
            f"[portable] ABORT 不支持的平台 {target_platform!r}（可选：{', '.join(PLATFORMS)}）"
        )
    kind = spec["kind"]
    version = release.app_version(version)

    dist_dir = (electron_dist
                or (Path(os.environ["PET_ELECTRON_DIST"]) if os.environ.get("PET_ELECTRON_DIST") else None)
                or ELECTRON_DIST)
    if not dist_dir.is_dir():
        raise SystemExit(
            f"[portable] ABORT 缺少 Electron dist：{dist_dir}\n"
            "  请先在目标平台跑 pnpm install && pnpm runtime:electron（会下载对应平台的 Electron），"
            "或用 --electron-dist / PET_ELECTRON_DIST 指向解压好的目标平台 Electron。"
        )
    if not (dist_dir / spec["binary"]).is_file():
        raise SystemExit(
            f"[portable] ABORT Electron dist 不是 {target_platform} 版本"
            f"（{dist_dir} 里找不到 {spec['binary']}）。请在目标平台 runner 上构建，"
            "或用 --electron-dist 指向解压好的目标平台 Electron。"
        )

    ensure_runtime_vendor()
    # 与 macOS 打包同一套硬闸门：渲染层/美术/雪碧图/包与 vendor 哈希。
    cfg = build_app.assert_renderer_intact()
    build_app.assert_art_intact(cfg)
    build_app.assert_sprites_intact()
    build_app.assert_pack_intact()

    out = STAGE_ROOT / version / f"{kind}-{arch}" / f"{APP_NAME}-{kind}-{arch}"
    if out.exists():
        shutil.rmtree(out)
    out.parent.mkdir(parents=True, exist_ok=True)

    print(f"[portable] electron dist -> {out}")
    shutil.copytree(dist_dir, out, symlinks=True)

    app_dir = out / "resources" / "app"
    build_app.copy_payload(app_dir)

    ico = make_icons(out, kind)
    if kind == "windows":
        embed_windows_icon(out, ico)

    binary = out / spec["binary"]
    exe_name = f"{APP_NAME}.exe" if kind == "windows" else "xiaojie-pet"
    binary.rename(out / exe_name)
    if kind != "windows":
        os.chmod(out / exe_name, 0o755)
    print(f"[portable] icon -> {ico.name}")

    (out / "README.txt").write_text(
        README.format(name=APP_NAME, exe=f"{APP_NAME}.exe"), encoding="utf-8"
    )
    info = release.build_info(version, kind, arch, electron=release.electron_version(dist_dir))
    release.write_build_info(app_dir, info)
    target_dir = release.target_dir(version, kind, arch, release_root)
    release.write_build_info(target_dir, info)
    print(f"[portable] BUILD_INFO v{version} {info['platform']}/{info['architecture']} "
          f"electron={info['electronVersion']} rev={info['sourceRevision'][:12]} "
          f"dirty={info['sourceDirty']}")

    size = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(f"[portable] ready -> {out}  ({size / 1024 / 1024:.0f} MB)")
    archive_path = target_dir / release.artifact_name(version, kind, arch, spec["archive"])
    target = archive(out, archive_path, kind)
    print(f"[portable] archive -> {target}  ({target.stat().st_size / 1024 / 1024:.0f} MB)")
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description="构建 Windows / Linux(UOS) 便携开发包")
    parser.add_argument("--platform", required=True, choices=sorted(PLATFORMS))
    parser.add_argument("--arch", default=release.host_arch())
    parser.add_argument("--version", help="覆盖版本号（默认取 runtime package.json；也可用 PET_VERSION）")
    parser.add_argument("--release-dir", help="release 根目录（默认仓库根 release/）")
    parser.add_argument(
        "--electron-dist",
        help="目标平台的 Electron 解压目录（默认 apps/desktop/runtime/node_modules/electron/dist）；"
             "交叉构建时指向从 npmmirror 下载并解压的 electron-vX-<platform>-<arch>",
    )
    args = parser.parse_args()
    build(args.platform, release.normalize_arch(args.arch),
          Path(args.electron_dist).resolve() if args.electron_dist else None,
          version=args.version,
          release_root=Path(args.release_dir).resolve() if args.release_dir else None)


if __name__ == "__main__":
    main()
