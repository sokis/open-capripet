#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""构建产物的唯一落盘规则：release/<version>/<platform>-<arch>/。

三个平台共用一套目录与命名，避免 macOS / Windows / Linux 各写各的：

    release/
      1.1.0/
        macos-arm64/    xiaojie-macos-arm64-1.1.0-dev.zip
                        xiaojie-macos-arm64-1.1.0-dev.zip.sha256
                        BUILD_INFO.json
        windows-x64/    xiaojie-windows-x64-1.1.0-dev.zip  (+ .sha256 / BUILD_INFO.json)
        linux-x64/      xiaojie-linux-x64-1.1.0-dev.zip    (+ .sha256 / BUILD_INFO.json)

约定：
- 版本号唯一真源是 apps/desktop/runtime/package.json 的 version；打 tag 时用
  PET_VERSION（或 --version）覆盖，例如 tag v1.2.0 -> PET_VERSION=1.2.0。
- release/ 是构建产物，gitignore，不入库；中间解压/复制目录放 work/portable/。
- 同一版本重复构建会覆盖同名归档，不堆积多份。
"""
import hashlib
import json
import os
import platform as py_platform
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RELEASE_ROOT = REPO / "release"
CHANNEL = "dev"

PLATFORM_SLUGS = {
    "darwin": "macos",
    "macos": "macos",
    "win32": "windows",
    "windows": "windows",
    "linux": "linux",
}

_VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+){1,3}(?:[-+][0-9A-Za-z.-]+)?$")


def normalize_arch(machine: str) -> str:
    m = (machine or "").strip().lower()
    if m in ("x86_64", "amd64", "x64"):
        return "x64"
    if m in ("arm64", "aarch64"):
        return "arm64"
    return m or "unknown"


def platform_slug(value: str) -> str:
    slug = PLATFORM_SLUGS.get(str(value).strip().lower())
    if not slug:
        raise SystemExit(
            f"[release] ABORT 不支持的平台 {value!r}"
            f"（可选：{', '.join(sorted(set(PLATFORM_SLUGS)))}）"
        )
    return slug


def app_version(explicit: str | None = None) -> str:
    """版本优先级：显式参数 > PET_VERSION > runtime package.json。"""
    raw = explicit or os.environ.get("PET_VERSION") or ""
    if not raw:
        pkg = REPO / "apps" / "desktop" / "runtime" / "package.json"
        try:
            raw = json.loads(pkg.read_text(encoding="utf-8"))["version"]
        except Exception as e:
            raise SystemExit(f"[release] ABORT 无法读取应用版本 {pkg}：{e}")
    version = str(raw).strip()
    if version.startswith("v"):
        version = version[1:]
    if not _VERSION_RE.match(version):
        raise SystemExit(
            f"[release] ABORT 版本号 {version!r} 不合法"
            "（应为 1.2.3 / 1.2.3-beta.1，不能带路径分隔符）"
        )
    return version


def cli_version(argv: list[str] | None = None) -> str | None:
    """从 --version X / --version=X 取版本；没有就返回 None。"""
    argv = list(sys.argv[1:] if argv is None else argv)
    for i, arg in enumerate(argv):
        if arg == "--version" and i + 1 < len(argv):
            return argv[i + 1]
        if arg.startswith("--version="):
            return arg.split("=", 1)[1]
    return None


def target_dir(version: str, plat: str, arch: str, root: Path | None = None) -> Path:
    """release/<version>/<platform>-<arch>/，按需创建。"""
    d = (Path(root) if root else RELEASE_ROOT) / version / f"{platform_slug(plat)}-{arch}"
    d.mkdir(parents=True, exist_ok=True)
    return d


def artifact_name(version: str, plat: str, arch: str, ext: str) -> str:
    """xiaojie-<platform>-<arch>-<version>-dev.<ext>；ext 不带点。"""
    return f"xiaojie-{platform_slug(plat)}-{arch}-{version}-{CHANNEL}.{ext.lstrip('.')}"


def read_json(path: Path) -> dict:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception as e:
        raise SystemExit(f"[release] ABORT 无法解析 {path}：{e}")


def git(*args: str) -> str:
    r = subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, check=False)
    return r.stdout.strip() if r.returncode == 0 else ""


def electron_version(dist: Path | None = None) -> str | None:
    """读 Electron dist 的 version 文件；取不到就退回 runtime 安装的 electron 版本。"""
    candidates = []
    if dist:
        candidates.append(Path(dist) / "version")
    candidates.append(REPO / "apps" / "desktop" / "runtime" / "node_modules" / "electron" / "package.json")
    for p in candidates:
        try:
            if p.suffix == ".json":
                return str(json.loads(p.read_text(encoding="utf-8")).get("version") or "") or None
            return p.read_text(encoding="utf-8").strip() or None
        except Exception:
            continue
    return None


def build_info(
    version: str,
    plat: str,
    arch: str,
    *,
    sign_mode: str = "dev",
    electron: str | None = None,
) -> dict:
    lock_file = REPO / "pnpm-lock.yaml"
    lock_digest = hashlib.sha256(lock_file.read_bytes()).hexdigest() if lock_file.is_file() else None
    # runtime 已并入 pnpm workspace，和 workspace 共用同一份根 lockfile；保留 runtime
    # 键是为了 BUILD_INFO 旧格式兼容（旧消费者按 workspace/runtime 两键读取）。
    locks = {"workspace": lock_digest, "runtime": lock_digest}
    return {
        "version": version,
        "channel": CHANNEL,
        "platform": platform_slug(plat),
        "architecture": arch,
        "electronVersion": electron or electron_version(),
        "signMode": sign_mode,
        "sourceRevision": git("rev-parse", "HEAD") or "unknown",
        "sourceDirty": bool(git("status", "--porcelain")),
        "lockSha256": locks,
    }


def write_build_info(directory: Path, info: dict) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "BUILD_INFO.json"
    target.write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return target


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_sha256(path: Path) -> Path:
    """<archive>.sha256，内容为 `<digest>  <filename>`，兼容 shasum -c。"""
    path = Path(path)
    target = path.with_name(path.name + ".sha256")
    target.write_text(f"{sha256_file(path)}  {path.name}\n", encoding="utf-8")
    return target


def host_platform() -> str:
    return platform_slug(py_platform.system())


def host_arch() -> str:
    return normalize_arch(py_platform.machine())


if __name__ == "__main__":
    # 供 CI / 脚本取版本：python3 tools/build/release_layout.py
    print(app_version(cli_version()))
