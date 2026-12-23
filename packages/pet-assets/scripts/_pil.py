#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Pillow 加载辅助：系统解释器缺 Pillow 时改用工程 .pet-venv 重跑当前脚本。"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def require_pil(script_file: str, script_name: str) -> None:
    """确认当前解释器有 Pillow；缺失时用 .pet-venv 重跑脚本，二者都没有则清晰退出。"""
    try:
        import PIL  # noqa: F401
        return
    except ImportError:
        pass

    hint = (
        f"[{script_name}] 系统与 .pet-venv 都没有 Pillow，"
        "请 pip install pillow 或重建 .pet-venv"
    )
    if os.environ.get("PACK_PIL_RETRY") == "1":
        raise SystemExit(hint)

    root = Path(script_file).resolve().parents[3]
    venv_python = root / ".pet-venv" / "bin" / "python"
    if venv_python.is_file():
        probe = subprocess.run(
            [str(venv_python), "-c", "import PIL"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if probe.returncode == 0:
            env = {**os.environ, "PACK_PIL_RETRY": "1"}
            raise SystemExit(subprocess.run(
                [str(venv_python), str(Path(script_file).resolve()), *sys.argv[1:]],
                env=env,
                check=False,
            ).returncode)
    raise SystemExit(hint)
