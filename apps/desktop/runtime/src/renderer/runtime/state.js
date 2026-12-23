// runtime/state.js — 共享可变状态（store）。只放字段、初值和属于 store 的小帮手。
// 其他模块 import { state } 读写字段，不把函数挂到这个对象上。

export const state = {};


state.PACK_BASE = "petpack://active/";

state.assetMode = "pack";

state.packInfo = null;

state.canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("petCanvas"));

state.weatherFX = window.createWeatherFX(document.getElementById("weatherCanvas"));

state.RENDERER_BOOT_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

state.HOTSWAP = { count: 0, lastAt: 0, skinId: null };

state.kernel = new PetKernel.Kernel({ log: (m) => console.warn(m) });

state.motionModel = window.PetMotion;

state.awarenessModel = window.PetAwareness;

state.moodModel = window.PetMood;

state.behaviorModel = window.PetBehavior;

state.petLayer = document.getElementById("petLayer");

state.bubbleEl = document.getElementById("bubble");

state.bubbleTextEl = document.getElementById("bubbleText");

state.bubbleActionsEl = document.getElementById("bubbleActions");

state.bubbleMeasureEl = document.getElementById("bubbleMeasure");

state.hudEl = document.getElementById("hud");

state.busyDot = document.getElementById("busy-dot");

state.stageEl = document.getElementById("stage");

state.W = 256;

state.H = 256;

state.DPR = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));

state.config = null;

state.frames = {};

state.masks = {};

// state -> Uint8ClampedArray(RGBA)，穿透命中查表，零 GPU 读回
state.spriteState = { id: "sprite-core", frames: state.frames, masks: state.masks };

// v15 真实多视角：key -> 独立帧序列。不是把正面图压扁/旋转，
// 每套素材都是单独绘制、单独生成的动画帧（见 config.viewSets）。
state.viewFrames = {};

state.viewMasks = {};

state.lines = {};

state.state = "idle";

state.stateStart = 0;

state.switchAt = 0;

state.lastTickAt = 0;

state.walkRemain = 0;

state.walkTotal = 1;

state.sleepSince = 0;

state.lastBubbleAt = 0;

state.sleepEnteredAt = 0;

state.quiet = false;

state.walkDir = 1;

state.bubblePauseExplained = false;

state.lastToastText = "";

state.lastToastAt = 0;

// 对话节拍：open / listening / thinking；null 表示不在对话里。
state.chatBeat = null;

state.chatBeatTimer = 0;

state.chatBeatLook = false;

// Agent 语义状态（working/waiting/review/failed）：只对定义这些动画的包生效。
// state 为当前语义态，until 是 failed 等短态的最短保持截止时间，timer 用于延迟回落。
state.AGENT = { state: null, until: 0, timer: 0 };

// 话术导演：当前气泡的优先级与到期时间；pending 只存一条提醒，对话结束后再补。
state.sayUntil = 0;

state.sayPriority = 0;

state.sayPending = null;

// 目录播放：当前动作 id、各 id 最近一次成功播放的时间（cooldownMs 用）、
// 多状态动作的轮转计数、以及解冻定时器的世代号（防旧动作解掉新动作的冻结）。
state.playingActionId = null;
state.actionEndToken = 0;   // 循环动作收尾令牌：新动作/打断让旧定时器失效

state.actionLastAt = Object.create(null);

state.actionCycle = 0;

state.actionFreezeToken = 0;

state.stageAnimTimer = 0;

state.lastEnterAt = 0;

state.lastLeaveAt = 0;

state.recentToasts = [];

state.GATE = new URLSearchParams(location.search).has("gate");

state.sys = { monitor: true, hud: false };

state.roamOn = true;

state.threeDOn = true;

state.microOn = true;

state.awareOn = true;

state.techOn = true;

state.assistantBrief = null;

// 助理服务推来的场景 / 情绪 / 天气快照
state.busySince = 0;

state.lastBusyAt = 0;

state.dragVel = 0;

state.dragTilt = 0;

state.poke = 0;

state.squash = 0;

state.pokeV = 0;

state.squashV = 0;

// 点击/落地形变的弹簧速度（欠阻尼，带一点回弹）
state.movedThisTick = false;

state.lastPoseKey = "";

state.currentFrame = null;

state.ghostCvs = null;

state.ghostCtx = null;

// 渲染与窗口位置必须同频。120fps 录屏实测：内容每帧都在变，但窗口位置两帧才变一次
// （窗口只能落整数像素），53.5% 的帧位置没动——姿态在动、位置不动，人眼看成
// 「两个位置来回串」。统一锁 60fps，让姿态和位置落在同一帧里，屏幕每帧显示的都是
// 一份「完整、自洽」的画面。
state.lastFrameAt = 0;

state.FRAME_GAP = 1000 / 60 - 2;

state.reducedMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

// 全局鼠标感知：主进程 20Hz 推送屏幕坐标，宠物即使没被指着也「看得见」你。
// 所有值都是平滑目标量，绝不逐帧累加（累加曾把 3D 平面转没）。
state.AWARE = {
  has: false, px: 0, py: 0, prevAt: 0, lastMoveAt: 0,
  tgx: 0, tgy: 0, gazeX: 0, gazeY: 0,
  tprox: 0, prox: 0, prevProx: 0,
  lastSurpriseAt: 0, lastCuriousAt: 0, lastNudgeAt: 0, lastWheelAt: 0,
  // v20：游动中被鼠标冲近时不硬打断（那会「抽一下」），先把这次惊喜记账，
  // 等漫游到站定状态再兑现，观感变成「游完这段转头看你」。
  pendingRushAt: 0,
  events: [], charged: false
};

// ---------- 物理引擎：弹簧跟随 / 抛掷 / 重力 / 弹跳 / 阻尼 ----------
state.P = {
  ready: false,
  x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0,
  sx: 0, sy: 0, w: 128, h: 128,
  mouseVx: 0, mouseVy: 0,
  dragging: false, bouncing: false, groundY: 0,
  work: null
};

// ---------- Three.js 实时渲染 ----------
state.GL = { ok: false, renderer: null, scene: null, camera: null, mesh: null, shadow: null, U: null };

state.texCache = new WeakMap();

state.ctx2d = null;

// WebGL 不可用时的 2D 降级画布

state.VERT = `
    uniform sampler2D uTexA;
    uniform float uTime, uBreath, uSquash, uPoke, uTilt, uBob, uWalk, uFlip, uDepth;
    uniform float uPhase, uStretch;
    uniform float uLean, uNod, uShake, uHop, uPuff, uWag, uSpin;
    uniform vec2  uParallax, uGaze;
    uniform float uSecond, uEnter;
    varying vec2  vUv;
    void main() {
      vUv = uv;
      vec3 p = position;
      vec2 q = uv;
      if (uFlip > 0.5) q.x = 1.0 - q.x;
      // 按 alpha 把角色「顶」起来。隆起必须远小于网格间距（2.1/32≈0.066），
      // 否则相邻顶点高差过大，三角形竖起互相折叠，画面会被撕成尖刺。
      float a = texture2D(uTexA, clamp(q, 0.001, 0.999)).a;
      p.z += a * 0.035 * uDepth;
      float breath = 1.0 + uBreath * 0.014;
      p.xy *= breath * (1.0 - uPoke * 0.04);
      p.x *= 1.0 + uSquash * 0.09;
      p.y *= 1.0 - uSquash * 0.11;
      // 2026-12：待机/走路的程序化身体位移（uWalk 下半身摆动、uBob 起伏、uSecond 尾摆）
      // 全部停用——它们只有 0.1~2px，叠在帧动画上会被看成亚像素抖动。身体运动交给
      // 帧素材本身；uTilt 只保留拖拽倾斜，uBreath 保持 0，uEnter 也缩到极小。
      p.x *= 1.0 + uStretch * (1.0 - uv.y * 0.35);   // 推进瞬间沿运动方向拉长
      p.y *= 1.0 - uStretch * 0.55;
      // v17：素材本身是 60 帧真动画，这里再叠一层整体斜切会变成「两套动画打架」，
      // 正面角色被歪成侧翻。形变只留给下半身，头/羊角保持端正。
      float head  = smoothstep(0.30, 0.92, uv.y);
      float lower = 1.0 - head;
      p.x += uTilt * (uv.y - 0.5) * 0.12 * lower;
      // --- 程序化微动作：头部微表情保留，整体运动交给帧素材 ---
      p.x += uLean * head * 0.17;                                  // 歪头
      p.y += uNod  * head * 0.11;                                  // 点头
      p.x += uWag  * lower * 0.13;                                 // 摆尾
      p.x += uShake * sin(uv.y * 26.0 + uTime * 46.0) * 0.014;     // 抖毛
      p.y += uHop * 0.17;                                          // 原地蹦
      p.xy *= 1.0 + uPuff * 0.055;                                 // 鼓气 / 叹气
      p.z += (uv.x - 0.5) * uSpin * 0.30;                          // 转身时的厚度变化
      p.z += (uv.x - 0.5) * uParallax.x * 0.045 + (uv.y - 0.5) * uParallax.y * 0.03;
      // 视线跟随：只有头部轻微偏移，身体保持稳定，不会出现整只羊歪掉
      p.x += uGaze.x * head * 0.032;
      p.y += uGaze.y * head * 0.018;
      // 状态切换的 100ms 收势：只做极小的缩放（边缘约 0.5px），不再有 1.5px 的
      // 纵向位移；否则每次 idle↔look 切换都像整只宠物跳一下。
      p.xy *= 1.0 - uEnter * 0.015;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    }
  `;

state.FRAG = `
    uniform sampler2D uTexA, uTexB, uTexPrev;
    uniform float uTime;
    uniform float uMix, uFlip, uLightAmt, uRim, uHover, uSquint, uGlow;
    uniform float uEnter, uTech, uNight, uProx, uXFade;
    // v16 情绪：暖度由愉悦度连续映射，能量由唤醒度连续映射，都不是标签硬切。
    // uMoodOn=0 时整段跳过，保证冻结期画面与 v15 逐像素一致。
    uniform float uMoodWarm, uMoodEnergy, uMoodOn;
    uniform vec2  uTexel;
    uniform vec3  uLightDir;
    varying vec2  vUv;

    // 采样一律在「图像空间」进行；左右翻转在 main 开头统一处理，
    // 否则光流梯度与 warp 不在同一坐标系，向左走时补偿方向会反。
    vec4 S(sampler2D t, vec2 uv) {
      return texture2D(t, clamp(uv, vec2(0.001), vec2(0.999)));
    }
    float A(sampler2D t, vec2 uv) { return S(t, uv).a; }
    float L(sampler2D t, vec2 uv) {
      return dot(S(t, uv).rgb, vec3(0.299, 0.587, 0.114));
    }

    void main() {
      vec2 rawUv = vUv;
      vec2 uv = uFlip > 0.5 ? vec2(1.0 - rawUv.x, rawUv.y) : rawUv;
      // 眯眼 / 眨眼：只在脸部带状区域做温和的垂直压缩。
      // 不做精确眼睛定位，避免形变打偏毁脸；幅度小、时间短，容错高。
      float band = smoothstep(0.36, 0.46, uv.y) * (1.0 - smoothstep(0.64, 0.74, uv.y));
      uv.y = mix(uv.y, 0.55 + (uv.y - 0.55) * (1.0 - 0.18 * uSquint), band);
      // --- 运动补偿补间：用光流约束方程的单步解估计局部位移 ---
      // 帧 A 向前 warp、帧 B 向后 warp，在中间位置对齐后再混合，
      // 因此不会出现两帧淡入淡出的半透明重影。
      float a0 = A(uTexA, uv), a1 = A(uTexB, uv);
      vec2 g = vec2(
        A(uTexA, uv + vec2(uTexel.x, 0.0)) - A(uTexA, uv - vec2(uTexel.x, 0.0)),
        A(uTexA, uv + vec2(0.0, uTexel.y)) - A(uTexA, uv - vec2(0.0, uTexel.y))
      );
      vec2 flow = -clamp((a1 - a0) / (dot(g, g) + 0.02), -3.0, 3.0) * g * uTexel * 2.0;
      flow = clamp(flow, vec2(-0.018), vec2(0.018));
      vec4 cA = S(uTexA, uv + flow * uMix);
      vec4 cB = S(uTexB, uv - flow * (1.0 - uMix));
      vec4 base = mix(cA, cB, uMix);
      if (base.a < 0.004) discard;
      // 收势期透明度轻微回升，配合顶点缩放形成「落定」感
      // v24：去掉 uEnter 的 alpha 衰减——切换瞬间把 alpha 压到 78% 会在桌面/白底上
      // 看起来像角色「闪白/半透明鬼影」，正是交互切换诡异感的来源。
      // 收势只保留顶点缩放回弹，角色始终是完整不透明的单一图像。
      // base.a *= 1.0 - uEnter * 0.22;

      // --- 法线：alpha 轮廓梯度 + 亮度细节梯度 → 实时浮雕 ---
      vec2 d = uTexel * 2.0;
      vec2 gradA = vec2(
        A(uTexA, uv + vec2(d.x, 0.0)) - A(uTexA, uv - vec2(d.x, 0.0)),
        A(uTexA, uv + vec2(0.0, d.y)) - A(uTexA, uv - vec2(0.0, d.y))
      );
      vec2 gradL = vec2(
        L(uTexA, uv + vec2(d.x, 0.0)) - L(uTexA, uv - vec2(d.x, 0.0)),
        L(uTexA, uv + vec2(0.0, d.y)) - L(uTexA, uv - vec2(0.0, d.y))
      );
      vec3 n = normalize(vec3(-(gradA * 1.35 + gradL * 0.5), 0.42));
      if (uFlip > 0.5) n.x = -n.x;
      vec3 Ld = normalize(uLightDir);
      float diff = max(dot(n, Ld), 0.0);
      float spec = pow(max(dot(reflect(-Ld, n), vec3(0.0, 0.0, 1.0)), 0.0), 20.0);
      float rim  = pow(1.0 - max(n.z, 0.0), 2.0);

      vec3 lit = base.rgb * (0.80 + 0.38 * diff * uLightAmt)
               + vec3(1.0, 0.97, 0.92) * spec * 0.24 * uLightAmt
               + vec3(0.34, 0.72, 1.0) * rim * (0.16 + uRim * 0.30 + uHover * 0.12)
               + vec3(1.0, 0.94, 0.80) * uGlow * 0.14;
      // 昼夜色温：白天偏暖、深夜偏冷，用连续函数过渡，没有跳变
      lit *= mix(vec3(1.025, 1.000, 0.965), vec3(0.925, 0.975, 1.085), uNight);
      // --- 情绪色彩：愉悦偏暖、低落偏冷；低能量轻压饱和与亮度，高能量提亮并加强边缘光 ---
      // uMoodWarm / uMoodEnergy 都来自渲染端临界阻尼插值后的连续值，
      // 所以心情变化时是几秒钟的渐变，不是「啪」一下换滤镜。
      if (uMoodOn > 0.5) {
        lit *= mix(vec3(0.915, 0.965, 1.075), vec3(1.075, 1.010, 0.945), uMoodWarm);
        float mlum = dot(lit, vec3(0.299, 0.587, 0.114));
        lit = mix(vec3(mlum), lit, 0.80 + 0.20 * uMoodEnergy);
        lit *= 0.905 + 0.135 * uMoodEnergy;
        lit += vec3(0.30, 0.70, 1.0) * rim * max(0.0, uMoodEnergy - 0.55) * 0.16;
      }
      // 科技流光：能量脉冲只沿轮廓边缘跑，再加一道极淡的全息扫描线，
      // 主体颜色完全不被覆盖，保持「高级」而不是「发光贴纸」。
      float edge = clamp(length(gradA) * 1.15, 0.0, 1.0);
      float wave = sin((uv.x * 6.0 + uv.y * 9.0) * 3.14159 - uTime * 1.35);
      float vein = pow(max(wave, 0.0), 14.0) * edge;
      float scanPos = fract(uTime * 0.085);
      float scan = (1.0 - smoothstep(0.0, 0.032, abs(uv.y - scanPos))) * base.a;
      lit += vec3(0.16, 0.55, 1.0) * (vein * 0.30 + scan * 0.07) * uTech * (0.65 + 0.55 * uProx);
      // 光标靠近时轮廓微微亮起：它在「注意到你」
      lit += vec3(0.30, 0.72, 1.0) * rim * uProx * 0.10;
      // v24 状态切换：不做双帧混合。旧实现把「上一状态最后一帧」和「新状态当前帧」
      // 按 alpha 并集叠在一起（uXFade 190ms），两张不同姿态的图必然出现灰白鬼影 /
      // 半透明重影——用户看到的「交互动画不对劲、睡眠也诡异」就是这里。
      // 现在切换瞬间只画新帧，跳切由 uEnter 的 100ms 缩放回弹柔化（见顶点/alpha 段），
      // 既不闪切也不留重影。同一状态内的相邻帧仍走上面的光流 warp 补间。
      // 预乘 alpha：Chromium 合成透明画布时按 ONE, ONE_MINUS_SRC_ALPHA 取用。
      // 直通 alpha 在部分 macOS 合成路径上无法用清屏的 0 盖住上一帧，会留下残影。
      lit = max(lit, vec3(0.0));
      gl_FragColor = vec4(lit * base.a, base.a);
    }
  `;

state.SHADOW_VERT = `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `;

state.SHADOW_FRAG = `
    uniform float uOpacity;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float d = length(p);
      float a = smoothstep(1.0, 0.0, d);
      float alpha = a * a * uOpacity;
      gl_FragColor = vec4(vec3(0.05, 0.10, 0.20) * alpha, alpha);
    }
  `;

// ---------- 雪碧图（可选资产源，?atlas=1） ----------
// 默认仍逐帧读散帧。atlas 只是同一批帧的另一种打包方式，
// 由 packages/pet-assets/scripts/check_sprites.py 保证「裁回来逐像素一致」。
// 切换只换「帧从哪来」，不碰动画/物理/朝向任何逻辑，方便以后统一走雪碧图。
state.ASSET_SOURCE = "frames";

state.parallax = { x: 0, y: 0, tx: 0, ty: 0 };

state.lastHoverAt = 0;

// ---------- 运动控制器 ----------
// 关键分层：状态机只说「在做什么」，MOT.v 说「真的移动多快」。
// 位移一律由 MOT.v 积分得到，动画只读速度去调制播放速率，绝不自己走一套节奏。
// 之前的写法是「状态一进 walk 就按固定 20fps 播 60 帧、同时按 110px/s 平移」，
// 两者各跑各的，所以起步、转弯、收尾全是滑步与硬切。
// turnTo 是「刹停后要转到的朝向」，turnUntil 是这次刹停的截止时间（兜底上限）。
// ux/uy 是上一帧真实航向：掉头刹车段沿它滑完惯性，不能朝新方向倒退。
state.MOT = { v: 0, ve: 0, turnUntil: 0, turnTo: 0, ux: 1, uy: 0, peak: 0 };

// phase = 帧索引；theta = 划水周期弧度。两者都从「真实位移」推出来，
// 帧动画、尾鳍、起伏、前倾、推进脉冲全读这一条总线，不可能再各跑各的。
state.GAIT = { phase: 0, at: 0, theta: 0, moved: 0, durTime: 0 };

// v0：进冲刺时的入口速度。包络要从它接上（而不是从 0 起步），否则每段冲刺
// 开头都会先把人钉在原地一小会儿。
state.DASH = { on: false, t: 0, dur: 0, edge: 0, dist: 0, v0: 0 };

state.SWIM = { xfadeAt: 0, prevTex: null, lastTex: null };

// v20 体感探针：frameCoherent=true 表示 render 开头读到的相位/位置/姿态
// 与 render 前一刻的真值完全一致——证明画面不再慢半拍（--gate-feel 读它）。
state.FEEL = { beforeRender: null, frameCoherent: true, checks: 0, mismatches: 0,
               grabRequest: false, grabbed: null, grabStats: null };

state.TAU = Math.PI * 2;

// ---------- v16 情绪总线 ----------
// 真值（valence / arousal）来自助理服务，这里只做「表现层的连续插值」。
// 关键决定：所有表现参数都从 MOOD.cur 这个连续量派生，绝不用情绪标签硬切。
// 标签只负责文案和动作池——否则「平静→愉快」会像换滤镜一样啪一下。
state.MOOD = {
  target: { v: 0.06, a: 0.34 }, cur: { v: 0.06, a: 0.34 }, vel: { v: 0, a: 0 },
  key: "calm", label: "平静", tone: "calm", confidence: 0.2,
  source: "baseline", manual: null, aiEnabled: false,
  actionWant: null, lastActionAt: 0, lastKey: "",
  updatedAt: 0, updates: 0, lastReportAt: 0, applied: null
};

// v16 情绪表现层运行时开关：null=跟随 config（美术复核期 config 为 false），
// 面板的持久化值来自助理 brief.settings.moodRender，门禁可用 pet:cmd 临时覆盖。
// 这样「情绪工具」是真能改动作/色彩的功能，但默认绝不擅自改变用户认可的画面。
state.MOOD_RENDER = null;

// 持久化值：助理设置 brief.settings.moodRender
state.MOOD_GATE = null;

// 冻结期返回严格中性值：所有倍率恒为 1，色彩开关关掉，
// 保证此刻的画面/运动与 v15 逐像素一致，不引入任何未经美术复核的变化。
state.MOOD_NEUTRAL = {
  valence: 0.06, arousal: 0.34, energy: 0.34, warm: 0.5,
  speed: 1, accel: 1, pulse: 1, rest: 1, dashChance: 1, lean: 1,
  breathFreq: 1, breathAmp: 1, bob: 1, fin: 1, glow: 0, rim: 1,
  interval: 1, blink: 1, poke: 1
};

// ---------- v15 真实多视角选择 ----------
// 以前只有一张正面图：不管往哪游都把它匀速平移，观感就是「飘」。
// 现在按真实移动方向选一套真正独立绘制的视角帧，切换时走 190ms 交叉淡化。
state.VIEW = {
  key: "side_r", want: "side_r", wantAt: 0, lastAt: 0,
  dx: 1, dy: 0,             // 一阶低通后的单位方向，防阈值边界抖动
  forced: null,             // 门禁用：锁死某个视角取证
  switches: 0, slope: 0
};

// ---------- 自主漫游：目标点驱动，x/y 双向，走到就驻足 ----------
// goal：这一段路「去做什么」（kind + reason + target）。target 仍由 goal 算出，
// 位置推进只看 target；kind 决定到站后做什么，见 runtime/goal.js。
// forceGoal 只给门禁/调试用：强制下一段路选某一种意图。
state.ROAM = {
  nextAt: 0, pauseUntil: 0, target: null, legTime: 0, legs: 0, dashAt: 0,
  goal: null, recentGoals: [], forceGoal: null,
};

// 调试/门禁用：冻结自动驾驶，便于稳定截取某个状态朝向
state.NAV = { frozen: false, forced: false };

// ---------- 灵动层：原子动作链 + 程序化微动作 + 情绪 + 粒子 ----------
// POSE 每帧全部归零再重算，绝不做累加（累加正是之前把角色转没的元凶）。
state.POSE = { lean: 0, nod: 0, shake: 0, hop: 0, puff: 0, wag: 0, squint: 0, spin: 0, glow: 0 };

// POSE 是「目标值」，POSE_S 才是渲染读的实际值。
// 中间加一层欠阻尼弹簧：动作链切换、微动作起落都会圆润地接上，
// 不会在前一帧还在歪头、下一帧就归零的硬边。
state.POSE_S = { ...state.POSE };

state.POSE_V = { ...state.POSE };

// moving: 允许在行走/冲刺中叠加（只做「视线与耳尾」级别的小幅动作）。
// 蹦跳、转身、抖毛这类整体形变会在移动中把运动意图搅乱，只留给站定状态。
state.MICROS = [
  { name: "tilt",   dur: 900,  w: 1.2, moving: true },             // 歪头
  { name: "nod",    dur: 760,  w: 1.0, moving: true },             // 点头
  { name: "shake",  dur: 520,  w: 0.9 },                           // 抖毛
  { name: "hop",    dur: 680,  w: 1.1, fx: "star", air: true },    // 原地蹦
  { name: "puff",   dur: 1100, w: 0.8 },                           // 鼓气
  { name: "wag",    dur: 1000, w: 1.0, moving: true },             // 摆尾
  { name: "blink",  dur: 260,  w: 1.4, moving: true },             // 眯眼
  { name: "spin",   dur: 1000, w: 0.7, fx: "star" },               // 转身看一圈
  { name: "flinch", dur: 420,  w: 0.8, fx: "excl" },               // 吓一跳
  { name: "sigh",   dur: 1300, w: 0.7, fx: "dot" }                 // 叹气
];

// 原地动作池刻意不含 dash：冲刺必须发生在真实路由里，否则就是「原地冲刺」
state.ATOMIC = ["crouch", "cheer", "land", "look_left", "look_right", "rise", "sink"];

state.AIR = { rise: true, cheer: true, hop: true };

// 离地动作，land 只能接在它们后面
state.OPPOSITE = {
  look_left: "look_right", look_right: "look_left",
  rise: "sink", sink: "rise", crouch: "cheer", cheer: "crouch"
};

state.BEH = {
  nextMicroAt: 0, nextActionAt: 0,
  recent: [], micro: null, chain: [], lastHoverFxAt: 0, history: [], microLog: [],
  // 动作之间的空拍：{ at, run }。有它时 stepRoam 不接新行为，到点执行 run。
  seam: null,
};
state.DRIVE = { active: false, mode: null, target: null, lastDriveReportAt: 0 };

// 动作预算：一 tick 最多一个动作 + 全局每小时上限（决策在 runtime/arbiter.js）。
// last 记「这一 tick 已经演过一个动作」；maxPerHour 非空时是门禁临时覆盖值。
// deferred：这一 tick 挤不下的那条（按来源优先级只留一个），下一 tick 开头补演。
state.ARBITER = {
  tick: 0, last: null, hourLog: [], maxPerHour: null, refusals: 0,
  deferred: null, draining: false, queuedTotal: 0,
};

// 「记住你」的体感层：最近被摸过/聊过就更愿意凑近（决策在 runtime/memory.js）。
state.MEMORY = { warmth: 0, lastAt: 0, bumps: 0 };

// 世界感：前台应用 + 边缘探头的记账（决策在 runtime/world.js，效果在 behavior.js）。
/** @type {{ frontApp: string|null, frontAppAt: number, edgeSeen: string|null, lastEdgeAt: number, lastFrontAt: number, lastKind: string|null, lastAt: number, notices: number, lastSkip?: string|null }} */
state.WORLD = {
  frontApp: null, frontAppAt: 0,
  edgeSeen: null, lastEdgeAt: 0, lastFrontAt: 0,
  lastKind: null, lastAt: 0, notices: 0,
};

// ---------- 气泡 ----------
// 台词胶囊按当前动作换色调：欢呼偏暖、张望偏蓝、冲刺偏橙、被拎起来偏警示
state.TONE = {
  greet: "joy", interact: "joy", cheer: "joy", rise: "joy",
  crouch: "focus", land: "focus",
  dash: "energy", walk: "energy",
  look_left: "curious", look_right: "curious",
  sink: "calm", idle: "calm", sleep: "sleep",
  drag: "warn", drop: "warn"
};

state.bubbleTone = "calm";

state.bubbleTimer = null;

state.typeTimer = null;

// 气泡会话唯一真源。expiresAt 是 performance 时钟；IPC 发送前换算为 epoch ms。
state.BUBBLE = {
  id: null, key: null, generation: 0, mode: "inline", band: 0,
  contentHeight: 0, requestedHeight: 0, lastBandAt: 0,
  expiresAt: null, remainingMs: 0, leaveTimer: 0,
  hovered: false, focused: false, interacting: false,
  following: true, scrollable: false, chatMessageId: null,
  actions: [],
};

state.bubbleSeq = 0;

state.bubbleInteractionsBound = false;

state.usedLines = [];
// S2 驱力：过刺激 / 耐心 / 无聊。`repeat` 只存窗口内计数，步进时清理。
state.DRIVES = {
  patience: 1,
  boredom: 0,
  hits: [],
  annoyedUntil: 0,
  refused: 0,
  lastInteractAt: 0,
  lastChatterAt: 0,
  lastApproachAt: 0,
  approachActive: false,
  approachLegEndedAt: 0,
  postChatUntil: 0,
  lastCost: 0,
  repeat: Object.create(null),
  rushSuppressed: 0,
  interactions: 0,
};

// 心流：MIND 只存「自主生活的节奏闸门」，真正的驱力仍以 DRIVES 为真源，
// 避免同一状态两份副本；intentLog 是统一结果账本（门禁/面板只读）。
state.MIND = { nextSelfAt: 0, seq: 0, lastActionAt: 0 };
state.INTENT_LOG = [];
state.INTENT_COUNT = 0;   // 累计提交次数（不随环形日志截断），门禁据此验 exactly-once
state.LAST_INTENT = null;
state.LAST_TERMINAL = null;   // 最近一条终态/微反应结果（completed/interrupted/cancelled/local）
state.LAST_TERMINAL = null;   // 最近一条终态/微反应结果（completed/interrupted/cancelled/local）

// ---------- 拖拽 / 抛掷 / 点击 ----------
state.pressing = false;

state.moved = false;

state.lastPos = null;

state.DRAG_THRESHOLD = 4;

state.clickCycle = 0;

// v20 抛掷速度：存最近 ~90ms 的 (t, dx, dy)，松手时用时间加权平均。
// 原来只取最后一帧 dx——甩到一半停住再松手就抛不出去，最后一帧抖一下就乱飞。
state.velSamples = [];

// v20 体感探针：门禁读取，证明「按下立即压缩 / 抛掷取平滑速度」真实发生。
state.pressSquash = 0;

state.lastToss = null;

state.longPressTimer = null;

// v21：双击抑制。dblclick 由两次 mouseup 组成，每次都会挂一个 250ms 单击回调；
// 若不拦，回调会在 dblclick 把状态切到 sleep 之后又执行 `if sleep→greet`，
// 于是「双击睡眠」只活 250ms 就被切回，还会污染单击轮换序列。
state.lastDblClickAt = 0;
state.ringClosedAt = 0;
state.ringOnDoubleClick = true;
state.ringBodyDown = false;
state.ringBound = false;
state.RING = {
  open: false, mode: "full", slots: [], offset: { x: 0, y: 0 },
  center: { x: 0, y: 0 }, hovered: null, hoverSince: 0, group: null, hinted: false,
  lastToggleAt: 0, awaySince: 0, idleSince: 0, layout: null, visibleSlots: null,
  // 指针与反馈：cursor 是最近一次窗口内鼠标位置；capture 缓存穿透真值；
  // flash 是点击后的短暂确认（文字 + 色调），不依赖悬停。
  cursor: null, cursorScreen: null, capture: null, pressed: null, flash: null, hintUntil: 0,
  // hintFrom：开场编排（星核→轨道→内外环错峰展开）走完再淡入提示。
  // demoUntil：首次引导的「真开一次」演示窗口；期间不按光标远离/空闲自动收环。
  // compactSaid：贴边台词本会话只念一次，不能每次开环都念叨。
  hintFrom: 0, demoUntil: 0, compactSaid: false,
  // corePoint：星核在窗口里的坐标（full 在头顶上方，compact 不点火）；preBloom 是「星核已亮、
  // bloom 未回」的预开场窗口，期间 stepRing 不建槽位。
  // swapUntil：分组下钻切换窗口；期间新建槽位用快速淡入换位，不重播开场展开。
  corePoint: null, preBloom: false, swapUntil: 0,
  // phase：closed → arming（星核已亮、等 bloom）→ open（可交互）→ closing（收环中）→ closed。
  phase: "closed",
};


// v31：穿透必须是「可开可关」的真开关。
// clickThroughOn 是当前运行态真值；clickThroughWired 只管 mousemove 监听器装没装（只装一次）。
// 原来一个 clickThroughReady 既当开关又当锁，导致开启后永远关不掉。
// 剧情（story.js）：当前正在演的剧情快照；null = 没有在演。
state.STORY = null;

state.clickThroughOn = false;

state.clickThroughWired = false;

state.hasAppliedClickThrough = false;

state.lastHit = null;

// 最后一次 mousemove 的客户区坐标：全局光标不可用（关掉感知 / 没有录屏权限）时，
// 穿透判定退回它，保证「点得到宠物」不依赖感知开关。
state.lastClientPoint = null;

state.lastCheckAt = 0;
// 主进程下发的全部显示器工作区（拖拽跨屏按目标位置选）；启动与屏幕变化时刷新。
state.displayAreas = [];

// ---------- 设置 / 穿透 / 托盘指令 ----------
state.lastSettings = null;

state.pendingConfigPatch = null;

export function uiEvent(kind) {
  try {
    if (window.petAPI && window.petAPI.telemetryEvent) {
      window.petAPI.telemetryEvent("ui.interaction", { kind });
    }
  } catch (e) { /* 遥测失败不影响交互 */ }
}
export async function bootConfig() {
  try {
    const res = await fetch(state.PACK_BASE + "config.json");
    if (!res.ok) throw new Error("pack config HTTP " + res.status);
    state.assetMode = "pack";
    return await res.json();
  } catch (e) {
    // 打包版本若回退 file:// 旧路径，必须让 --gate-* 看见（G1 FAIL），不能静默。
    window.petAPI.rendererError({ reason: "pack-config", message: String(e) });
    const res = await fetch(new URL("./config.json", location.href));
    if (!res.ok) throw e;
    state.assetMode = "legacy";
    return await res.json();
  }
}
export const legacyBase = () => new URL("../../", location.href).href;
export const assetUrl = (packRel, legacyRel) =>
  state.assetMode === "pack" ? state.PACK_BASE + packRel : legacyBase() + legacyRel;
// getSettings() 的 Promise 可能早于 config.json 的 fetch 完成，必须容忍 config=null
export const wantCfg = (key) => (state.config && state.config.behaviors && state.config.behaviors[key]) || {};
