#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把新动作的「目录项 + 台词」接入真源（幂等）。

构建链路（真源 → 产物，切勿写产物）：
  config.json（动画定义，由 register_states.py 写）
  bubbles/*.txt（台词，本脚本写）  ─┐
  actions.json（动作目录，本脚本写）─┼─> pnpm pack:gen ─> packs/capricorn/pack.json
                                    └─> pnpm sprites:build ─> sprites/manifest.json

本脚本只写真源：actions.json + assets/bubbles。
动画定义由 register_states.py 写 config.json；pack.json / manifest.json 是产物，禁止直写。

用法：直接在 NEW_ACTIONS 表里增删条目，重跑即可。
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / "packs" / "capricorn"
PET = ROOT / "packs" / "capricorn" / "source"
# 台词源目录：pack:gen 从这里读，再同步到 packs/capricorn/persona（产物）
BUBBLES = ROOT / "packs" / "capricorn" / "source" / "bubbles"

# state: (fps, loop, priority, label, tag, [zh台词], [en台词])
NEW_ACTIONS = {
    "poseidon": (
        12, False, 5, "海王降临", "click",
        ["三叉戟，听我号令！", "海王波塞冬，登场～", "浪花都听我的", "这片海域归我管", "举起三叉戟，气势拉满", "潮起潮落，尽在掌握"],
        ["Trident, obey my call!", "Poseidon has entered the chat", "The waves answer to me", "I rule these waters", "Trident raised, power maxed", "I command the tides"],
    ),
    "surf": (
        14, True, 5, "踏浪冲浪", "click",
        ["冲浪时间到！", "浪来了，稳住～", "尾波漂亮吧", "海风好舒服", "看我踩浪花", "下一站，海滩！"],
        ["Surf time!", "Here comes a wave, steady~", "Nice trail behind me", "The sea breeze feels great", "Watch me ride the wave", "Next stop: the beach!"],
    ),
    "bubble": (
        12, True, 4, "吐泡泡", "click",
        ["呼——好多泡泡", "抓一个送给你", "泡泡会发光诶", "这是我的新玩具", "噗，吹大了", "别戳破呀"],
        ["Whoosh, so many bubbles", "Catch one for you", "These bubbles glow", "My new toy", "Poof, made a big one", "Don't pop it!"],
    ),
    "fish": (
        12, True, 4, "钓鱼", "click",
        ["上钩啦！", "今天的鱼特别乖", "别跑，乖乖上钩", "今晚加菜咯", "嘘，等它靠近", "收获满满～"],
        ["Got a bite!", "The fish are so well-behaved today", "Don't run, come here", "Dinner is sorted", "Shh, wait for it", "Great catch~"],
    ),
    "heart": (
        14, False, 6, "比心", "click",
        ["比个心送给你", "今天也要开心呀", "啵～", "你是最好的！", "收下这份心意", "嘿嘿，害羞了"],
        ["A heart for you", "Be happy today too", "Mwah~", "You're the best!", "Here, take this", "Hehe, I'm shy"],
    ),
    "spin": (
        16, False, 6, "转圈", "click",
        ["转转转——", "头晕啦哈哈", "看我转几圈", "停！有点晕", "再来一次！", "哇哦，世界在转"],
        ["Spinning~", "I'm dizzy haha", "Watch me spin", "Stop! A bit dizzy", "One more time!", "Whoa, the world is spinning"],
    ),
    # --- 以下 7 个为单帧微动版（AI 额度耗尽降级，16 帧循环） ---
    "portal": (
        16, True, 5, "时空穿梭", "click",
        ["穿梭时空！", "目的地：未来", "这道门通向哪？", "坐稳，出发咯", "哇，好神奇", "下一秒见～"],
        ["Time travel!", "Destination: the future", "Where does this door lead?", "Hold on, let's go", "Wow, amazing", "See you next second~"],
    ),
    "summonfish": (
        16, True, 5, "召唤鱼群", "click",
        ["鱼群，集合！", "都听我指挥", "数数有几条～", "海里我说了算", "列队！", "漂亮吧，我的鱼群"],
        ["Fish school, assemble!", "All under my command", "Count them~", "I rule the sea", "Formation!", "Beautiful, my fish school"],
    ),
    "weather": (
        16, True, 5, "天气控制", "click",
        ["要下雨咯～", "看我呼风唤雨", "晴天还是雨天？", "闪电听我的", "收，放晴！", "天气我说了算"],
        ["It's going to rain~", "I command the weather", "Sunny or rainy?", "Lightning obeys me", "Clear up!", "I decide the weather"],
    ),
    "arsenal": (
        16, True, 5, "召唤武器", "click",
        ["武器库，展开！", "要哪个随便挑", "全套装备上身", "准备战斗～", "这把顺手！", "能量满格！"],
        ["Arsenal, deploy!", "Pick any one", "Full gear equipped", "Ready for battle~", "This one suits me", "Energy maxed!"],
    ),
    "friends": (
        16, True, 5, "召唤小伙伴", "click",
        ["小伙伴们来啦！", "一起玩吧～", "介绍新朋友", "我们是海之队！", "人数到齐，出发", "有你们真好"],
        ["My friends are here!", "Let's play~", "Meet my new friends", "We're the sea team!", "All here, let's go", "Good to have you"],
    ),
    "beach": (
        16, True, 4, "沙滩城堡", "click",
        ["城堡完工！", "这是我的沙滩", "差个小旗子", "挖沙真好玩", "潮水别冲走呀", "来参观吗？"],
        ["Castle complete!", "This is my beach", "Just need a tiny flag", "Digging sand is fun", "Tide, don't wash it away", "Wanna visit?"],
    ),
    "bikini": (
        16, True, 5, "比奇堡", "click",
        ["欢迎来到比奇堡！", "我家在那边～", "今天去哪逛？", "海绵宝宝的老家", "这里真热闹", "邻居们都好友好"],
        ["Welcome to Bikini Bottom!", "My house is over there~", "Where to today?", "SpongeBob's hometown", "It's lively here", "Such nice neighbors"],
    ),
}


def main():
    # actions.json 是真源（pack:gen 不生成它），直接写
    actions_path = PACK / "actions.json"
    actions = json.loads(actions_path.read_text(encoding="utf-8"))
    existing = {a["id"] for a in actions["actions"]}

    for state, (fps, loop, priority, label, tag, zh, en) in NEW_ACTIONS.items():
        frames = PET / state
        if not frames.exists():
            print(f"[add] WARN {state}: 无帧目录，跳过")
            continue

        if state not in existing:
            actions["actions"].append({
                "id": state, "label": label, "states": [state], "tags": [tag],
            })
            existing.add(state)
            print(f"[add] actions += {state}")

        for lang, lines in (("", zh), ("_en", en)):
            # 真源：assets/bubbles，pack:gen 会同步到产物 persona/
            p = BUBBLES / f"{state}{lang}.txt"
            if not p.exists():
                p.write_text("\n".join(lines) + "\n", encoding="utf-8")
                print(f"[add] bubbles/{p.name}")

    actions_path.write_text(json.dumps(actions, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[add] 完成：{len(actions['actions'])} 个动作目录项；"
          f"动画定义请跑 register_states.py，pack.json 请跑 pnpm pack:gen")


if __name__ == "__main__":
    main()
