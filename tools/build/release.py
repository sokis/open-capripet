#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布构建统一入口：一条命令准备 macOS / Windows / Linux 的 release 产物。

    python3 tools/build/release.py --platform all
    python3 tools/build/release.py --platform windows --arch x64 --fetch-electron
    python3 tools/build/release.py --platform macos --skip-build   # 只归档已构建的 .app

它只做编排与预检，真正的打包仍复用：
- macOS   -> pnpm app:build（四道硬闸门） + archive_macos.py
- Windows -> build_portable.py（复用 build_app 的硬闸门）
- Linux   -> build_portable.py

产物统一落 release/<version>/<platform>-<arch>/，并维护 release/<version>/index.json
（各平台归档、sha256、大小、Electron 版本、源码 revision）。release/ 不入库。

平台名对用户是 macos/windows/linux；Windows 的内部构建平台仍是 win32（Electron 命名）。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_layout as release  # noqa: E402

REPO = release.REPO
WORK = REPO / "work" / "portable"
MIRROR = "https://npmmirror.com/mirrors/electron/{version}/electron-v{version}-{plat}-{arch}.zip"

# 用户平台名 -> (build_portable 平台名, Electron 产物平台名)
PORTABLES = {
    "windows": ("win32", "win32"),
    "linux": ("linux", "linux"),
}
ALL_PLATFORMS = ("macos", "windows", "linux")


def log(msg: str) -> None:
    print(f"[release] {msg}", flush=True)


def fail(msg: str):
    raise SystemExit(f"[release] ABORT {msg}")


def host_target() -> str:
    if sys.platform == "darwin":
        return "macos"
    if sys.platform == "win32":
        return "windows"
    return "linux"


def arch_for(platform: str, explicit: str | None) -> str:
    if explicit:
        return release.normalize_arch(explicit)
    return release.host_arch() if platform == "macos" else "x64"


def parse_dist_overrides(values: list[str]) -> dict[str, Path]:
    """--electron-dist windows=/path 或单个裸路径（只构建一个便携平台时）。"""
    overrides: dict[str, Path] = {}
    for value in values:
        if "=" in value:
            name, path = value.split("=", 1)
            overrides[name.strip().lower()] = Path(path).expanduser().resolve()
        else:
            overrides["*"] = Path(value).expanduser().resolve()
    return overrides


def electron_override(platform: str, overrides: dict[str, Path], portable_count: int) -> Path | None:
    if platform in overrides:
        return overrides[platform]
    env_key = f"PET_ELECTRON_DIST_{platform.upper()}"
    if os.environ.get(env_key):
        return Path(os.environ[env_key]).expanduser().resolve()
    if "*" in overrides:
        if portable_count > 1:
            fail("同时构建多个便携平台时 --electron-dist 必须写成 windows=/path 或 linux=/path")
        return overrides["*"]
    if portable_count == 1 and os.environ.get("PET_ELECTRON_DIST"):
        return Path(os.environ["PET_ELECTRON_DIST"]).expanduser().resolve()
    return None


def cached_electron(platform: str, arch: str) -> Path:
    electron_plat = PORTABLES[platform][1]
    return WORK / f"electron-{electron_plat}-{arch}"


def dist_has_binary(path: Path, platform: str) -> bool:
    binary = "electron.exe" if platform == "windows" else "electron"
    return (path / binary).is_file()


def extract_zip(zip_path: Path, dest: Path) -> None:
    """解压并恢复 Unix 权限位（zipfile.extractall 会丢可执行位，Linux 必需）。"""
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            z.extract(info, dest)
            mode = (info.external_attr >> 16) & 0o7777
            if mode:
                try:
                    os.chmod(dest / info.filename, mode)
                except OSError:
                    pass


def fetch_electron(platform: str, arch: str) -> Path:
    electron_plat = PORTABLES[platform][1]
    version = release.electron_version()
    dest = cached_electron(platform, arch)
    if dist_has_binary(dest, platform):
        return dest
    url = MIRROR.format(version=version, plat=electron_plat, arch=arch)
    zip_path = WORK / f"electron-v{version}-{electron_plat}-{arch}.zip"
    WORK.mkdir(parents=True, exist_ok=True)
    if not zip_path.is_file():
        log(f"下载 Electron {version} {electron_plat}-{arch}: {url}")
        tmp = zip_path.with_suffix(".part")
        try:
            with urllib.request.urlopen(url, timeout=120) as resp, tmp.open("wb") as out:
                shutil.copyfileobj(resp, out)
        except Exception as e:
            tmp.unlink(missing_ok=True)
            fail(f"下载 Electron 失败：{e}\n  可手动下载后解压到 {dest}，或用 --electron-dist 指定")
        tmp.replace(zip_path)
    log(f"解压 {zip_path.name} -> {dest}")
    extract_zip(zip_path, dest)
    if not dist_has_binary(dest, platform):
        fail(f"Electron 解压后找不到 {'electron.exe' if platform == 'windows' else 'electron'}：{dest}")
    return dest


def resolve_electron(platform: str, arch: str, overrides: dict[str, Path],
                     portable_count: int, do_fetch: bool, dry_run: bool = False) -> Path:
    explicit = electron_override(platform, overrides, portable_count)
    if explicit:
        if not dist_has_binary(explicit, platform):
            fail(f"--electron-dist 指向的目录不是 {platform}/{arch}：{explicit}")
        return explicit
    cached = cached_electron(platform, arch)
    if dist_has_binary(cached, platform):
        return cached
    # 原生 CI：runtime 里 npm 装的 Electron 就是目标平台，直接用，不必再下载。
    runtime_dist = REPO / "apps" / "desktop" / "runtime" / "node_modules" / "electron" / "dist"
    if host_target() == platform and arch == release.host_arch() and dist_has_binary(runtime_dist, platform):
        return runtime_dist
    if do_fetch:
        if dry_run:
            log(f"dry-run：缺少 {cached.name}，正式构建时会从 npmmirror 下载")
            return cached
        return fetch_electron(platform, arch)
    fail(
        f"缺少 {platform}/{arch} 的 Electron。\n"
        f"  方案 A：加 --fetch-electron 自动从 npmmirror 下载到 {cached}\n"
        f"  方案 B：手动下载并解压后加 --electron-dist {platform}=<目录>\n"
        f"  镜像：{MIRROR.format(version=release.electron_version(), plat=PORTABLES[platform][1], arch=arch)}"
    )


def app_running() -> bool:
    """只匹配本工作区打包出的 .app，避免误伤别的 Electron 应用。"""
    try:
        r = subprocess.run(
            ["pgrep", "-f", f"{REPO}/小羯桌宠.app/Contents/MacOS/Electron"],
            capture_output=True, text=True, check=False,
        )
        return bool(r.stdout.strip())
    except FileNotFoundError:
        return False


def quit_app() -> None:
    log("退出正在运行的桌宠（状态已落盘，退出安全）")
    subprocess.run(["bash", str(REPO / "tools" / "dev" / "quit-pet.sh")], cwd=REPO, check=False)
    if app_running():
        fail("桌宠仍在运行，无法安全替换 .app；请手动退出后重试")


def update_index(version: str, artifact: Path, release_root: Path | None = None) -> None:
    """按平台合并 release/<version>/index.json，方便一眼看到这一版出了哪些包。"""
    root = (release_root or release.RELEASE_ROOT) / version
    index_path = root / "index.json"
    index = {"version": version, "channel": release.CHANNEL, "artifacts": []}
    if index_path.is_file():
        try:
            index = json.loads(index_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    info = release.read_json(artifact.parent / "BUILD_INFO.json")
    entry = {
        "platform": info.get("platform"),
        "architecture": info.get("architecture"),
        "file": artifact.relative_to(root).as_posix(),
        "size": artifact.stat().st_size,
        "sha256": release.sha256_file(artifact),
        "electronVersion": info.get("electronVersion"),
        "sourceRevision": info.get("sourceRevision"),
        "sourceDirty": info.get("sourceDirty"),
    }
    arts = [a for a in index.get("artifacts", [])
            if (a.get("platform"), a.get("architecture")) != (entry["platform"], entry["architecture"])]
    arts.append(entry)
    arts.sort(key=lambda a: (str(a.get("platform")), str(a.get("architecture"))))
    index.update({"version": version, "channel": release.CHANNEL, "artifacts": arts})
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log(f"index -> {index_path.relative_to(REPO)}")


def build_macos(version: str, arch: str, release_root: Path | None, *,
                skip_build: bool, quit_running: bool) -> Path:
    if sys.platform != "darwin":
        fail("macOS 包只能在 macOS 上构建（codesign / ditto）")
    if not skip_build and app_running():
        if quit_running:
            quit_app()
        else:
            fail("小羯桌宠.app 正在运行。先 pnpm app:quit，或加 --quit-running 自动退出")
    if not skip_build:
        log(f"构建 macOS .app（pnpm app:build，版本 {version}）")
        env = os.environ.copy()
        env["PET_VERSION"] = version
        pnpm = shutil.which("pnpm")
        if not pnpm:
            fail("找不到 pnpm")
        subprocess.run([pnpm, "app:build"], cwd=REPO, env=env, check=True)
    import archive_macos
    return archive_macos.archive_app(version=version, arch=arch, release_root=release_root)


def build_portable_target(platform: str, version: str, arch: str, dist: Path,
                          release_root: Path | None) -> Path:
    import build_portable
    build_platform = PORTABLES[platform][0]
    return build_portable.build(
        build_platform, arch, dist, version=version, release_root=release_root,
    )


def target_label(platform: str, arch: str) -> str:
    return f"{release.platform_slug(platform)}-{arch}"


def main() -> None:
    parser = argparse.ArgumentParser(description="统一发布构建：macOS / Windows / Linux -> release/<version>/<platform>-<arch>/")
    parser.add_argument("--platform", choices=(*ALL_PLATFORMS, "all"), default=host_target(),
                        help="要构建的平台（默认当前系统）")
    parser.add_argument("--version", help="覆盖版本号（默认取 runtime package.json；也可用 PET_VERSION）")
    parser.add_argument("--arch", help="覆盖架构（默认 macOS=当前架构，Windows/Linux=x64）")
    parser.add_argument("--electron-dist", action="append", default=[],
                        help="Electron 解压目录，可写 windows=/path、linux=/path；单个裸路径只适用于单平台")
    parser.add_argument("--release-dir", help="release 根目录（默认仓库根 release/）")
    parser.add_argument("--fetch-electron", action="store_true",
                        help="缺少 Windows/Linux Electron 时从 npmmirror 下载")
    parser.add_argument("--skip-build", action="store_true",
                        help="macOS 只归档已构建的 .app（CI 已在前面跑过 app:build）")
    parser.add_argument("--quit-running", action="store_true",
                        help="构建 macOS 前自动退出正在运行的本工作区桌宠")
    parser.add_argument("--dry-run", action="store_true", help="只做预检并打印计划，不构建")
    args = parser.parse_args()

    version = release.app_version(args.version)
    release_root = Path(args.release_dir).expanduser().resolve() if args.release_dir else None
    platforms = list(ALL_PLATFORMS) if args.platform == "all" else [args.platform]
    overrides = parse_dist_overrides(args.electron_dist)
    portable_targets = [p for p in platforms if p in PORTABLES]
    archs = {p: arch_for(p, args.arch) for p in platforms}

    log(f"版本 {version} · 渠道 {release.CHANNEL} · 目标 {', '.join(target_label(p, archs[p]) for p in platforms)}")
    if release.git("status", "--porcelain"):
        log("工作区有未提交改动，BUILD_INFO 会标记 sourceDirty=true")

    # 先做完全部预检，再动手，避免出一半包。
    dists: dict[str, Path] = {}
    if portable_targets and not shutil.which("node"):
        fail("找不到 node：Windows/Linux 打包需要它写入 exe 图标并跑包/vendor 闸门")
    for platform in platforms:
        arch = archs[platform]
        if platform == "macos":
            if arch != release.host_arch():
                fail(f"macOS .app 是 {release.host_arch()} 构建，不能用 --arch {arch} 重新命名")
            if args.skip_build:
                log(f"{target_label(platform, arch)}: 只归档现有 小羯桌宠.app")
            elif sys.platform != "darwin":
                fail("macOS 包只能在 macOS 上构建")
            elif app_running() and not args.quit_running:
                if args.dry_run:
                    log("dry-run：小羯桌宠.app 正在运行，正式构建需先退出（或加 --quit-running）")
                else:
                    fail("小羯桌宠.app 正在运行。先 pnpm app:quit，或加 --quit-running 自动退出")
            continue
        dists[platform] = resolve_electron(
            platform, arch, overrides, len(portable_targets), args.fetch_electron, args.dry_run)
        log(f"{target_label(platform, arch)}: Electron -> {dists[platform]}")

    if args.dry_run:
        log("dry-run：预检通过，未构建")
        return

    built: list[tuple[str, str, Path]] = []
    for platform in platforms:
        arch = archs[platform]
        log(f"开始构建 {target_label(platform, arch)}")
        if platform == "macos":
            artifact = build_macos(version, arch, release_root,
                                   skip_build=args.skip_build, quit_running=args.quit_running)
        else:
            artifact = build_portable_target(platform, version, arch, dists[platform], release_root)
        update_index(version, artifact, release_root)
        built.append((platform, arch, artifact))
        log(f"完成 {target_label(platform, arch)} -> {artifact}")

    log(f"全部完成：{version}")
    for platform, arch, artifact in built:
        size_mb = artifact.stat().st_size / 1024 / 1024
        log(f"  {target_label(platform, arch):16} {artifact.name}  ({size_mb:.0f} MB)")


if __name__ == "__main__":
    main()
