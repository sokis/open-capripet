#!/usr/bin/env python3
"""desktop-pet G2 static acceptance gate.

Checks a pet project's frame assets against the anti-fake-animation and
integrity rules. Exit code 0 = PASS, 1 = FAIL. Run this before delivery;
pipeline validate does NOT replace this gate.

Usage: python gate_check.py <project-dir>
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "assets"))
from pipeline import validate_dir  # noqa: E402

REQUIRED_FRAMES = {"drop": 1}  # states not listed need >= 2 frames
BUBBLE_MIN = 5
SINGLE_FRAME_STATES = set(REQUIRED_FRAMES.keys())


def check_bubbles(project):
    problems = []
    bubbles = project / "assets" / "bubbles"
    if not bubbles.is_dir():
        return [f"missing assets/bubbles/"]
    for txt in sorted(bubbles.glob("*.txt")):
        lines = [l for l in txt.read_text(encoding="utf-8").splitlines() if l.strip()]
        if len(lines) < BUBBLE_MIN:
            problems.append(f"bubbles/{txt.name}: {len(lines)} lines < {BUBBLE_MIN}")
    return problems


def check_config(project):
    problems = []
    cfg_path = project / "src" / "renderer" / "config.json"
    if not cfg_path.is_file():
        return [f"missing {cfg_path.relative_to(project)}"]
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception as e:
        return [f"config.json parse error: {e}"]
    anims = cfg.get("animations", {})
    if not anims:
        problems.append("config.json: no animations defined")
    for name, spec in anims.items():
        loop = spec.get("loop", True)
        has_next = "next" in spec
        if not loop and not has_next:
            problems.append(f"config.json: non-looping state '{name}' has no 'next' (state machine deadlock)")
    for key in ("idle", "walk", "drag", "drop", "sleep"):
        if key not in anims:
            problems.append(f"config.json: missing required animation '{key}'")
    return problems, cfg


def main():
    project = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    pet = project / "assets" / "pet"
    problems = []

    print(f"[gate_check] project: {project}")
    if not pet.is_dir():
        print(f"[gate_check] FAIL: missing {pet}")
        sys.exit(1)

    cfg_result = check_config(project)
    cfg = {}
    if isinstance(cfg_result, tuple):
        cfg_problems, cfg = cfg_result
    else:
        cfg_problems = cfg_result
    problems += cfg_problems

    anims = cfg.get("animations", {}) if cfg else {}
    declared = set(anims.keys()) if anims else None

    for state_dir in sorted(pet.iterdir()):
        if not state_dir.is_dir():
            continue
        frames = sorted(state_dir.glob("*.png"))
        n = len(frames)
        minimum = REQUIRED_FRAMES.get(state_dir.name, 2)
        if n < minimum:
            problems.append(f"{state_dir.name}: {n} frames < required {minimum}")
        if declared is not None and state_dir.name not in declared:
            problems.append(f"{state_dir.name}: dir not declared in config.json animations")
        problems += validate_dir(state_dir)

    if declared:
        for name in declared:
            if not (pet / name).is_dir():
                problems.append(f"config.json declares '{name}' but assets/pet/{name}/ missing")

    problems += check_bubbles(project)

    if problems:
        print(f"[gate_check] FAIL ({len(problems)} problems)")
        for p in problems:
            print(f"  - {p}")
        sys.exit(1)
    print("[gate_check] PASS: all states, frames, config and bubbles OK")
    sys.exit(0)


if __name__ == "__main__":
    main()
