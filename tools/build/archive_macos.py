#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把已构建的 小羯桌宠.app 归档到 release/<version>/macos-<arch>/。

只做归档，不重新打包、不重新签名：BUILD_INFO 在 build_app.py 签名前就写进
.app，这里只校验版本一致后复制出来，避免签完再改包内文件。

用法：
    python tools/build/archive_macos.py            # 归档当前根目录的 .app
    pnpm app:archive                               # 同上
"""
import argparse
import platform
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_layout as release  # noqa: E402

APP = release.REPO / "小羯桌宠.app"


def archive_app(version: str | None = None, app: Path = APP,
                arch: str | None = None, release_root: Path | None = None) -> Path:
    app = Path(app)
    if not (app / "Contents" / "Info.plist").is_file():
        raise SystemExit(f"[macos] ABORT 找不到已构建的 {app}，先跑 pnpm app:build")

    version = release.app_version(version)
    arch = release.normalize_arch(arch or platform.machine())
    if arch != release.host_arch():
        raise SystemExit(
            f"[macos] ABORT .app 是 {release.host_arch()} 构建，不能标成 {arch}；"
            "交叉出其他架构的 macOS 包需要对应架构的 Electron 壳，当前脚本不支持"
        )
    info_path = app / "Contents" / "Resources" / "BUILD_INFO.json"
    if not info_path.is_file():
        raise SystemExit(f"[macos] ABORT {app} 里没有 BUILD_INFO.json，先跑 pnpm app:build 重建")
    info = release.read_json(info_path)
    if info.get("version") != version:
        raise SystemExit(
            f"[macos] ABORT {app} 是 v{info.get('version') or '?'}，与目标 v{version} 不一致；"
            "先跑 pnpm app:build 重建（或去掉 --version 覆盖）"
        )

    target = release.target_dir(version, "macos", arch, release_root)
    zip_path = target / release.artifact_name(version, "macos", arch, "zip")
    zip_path.unlink(missing_ok=True)
    # ditto 保留符号链接 / 资源分支，是 macOS .app 归档的规范做法（CI 同款）。
    subprocess.run(["ditto", "-c", "-k", "--keepParent", str(app), str(zip_path)], check=True)
    release.write_sha256(zip_path)
    shutil.copyfile(info_path, target / "BUILD_INFO.json")
    return zip_path


def main() -> None:
    parser = argparse.ArgumentParser(description="归档 macOS .app 到 release/<version>/macos-<arch>/")
    parser.add_argument("--version", help="覆盖版本号（默认取 runtime package.json；也可用 PET_VERSION）")
    parser.add_argument("--app", default=str(APP), help="要归档的 .app 路径")
    parser.add_argument("--arch", default=platform.machine())
    parser.add_argument("--release-dir", help="release 根目录（默认仓库根 release/）")
    args = parser.parse_args()
    target = archive_app(
        version=args.version,
        app=Path(args.app).resolve(),
        arch=args.arch,
        release_root=Path(args.release_dir).resolve() if args.release_dir else None,
    )
    print(f"[macos] archive -> {target}  ({target.stat().st_size / 1024 / 1024:.0f} MB)")


if __name__ == "__main__":
    main()
