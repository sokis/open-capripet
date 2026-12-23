#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把新动作状态注册到所有白名单（幂等）。

注意：本脚本只服务基础包 `packs/capricorn`。资料片状态由
`tools/assets/ext_state_specs.json` + `tools/assets/build_ext_sprites.py` 管理，
不要再把 DLC 状态写进基础包 config/pack。

桌宠项目的状态是「单一事实来源」型契约，新增基础包状态必须同步 5 处：
  1. packages/contracts/src/pet.ts        PET_STATES 联合类型
  2. packages/pet-assets/scripts/check_sprites.py  CAPRICORN_STATES
  3. apps/desktop/runtime/src/renderer/config.json        animations（运行时 fallback）
  4. packs/capricorn/pack.json                     animations（已由 add_actions 处理）
  5. apps/desktop/runtime/assets/pet-profile.json          facing（已由 patch_profile_facing 处理）

用法：在 NEW_STATES 里增删状态名，重跑即可。
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NEW_STATES = ["poseidon", "surf", "bubble", "fish", "heart", "spin",
              "portal", "summonfish", "weather", "arsenal", "friends", "beach", "bikini"]
# 新增状态在 runtime config 里的动画参数（与 pack 一致）
STATE_SPEC = {
    "poseidon": {"fps": 12, "loop": False, "priority": 5, "next": "idle", "facing": "front"},
    "surf":     {"fps": 14, "loop": True,  "priority": 5, "next": "idle", "facing": "front"},
    "bubble":   {"fps": 12, "loop": True,  "priority": 4, "next": "idle", "facing": "front"},
    "fish":     {"fps": 12, "loop": True,  "priority": 4, "next": "idle", "facing": "front"},
    "heart":    {"fps": 14, "loop": False, "priority": 6, "next": "idle", "facing": "front"},
    "spin":     {"fps": 16, "loop": False, "priority": 6, "next": "idle", "facing": "front"},
    "portal":     {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "summonfish": {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "weather":    {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "arsenal":    {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "friends":    {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "beach":      {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
    "bikini":     {"fps": 16, "loop": True, "priority": 5, "next": "idle", "facing": "front"},
}


def main():
    # 1. contracts PET_STATES：在 ] as const; 前插入所有缺失状态
    p = ROOT / "packages" / "contracts" / "src" / "pet.ts"
    s = p.read_text(encoding="utf-8")
    missing = [st for st in NEW_STATES if f"'{st}'" not in s]
    if missing:
        lines = "".join(f"  '{st}',\n" for st in missing)
        s = s.replace("] as const;", lines + "] as const;", 1)
        p.write_text(s, encoding="utf-8")
        print(f"[register] contracts/pet.ts += {missing}")

    # 2. check_sprites CAPRICORN_STATES：在 ) 前插入所有缺失状态
    p = ROOT / "packages" / "pet-assets" / "scripts" / "check_sprites.py"
    s = p.read_text(encoding="utf-8")
    missing = [st for st in NEW_STATES if f'"{st}"' not in s]
    if missing:
        # CAPRICORN_STATES 元组以 "\n)" 结尾
        # 找 CAPRICORN_STATES 元组结束前的最后一个状态行
        import re
        m = re.search(r'(CAPRICORN_STATES = \(.*?)(\n\))', s, re.S)
        if m:
            addition = "".join(f'    "{st}",\n' for st in missing)
            s = s[:m.start(2)] + addition + s[m.start(2):]
        p.write_text(s, encoding="utf-8")
        print(f"[register] check_sprites.py CAPRICORN_STATES += {missing}")

    # 3. runtime config.json
    p = ROOT / "apps" / "desktop" / "runtime" / "src" / "renderer" / "config.json"
    cfg = json.loads(p.read_text(encoding="utf-8"))
    for st in NEW_STATES:
        spec = dict(STATE_SPEC[st])
        if spec.get("loop") and "next" in spec:
            del spec["next"]
        if st not in cfg["animations"]:
            cfg["animations"][st] = spec
            print(f"[register] runtime config += {st}")
    p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
