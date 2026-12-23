#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从原版 walk 帧序列实测「划水节拍」，推导运动控制器该用的常数。

为什么需要它：v14 把 `strokesPerLoop=2` / `stridePx=112` 当成划水周期写进配置，
但那是拍脑袋定的。素材是 20fps 的正面原地游动循环，尾鳍真实摆动约 5 帧一次
（4 次/秒），和代码假设的 30 帧一次差 6 倍。于是推进脉冲、前倾、起伏都在用
0.67Hz 的节奏，而画面里的尾巴用 4Hz 摆 —— 这就是「动画语言跟动作语言不匹配」。

本脚本把节拍测出来，并给出能让动画按素材固有 fps 播放的 stridePx：

    stridePx = 巡航速度 × 每划水帧数 / 素材 fps

判据全部来自像素，不依赖目测：
  1. 尾区（y >= 180）alpha 质心的自相关主峰 = 摆尾周期（帧）
  2. 尾区运动能量自相关，交叉验证周期
  3. 质心速度包络与单峰推进脉冲互相关，找相位偏移

用法：python tools/stroke_profile.py
输出 JSON；把数值填进 config.json 的 behaviors.swim 与 animations.*.swim。
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "apps" / "desktop" / "runtime"
WALK = REPO / "packs" / "capricorn" / "source" / "walk"
DASH = REPO / "packs" / "capricorn" / "source" / "dash"
FIN_TOP = 180          # 鱼尾大致从 y=175 开始，取 180 避开身体下摆
SMOOTH = np.array([1, 2, 3, 2, 1], dtype=float)


def frames(directory):
    return sorted(directory.glob("frame_*.png"))


def alpha_of(paths):
    return np.stack([
        np.asarray(Image.open(p).convert("RGBA"))[:, :, 3].astype(float) / 255.0
        for p in paths
    ])


def tail_centroid(alpha):
    """每一帧鱼尾区域的水平质心。"""
    fin = alpha[:, FIN_TOP:, :]
    xx = np.arange(alpha.shape[2])[None, :]
    s = fin.sum(axis=(1, 2))
    return (fin * xx).sum(axis=(1, 2)) / np.maximum(s, 1.0)


def autocorr(sig, lo=4, hi=21):
    z = sig - sig.mean()
    den = float(np.dot(z, z)) or 1.0
    return max(
        ((lag, float(np.dot(z[:-lag], z[lag:]) / den)) for lag in range(lo, hi)),
        key=lambda t: t[1],
    )


def smooth(sig):
    k = SMOOTH / SMOOTH.sum()
    return np.convolve(np.pad(sig, (2, 2), mode="wrap"), k, mode="valid")[:len(sig)]


def pulse_phase(thrust, period):
    """让推进脉冲的峰值落在尾鳍真正发力的那几帧。"""
    idx = np.arange(len(thrust))
    best = (0.0, -2.0)
    for off in np.linspace(0, 2 * np.pi, 120, endpoint=False):
        ref = np.maximum(0, np.sin(2 * np.pi * idx / period + off)) ** 2
        r = float(np.corrcoef(thrust, ref)[0, 1])
        if r > best[1]:
            best = (float(off), r)
    return best


def facing_profile(threshold=8.0):
    """每个状态素材的朝向：鱼尾质心相对身体质心的水平偏移。

    尾巴偏右 => 头在左 => 角色朝左游，facing 应标 "left"；
    尾巴偏左 => 朝右；|偏移| < threshold 视为居中正面。
    这一步很关键：以前把偏侧的 walk 标成 front，isFlipped() 就永远不镜像，
    往右漫游时角色仍朝左，看起来就是「倒退」。
    """
    out = {}
    for d in sorted((REPO / "packs" / "capricorn" / "source").iterdir()):
        if not d.is_dir():
            continue
        ps = frames(d)
        if not ps:
            continue
        a = alpha_of(ps)
        xx = np.arange(a.shape[2])[None, :]
        body, fin = a[:, :FIN_TOP, :], a[:, FIN_TOP:, :]
        bc = (body * xx).sum(axis=(1, 2)) / np.maximum(body.sum(axis=(1, 2)), 1.0)
        fc = (fin * xx).sum(axis=(1, 2)) / np.maximum(fin.sum(axis=(1, 2)), 1.0)
        bias = float(fc.mean() - bc.mean())
        face = "left" if bias > threshold else ("right" if bias < -threshold else "front")
        out[d.name] = {"facing": face, "tailBiasPx": round(bias, 2), "frames": len(ps)}
    return out


def main():
    cfg = json.loads((ROOT / "src" / "renderer" / "config.json").read_text(encoding="utf-8"))
    wp, dp = frames(WALK), frames(DASH)
    if len(wp) < 20 or len(dp) < 10:
        raise SystemExit("[stroke] 帧素材不足，无法测量")
    a = alpha_of(wp)
    cx = tail_centroid(a)

    period, corr = autocorr(cx)
    energy = np.abs(np.diff(a[:, FIN_TOP:, :], axis=0)).mean(axis=(1, 2))
    e_period, e_corr = autocorr(energy)
    # 两路自相关都以第一主峰为准；不一致时信质心（位移比能量稳）
    thrust = smooth(np.abs(np.gradient(smooth(cx))))
    thrust = np.clip(thrust, 0, np.percentile(thrust, 90))
    thrust /= max(1e-6, thrust.mean())
    phase, p_corr = pulse_phase(thrust, period)

    w = cfg["animations"]["walk"]
    d = cfg["animations"]["dash"]
    roam = cfg["behaviors"]["roam"]
    cruise = w["moveSpeed"] * roam["speedScale"]
    stride_w = cruise * period / w["fps"]
    stride_d = d["moveSpeed"] * period / d["fps"]

    out = {
        "_note": "由 tools/stroke_profile.py 从像素实测生成，勿手改。运动参数与朝向标注都以此为准。",
        "source": "packs/capricorn/source/walk",
        "frames": len(wp),
        "fps": w["fps"],
        "strokeFrames": period,
        "strokeHz": round(w["fps"] / period, 3),
        "periodAutocorr": round(corr, 3),
        "energyPeriod": e_period,
        "energyAutocorr": round(e_corr, 3),
        "pulsePhase": round(phase, 3),
        "pulseCorr": round(p_corr, 3),
        "cruisePxPerSec": round(cruise, 2),
        "walk": {
            "stridePx": round(stride_w, 2),
            "strokesPerLoop": round(len(wp) / period, 3),
        },
        "dash": {
            "frames": len(dp),
            "fps": d["fps"],
            "stridePx": round(stride_d, 2),
            "strokesPerLoop": round(len(dp) / period, 3),
        },
        "check": "stridePx = cruise * strokeFrames / fps；代入后动画播放速率 = 素材 fps",
    }
    out["facing"] = facing_profile()
    print(json.dumps(out, ensure_ascii=False, indent=2))
    (REPO / "packs" / "capricorn" / "source" / "pet-profile.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("[stroke] wrote packs/capricorn/source/pet-profile.json", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
