#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成「小羯」台词包。全龄向，每个状态 >= 6 条，中英各一份。

人设：摩羯座科技小羊，认真、元气、有点小傲娇，爱把事情安排得明明白白，
偶尔冒一句冷笑话。不涉投资、医疗、引战内容。
"""
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "packs" / "capricorn" / "source" / "bubbles"

ZH = {
    "idle": [
        "今天也按计划进行，稳稳的",
        "我在待机，但耳朵一直竖着呢",
        "需要我陪你加会儿班吗",
        "深呼吸，一次只做一件事",
        "桌面上风平浪静，适合发呆",
        "星图已同步，随时可以出发",
        "别急，慢慢来也算在前进",
    ],
    "greet": [
        "小羯上线，星图加载完毕",
        "你来啦，我刚把尾巴擦亮",
        "今天也一起把待办清空吧",
        "打个招呼，仪式感不能少",
        "角上的电路已预热，开工",
        "你好呀，我在桌面等你很久了",
    ],
    "interact": [
        "戳我一下，能量加一格",
        "收到，已记进今日小本本",
        "再点一下我就转个圈",
        "嘿，别挠羊角，会短路的",
        "想听个冷笑话吗，算了先忍住",
        "有我在，桌面不会冷场",
    ],
    "walk": [
        "巡逻一圈，桌面安全",
        "尾巴摆起来，出发",
        "冲刺模式，三秒就到",
        "左边看看，右边看看",
        "走动量已达标，今天很棒",
        "别拦我，我在追一颗星星",
    ],
    "drag": [
        "诶诶诶，拎角是违规操作",
        "慢一点，我的鱼尾会晕",
        "放我下来，我可是有日程的",
        "高空视角不错，但是好高",
        "抗议，我要写进日志里",
        "抓稳了，别把我甩出去",
    ],
    "drop": [
        "呼，安全着陆",
        "尾巴先着地，专业",
        "落地成功，姿态八分",
        "晃一晃，电路没松",
        "我没事，继续待机",
        "记一笔：本次飞行平稳",
    ],
    "sleep": [
        "呼，星图进入低功耗",
        "困了，眼睛先关一下",
        "别吵，我在给梦境充电",
        "五分钟就好，真的",
        "尾巴卷起来就是小被子",
        "晚安，桌面交给你啦",
    ],
    # --- 原子动作：短促、有画面感，配行为链连播 ---
    "crouch": [
        "攒点劲儿，马上就好",
        "三、二、一……先别看",
        "先蹲低一点，稳一点",
        "蓄力中，不许催",
        "能量已就绪，等个信号",
        "蹲好了，准备起跳",
    ],
    "cheer": [
        "够到啦！",
        "今天也很棒，记一笔",
        "完成一个小目标",
        "星图又亮了一格",
        "耶——小声一点",
        "这波稳了",
    ],
    "land": [
        "稳稳落地",
        "呼，接住了",
        "缓冲完成，姿态还行",
        "回到地面，踏实",
        "还好没摔，专业",
        "落地无声，但值得记一笔",
    ],
    "look_left": [
        "嗯？左边有动静",
        "检查一下左侧",
        "是不是有人叫我",
        "左边好像多了点什么",
        "先看看再说",
        "保持观察，不慌",
    ],
    "look_right": [
        "右边也有情况",
        "转过去看一眼",
        "咦，那边亮了一下",
        "确认右侧，收到",
        "别急，我看看",
        "视野已刷新",
    ],
    "rise": [
        "伸个懒腰",
        "坐久了，起来动动",
        "吸口气，继续",
        "舒展一下星图",
        "充能完成",
        "嗯——好像长高了两像素",
    ],
    "sink": [
        "呼……",
        "歇三秒就好",
        "放空一下",
        "慢一点也没关系",
        "稍微蹲低一点",
        "今天就到这儿……才怪",
    ],
    "dash": [
        "冲刺一下",
        "赶进度啦",
        "让一让，我很快",
        "任务模式启动",
        "加速，但不慌",
        "出发，三秒到",
    ],
}

EN = {
    "idle": [
        "All according to plan. Nice and steady",
        "On standby, but my ears are still up",
        "Want some company while you work",
        "Breathe. One thing at a time",
        "Quiet desktop, perfect for daydreaming",
        "Star chart synced. Ready when you are",
    ],
    "greet": [
        "Capri online. Star chart loaded",
        "You made it. I just polished my tail",
        "Let's clear that to-do list today",
        "A proper hello is important",
        "Horn circuits warmed up. Let's go",
        "Hi, I've been waiting on your desktop",
    ],
    "interact": [
        "One boop, one energy bar",
        "Noted in today's little notebook",
        "Boop again and I'll do a spin",
        "Hey, don't scratch the horns, I'll short out",
        "Want a dad joke? I'll hold back",
        "This desktop is never boring with me",
    ],
    "walk": [
        "One patrol lap. Desktop is safe",
        "Tail up, here we go",
        "Dash mode. Three seconds flat",
        "Check left, check right",
        "Step goal reached. Good day",
        "No stopping me, I'm chasing a star",
    ],
    "drag": [
        "Hey hey, horns are not handles",
        "Slow down, my tail gets dizzy",
        "Put me back, I have a schedule",
        "Great view up here, but it's high",
        "Objection. This goes in the log",
        "Hold tight, don't fling me",
    ],
    "drop": [
        "Phew, landed safely",
        "Tail first. Very professional",
        "Touchdown, eight out of ten",
        "A little wobble, circuits intact",
        "I'm fine, back to standby",
        "Log entry: smooth flight",
    ],
    "sleep": [
        "Star chart switching to low power",
        "Sleepy. Turning my eyes off",
        "Shh, charging up dreams",
        "Five minutes, promise",
        "My tail makes a fine blanket",
        "Good night, the desktop is yours",
    ],
    "crouch": [
        "Saving up energy, one sec",
        "Three, two, one... don't peek",
        "Lower first. Steady wins",
        "Charging. No rushing please",
        "Energy ready, waiting for a sign",
        "Crouched. Ready to jump",
    ],
    "cheer": [
        "Reached it!",
        "Good day. Noting that down",
        "One small goal, done",
        "Another star lit up",
        "Yay - quietly though",
        "Nailed it",
    ],
    "land": [
        "Landed nice and steady",
        "Phew, caught myself",
        "Buffer complete, decent form",
        "Back on the ground. Solid",
        "No tumble. Professional",
        "Silent landing, still worth a note",
    ],
    "look_left": [
        "Hmm, something on the left",
        "Checking the left side",
        "Did someone call me",
        "Something new over there",
        "Let me look first",
        "Staying observant, no rush",
    ],
    "look_right": [
        "Movement on the right too",
        "Turning for a quick look",
        "Oh, a light over there",
        "Right side confirmed",
        "Hang on, checking",
        "View refreshed",
    ],
    "rise": [
        "Big stretch",
        "Sat too long, time to move",
        "Deep breath, carry on",
        "Stretching out the star chart",
        "Recharged",
        "I think I grew two pixels",
    ],
    "sink": [
        "Haaah...",
        "Three seconds of rest",
        "Just zoning out",
        "Slower is fine too",
        "Sinking down a little",
        "That's it for today... just kidding",
    ],
    "dash": [
        "Quick dash",
        "Catching up with the schedule",
        "Coming through, I'm fast",
        "Task mode on",
        "Faster, but still calm",
        "Off I go, three seconds",
    ],
}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for state, lines in ZH.items():
        (OUT / f"{state}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        en = EN[state]
        (OUT / f"{state}_en.txt").write_text("\n".join(en) + "\n", encoding="utf-8")
        print(f"[bubbles] {state}: zh={len(lines)} en={len(en)}")


if __name__ == "__main__":
    main()
