// gates/locomotion.js — 运动语言门禁（从 main.js 迁出，行为不变）。
"use strict";
const { gateCtx } = require("./context.js");

function runLocomotionGate() {
  setTimeout(async () => {
    const { win, screen, fs, path, sourceRoot, evidenceDir, wait, log, getCfg } = gateCtx();
    if (!win || win.isDestroyed()) return;
    const send = (c) => win.webContents.send("pet:cmd", c);
    const dbg = () => win.webContents.executeJavaScript(
      "window.__petDebug ? window.__petDebug() : null", true
    ).catch(() => null);
    const checks = [];
    const mark = (name, ok, detail) => {
      checks.push({ name, pass: !!ok });
      log(`[gate] LOCO ${name} ${ok ? "PASS" : "FAIL"} ${detail}`);
    };
    const cfg = getCfg();
    const sw = cfg.behaviors.swim, w = cfg.animations.walk, d = cfg.animations.dash;
    const petDir = sourceRoot;
    const nFrames = (k) => fs.readdirSync(path.join(petDir, k))
      .filter((f) => /^frame_.*\.png$/.test(f)).length;
    const nW = nFrames("walk"), nD = nFrames("dash");

    // v18：朝向标注必须服从像素实测档案，不能靠感觉标 front。
    // walk/dash 鱼尾质心比身体质心偏右 23~26px，说明头在左、素材朝左；
    // 以前标成 front，isFlipped() 直接 return false，往右漫游就是「倒着游」。
    let profile = null;
    try {
      profile = JSON.parse(fs.readFileSync(
        path.join(sourceRoot, "pet-profile.json"), "utf8"));
    } catch (e) { log(`[gate] LOCO profile read FAIL ${e.message}`); }
    const faceOf = (st) => (cfg.animations[st] || {}).facing || "front";
    // 与 renderer 的 isFlipped() 同一套规则，但用配置独立算一遍，防止两边一起写错
    const expectFlip = (x) => {
      const face = faceOf(x.state);
      if (face === "front") return false;
      if ((cfg.behaviors.facing || {}).mirrorOnMove === false) return false;
      const d = x.dir >= 0 ? 1 : -1;
      return face === "left" ? d > 0 : d < 0;
    };

    // 1. 配置里的划水节拍来自素材实测，walk/dash 都要对得上（5 帧）
    const fW = nW / w.swim.strokesPerLoop, fD = nD / d.swim.strokesPerLoop;
    mark("stroke-frames", Math.abs(fW - sw.strokeFrames) < 0.02 &&
      Math.abs(fD - sw.strokeFrames) < 0.02,
      `walk=${fW.toFixed(2)} dash=${fD.toFixed(2)} want=${sw.strokeFrames} frames=${nW}/${nD}`);

    // 1b. v18：配置里的 facing 必须等于像素实测，且确实指向那份档案
    const pw = profile && profile.facing && profile.facing.walk;
    const pd = profile && profile.facing && profile.facing.dash;
    mark("facing-from-pixels", !!pw && !!pd &&
      w.facing === pw.facing && d.facing === pd.facing &&
      pw.tailBiasPx > 8 && pd.tailBiasPx > 8 &&
      String((cfg.behaviors.facing || {}).profile || "").endsWith("pet-profile.json"),
      `cfg=${w.facing}/${d.facing} pixel=${pw ? pw.facing : "-"}/${pd ? pd.facing : "-"}` +
      ` bias=${pw ? pw.tailBiasPx : "-"}/${pd ? pd.tailBiasPx : "-"}px`);

    // 2. stridePx 的解析条件：动画播放速率恰好等于素材 fps，不被速度包络拉伸
    const cruise = w.moveSpeed * cfg.behaviors.roam.speedScale;
    const wantStride = cruise * sw.strokeFrames / w.fps;
    mark("stride-matches-fps", Math.abs(w.swim.stridePx - wantStride) / wantStride < 0.03,
      `stride=${w.swim.stridePx} want=${wantStride.toFixed(2)} cruise=${cruise.toFixed(1)}`);

    // 3. 实机真值：稳态下相位实际推进速率必须贴近素材 20fps
    const b0 = win.getBounds();
    const work = screen.getDisplayNearestPoint({ x: b0.x, y: b0.y }).workArea;
    const dir = b0.x < work.x + work.width / 2 ? 1 : -1;
    const collect = async (n) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const x = await dbg();
        if (x) out.push(x);
        await wait(60);
      }
      return out;
    };
    // 每次强制漫游前按「当前窗口到两侧工作区边缘的剩余空间」选方向：前一段路可能已把宠物
    // 带到某侧边缘附近，沿用开头算好的 dir 会让后面的 220/150/420px 路段被钳短，慢速段
    // 稳态样本不足（实测偶发 steady=7/40 而 fps/速度本身正常）。不放松任何阈值，只保证
    // 每段路真的有足够空间走完，避免把边界钳制误判成运动缺陷。
    const roomDir = () => {
      const b = win.getBounds();
      const wa = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
      const rightRoom = wa.x + wa.width - (b.x + b.width);
      const leftRoom = b.x - wa.x;
      return rightRoom >= leftRoom ? 1 : -1;
    };
    send({ type: "roam", to: dir, dist: 420 });
    const samplesA = await collect(45);
    const samples = [...samplesA];
    // 相位/速度曲线只用第一段稳态，避免把掉头刹车混进对账
    const steady = samplesA.filter((x) => x.state === "walk" && x.v > cruise * 0.55 && x.fpsEff > 0);
    const sorted = steady.map((x) => x.fpsEff).sort((a, b) => a - b);
    const fpsEff = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    mark("animation-not-stretched", steady.length >= 8 &&
      Math.abs(fpsEff - w.fps) / w.fps < 0.25,
      `median fpsEff=${fpsEff.toFixed(2)} want≈${w.fps} steady=${steady.length}/${samples.length}`);

    // 3.5) 2026-12-05：移动不再叠「沿运动方向拉长 + 压扁」的轮廓形变。
    // 用户反馈走路像纸片被拉伸，所以 uStretch 必须恒为 0（不是只在截图那一瞬）。
    const stretches = [...new Set(steady.map((x) => x.stretch))];
    mark("walk-no-procedural-stretch", steady.length >= 8 && stretches.length === 1 && stretches[0] === 0,
      `stretch=${stretches.join(",")} steady=${steady.length}`);

    // 3.6) 巡航位移速度必须平稳：MOT.ve 不再乘 0.8×~1.6× 的推进脉冲。
    // 旧实现按 5 帧周期忽快忽慢；这里直接读真实 ve/v 比值。
    const speedDev = steady.length
      ? Math.max(...steady.map((x) => Math.abs((Number(x.ve) || 0) / Math.max(1e-6, Number(x.v) || 1) - 1)))
      : 1;
    mark("walk-speed-steady", steady.length >= 8 && speedDev < 0.02,
      `max|ve/v-1|=${speedDev.toFixed(3)} steady=${steady.length}`);

    const f = steady[0], l = steady[steady.length - 1];
    // 4. 推进脉冲与帧相位同频：theta 每 strokeFrames 帧走 2π
    if (f && l && l.phase - f.phase > 1) {
      const r = (l.theta - f.theta) / (l.phase - f.phase);
      const want = Math.PI * 2 / sw.strokeFrames;
      mark("pulse-synced", Math.abs(r - want) / want < 0.05,
        `dTheta/dPhase=${r.toFixed(4)} want=${want.toFixed(4)}`);
      // 5. v14 的相位-位移锁相不能退化
      const r2 = (l.phase - f.phase) / Math.max(1, l.moved - f.moved);
      const want2 = sw.strokeFrames / w.swim.stridePx;
      mark("phase-dist-lock", Math.abs(r2 - want2) / want2 < 0.06,
        `dPhase/dMoved=${r2.toFixed(4)} want=${want2.toFixed(4)}`);
    } else {
      mark("pulse-synced", false, "稳态样本不足");
      mark("phase-dist-lock", false, "稳态样本不足");
    }
    // 6. v18：再反向走一段。只测单向的话，「全都不镜像」也能骗过断言。
    send({ type: "roam", to: -dir, dist: 420 });
    samples.push(...await collect(28));
    const moving = samples.filter((x) => x.state === "walk" || x.state === "dash");
    const badFlip = samples.filter((x) => x.flip !== expectFlip(x));
    mark("facing-follows-direction", samples.length > 10 && badFlip.length === 0,
      `mismatch=${badFlip.length}/${samples.length}`);

    // 7. 左右两段都真的走起来，且朝左素材向右游必须镜像、向左游保持原样
    const right = moving.filter((x) => x.dir > 0 && x.v > 1);
    const left = moving.filter((x) => x.dir < 0 && x.v > 1);
    mark("mirror-both-directions", right.length >= 3 && left.length >= 3 &&
      right.some((x) => x.flip === true) && left.some((x) => x.flip === false) &&
      right.every((x) => x.flip === expectFlip(x)) &&
      left.every((x) => x.flip === expectFlip(x)),
      `right=${right.length} flip=${right.filter((x) => x.flip).length}` +
      ` left=${left.length} flip=${left.filter((x) => x.flip).length}`);

    // 8. 同一方向下 walk→dash 不硬跳：一个 dir 只允许有一种镜像结果
    const flipByDir = new Map();
    for (const x of moving) {
      const d = x.dir >= 0 ? 1 : -1;
      const set = flipByDir.get(d) || new Set();
      set.add(!!x.flip);
      flipByDir.set(d, set);
    }
    const inconsistent = [...flipByDir.values()].filter((s) => s.size > 1).length;
    mark("no-mirror-jump", flipByDir.size >= 2 && inconsistent === 0,
      `dirs=${flipByDir.size} inconsistent=${inconsistent}`);

    // 9. 相位偏移真的接到了渲染端（推进脉冲对齐甩尾帧）
    mark("pulse-phase-applied", samples.some((x) => Math.abs(x.pulsePhase - sw.pulsePhase) < 0.01),
      `cfg=${sw.pulsePhase} rendered=${samples.length ? samples[0].pulsePhase : "-"}`);
    // 10. 不能在真帧动画之上再叠一套大幅形变（正面角色被歪成侧翻就是这么来的）
    const tilts = samples.map((x) => Math.abs(x.tilt ?? 0));
    const maxTilt = tilts.length ? Math.max(...tilts) : 99;
    mark("no-double-animation", tilts.length > 10 && maxTilt < 0.25,
      `max|uTilt|=${maxTilt.toFixed(3)} want<0.25`);

    // 11b. 慢速巡航（专注情境 0.6×）：动画必须跟着真实位移锁相（20fps 素材此时约 12fps），
    // 不能被一个过高的 minFps 抬快——那会让脚底相对地面往前滑。minFps 只兜住极端慢动作。
    // 读的是渲染器真实 fpsEff，不是配置值。
    win.webContents.send("config:patch", {
      config: { behaviors: { roam: { ...cfg.behaviors.roam, speedScale: cfg.behaviors.roam.speedScale * 0.6 } } },
    });
    await wait(200);
    const slowCruise = cruise * 0.6;
    send({ type: "roam", to: roomDir(), dist: 220 });
    const slowSamples = await collect(40);
    const slowSteady = slowSamples.filter((x) => x.state === "walk" && x.v > slowCruise * 0.6 && x.fpsEff > 0);
    const medianOf = (arr) => {
      const s = [...arr].sort((a, b) => a - b);
      return s.length ? s[Math.floor(s.length / 2)] : 0;
    };
    const slowFps = medianOf(slowSteady.map((x) => x.fpsEff));
    // 实测中位速度必须真的落到慢速区间：补丁没生效时样本仍在满速，fpsEff≈20 也会过下界，
    // 那这条断言就变成假 PASS（工程硬约束：别测代理指标）。
    const slowV = medianOf(slowSteady.map((x) => x.v));
    // 与运行时同一条规则（behavior.walkMinFps）：显式 minFps 是唯一时间下限（默认 16），
    // 上限是素材自身 fps；不再有隐藏的 80% 规则。
    const floorFps = Math.min(w.fps, Number((cfg.behaviors.swim || {}).minFps) || 16);
    const lockFps = slowCruise / w.swim.stridePx * (nW / w.swim.strokesPerLoop);
    // 「不慢动作」= 不低于显式下限；「不滑步」= 与位移锁相的目标帧率一致（±20%）。
    mark("slow-walk-not-slowmo",
      slowSteady.length >= 8 && slowV <= slowCruise * 1.1 && slowFps >= floorFps * 0.85,
      `median fpsEff=${slowFps.toFixed(2)} floor=${floorFps} lock≈${lockFps.toFixed(1)}` +
      ` v=${slowV.toFixed(1)}/${slowCruise.toFixed(1)} steady=${slowSteady.length}/${slowSamples.length}`);
    mark("slow-walk-gait-locked",
      slowSteady.length >= 8 && Math.abs(slowFps - lockFps) <= Math.max(1.5, lockFps * 0.2),
      `median fpsEff=${slowFps.toFixed(2)} lock≈${lockFps.toFixed(1)}` +
      ` v=${slowV.toFixed(1)}/${slowCruise.toFixed(1)}`);

    // 11b) 起步/收势的低速段：位移只有几 px/帧，纯锁相会一路掉到几 fps；minFps 是保底，
    // 让帧率不许掉到显式下限以下（capricorn 8fps / 外部宠物 4fps），避免极端慢动作。
    // 这条断言直接读渲染端真实 fpsEff 的最低值；不再要求 70% 素材 fps——那会把下限抬得
    // 比锁相速度还高，反而制造滑步。
    // 采样窗口必须压在「收势」上：旧写法从整段路的 60ms 稀疏采样里挑低速帧，而那些
    // 低速帧其实来自旧掉头「顶着 18% 巡航慢慢蹭」的台面；掉头改成刹停后这个台面没了，
    // 采样点也就跟着消失（掉到 2 个而假红）。现在先恢复满速，再主动把宠物送进减速段，
    // 用 30ms 采样读真实 fpsEff——测的还是同一条性质：低速行驶时帧率不许塌。
    {
      win.webContents.send("config:patch", {
        config: { behaviors: { roam: { ...cfg.behaviors.roam } } },
      });
      await wait(250);
      send({ type: "roam", to: roomDir(), dist: 150 });
      await wait(900);
      const tail = [];
      for (let i = 0; i < 45; i++) { const x = await dbg(); if (x) tail.push(x); await wait(30); }
      const lowSpeed = tail.filter((x) =>
        x.fpsEff > 0 && ((x.state === "walk" && x.v > 6 && x.v <= cruise * 0.5)
          || (x.state === "dash" && x.v > 6 && x.v <= 120)));
      const lowMin = lowSpeed.length ? Math.min(...lowSpeed.map((x) => x.fpsEff)) : 0;
      const lowV = lowSpeed.length ? Math.max(...lowSpeed.map((x) => x.v)) : 0;
    mark("walk-low-speed-not-slowmo",
      lowSpeed.length >= 4 && lowV > 20 && lowMin >= floorFps * 0.85,
      `min fpsEff=${lowMin.toFixed(1)} floor=${floorFps} want>=${(floorFps * 0.85).toFixed(1)}` +
      ` samples=${lowSpeed.length} maxV=${lowV.toFixed(1)}/<=${(cruise * 0.5).toFixed(1)}`);
    }

    // 12) 自主随机冲刺关闭：把 dashChance 拉到 1 也不许在漫游中自动切 dash；
    // dash 只保留显式命令/动作/门禁入口（用户反馈「走走突然加速」）。
    win.webContents.send("config:patch", {
      config: { behaviors: { roam: { ...cfg.behaviors.roam, dashChance: 1 } } },
    });
    await wait(120);
    send({ type: "roam", to: roomDir(), dist: 420 });
    let autoDash = false;
    for (let i = 0; i < 45; i++) {
      const x = await dbg();
      if (x && x.state === "dash") { autoDash = true; break; }
      await wait(60);
    }
    mark("no-random-dash", !autoDash, `dashChance=1 autoDash=${autoDash}`);

    // 11. 连拍取证
    const dirOut = evidenceDir();
    for (let i = 0; i < 6; i++) {
      try {
        const img = await win.capturePage();
        fs.writeFileSync(path.join(dirOut, `loco-${i}.png`), img.toPNG());
      } catch (e) { log(`[gate] LOCO capture ${i} FAIL ${e.message}`); }
      await wait(100);
    }
    send({ type: "unfreeze" });
    const all = checks.every((c) => c.pass);
    log(`[gate] LOCOMOTION-GATE ${all ? "PASS" : "FAIL"} ${JSON.stringify(checks)}`);
  }, 5000);
}


module.exports = { runLocomotionGate };
