// weather-fx.js — 宠物窗口内的雨/雪/雷暴/风粒子层。
// 只负责绘制：天气从主进程 weather:state 推来；开关已迁到内置插件。
// 状态坐标全部归一化（0–1），实际像素只在绘制时换算，窗口尺寸变化无需重建粒子。
'use strict';

(function () {
  const BASE_COUNT = { light: 12, medium: 24, heavy: 36 };
  const VALID_KINDS = new Set(["rain", "snow", "storm", "wind"]);
  const KIND_SPEED = {
    rain: { vy: [0.55, 0.95] },
    snow: { vy: [0.05, 0.11] },
    // 雷暴：雨更大更斜；闪电单独由 drawStorm 画。
    storm: { vy: [0.85, 1.25], vx: [0.18, 0.32] },
    // 风：横向掠过，带一点上下摆动。
    wind: { vx: [0.35, 0.65], vy: [0.0, 0.02] }
  };

  function createWeatherFX(canvas) {
    const ctx = canvas ? canvas.getContext("2d") : null;
    let enabled = true;
    let kind = null;
    let intensity = null;
    let particles = [];
    let frames = 0;
    let painted = false;
    let cssW = 0;
    let cssH = 0;
    let buildW = 0;
    // 雷暴闪电：下一次/本次闪光时间、闪电折线、累计次数（门禁按次数取证）。
    let flashAt = 0;
    let flashUntil = 0;
    let flashCount = 0;
    let bolt = [];

    function countFor(width, level) {
      const scale = Math.max(0.75, Math.min(2, (width || 128) / 128));
      return Math.min(48, Math.round((BASE_COUNT[level] || BASE_COUNT.light) * scale));
    }

    function spawn(anywhere) {
      if (kind === "wind") {
        const [a, b] = KIND_SPEED.wind.vx;
        return {
          x: anywhere ? Math.random() : -0.1 - Math.random() * 0.1,
          y: Math.random(),
          vx: a + Math.random() * (b - a),
          len: 0.08 + Math.random() * 0.12,
          phase: Math.random() * Math.PI * 2,
          sway: 0.006 + Math.random() * 0.012
        };
      }
      if (kind === "rain" || kind === "storm") {
        const [a, b] = KIND_SPEED[kind].vy;
        const storm = kind === "storm";
        return {
          x: Math.random(),
          y: anywhere ? Math.random() : -Math.random() * 0.1,
          vy: a + Math.random() * (b - a),
          vx: storm ? KIND_SPEED.storm.vx[0] + Math.random() * (KIND_SPEED.storm.vx[1] - KIND_SPEED.storm.vx[0]) : 0,
          len: storm ? 0.04 + Math.random() * 0.04 : 0.025 + Math.random() * 0.03
        };
      }
      const [a, b] = KIND_SPEED.snow.vy;
      return {
        x: Math.random(),
        y: anywhere ? Math.random() : -Math.random() * 0.1,
        vy: a + Math.random() * (b - a),
        r: 1.1 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
        sway: 0.01 + Math.random() * 0.02
      };
    }

    function rebuild() {
      particles = [];
      frames = 0;
      buildW = cssW;
      if (!kind || !enabled || cssW <= 0) return;
      const n = countFor(cssW, intensity);
      for (let i = 0; i < n; i++) particles.push(spawn(true));
    }

    function clearCanvas() {
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      painted = false;
    }

    function resize() {
      if (!canvas) return false;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }

    // 雷暴：每 3.5–8.5s 闪一次，闪 150ms；只画一帧内的亮屏 + 折线，
    // 不常驻，避免把宠物糊成一片白。
    function drawStorm(now) {
      if (now >= flashAt) {
        flashAt = now + 3500 + Math.random() * 5000;
        flashUntil = now + 150;
        flashCount += 1;
        let x = 0.25 + Math.random() * 0.5;
        let y = 0;
        bolt = [{ x, y }];
        for (let i = 0; i < 6; i++) {
          x = Math.max(0.05, Math.min(0.95, x + (Math.random() - 0.5) * 0.14));
          y += 0.08 + Math.random() * 0.05;
          bolt.push({ x, y });
        }
      }
      if (now < flashUntil) {
        ctx.fillStyle = "rgba(225, 240, 255, 0.16)";
        ctx.fillRect(0, 0, cssW, cssH);
        if (bolt.length) {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(bolt[0].x * cssW, bolt[0].y * cssH);
          for (let i = 1; i < bolt.length; i++) ctx.lineTo(bolt[i].x * cssW, bolt[i].y * cssH);
          ctx.stroke();
        }
      }
    }

    return {
      setWeather(state) {
        const nextKind = state && VALID_KINDS.has(state.kind) ? state.kind : null;
        const nextIntensity = nextKind && BASE_COUNT[state && state.intensity]
          ? state.intensity
          : (nextKind ? "light" : null);
        if (nextKind === kind && nextIntensity === intensity) return;
        // 换天气时重置闪电节奏：进门禁/真实切换都从第一闪开始计时。
        if (nextKind !== kind) { flashAt = 0; flashUntil = 0; flashCount = 0; bolt = []; }
        kind = nextKind;
        intensity = nextIntensity;
        rebuild();
        if (!kind) clearCanvas();
      },

      setEnabled(value) {
        enabled = !!value;
        if (!enabled) {
          particles = [];
          clearCanvas();
        } else if (kind) {
          rebuild();
        }
      },

      render(now, dtMs, width, height) {
        cssW = width || cssW;
        cssH = height || cssH;
        if (!canvas || !ctx) return;
        if (!enabled || !kind || document.hidden) {
          if (painted) clearCanvas();
          return;
        }
        if (!resize()) return;
        // 首次渲染/窗口尺寸变化后才拿到真实宽度，此时再按宽度定粒子数
        if (particles.length === 0 || Math.abs(cssW - buildW) > 16) rebuild();
        const dt = Math.min(60, Math.max(0, dtMs || 16)) / 1000;
        ctx.clearRect(0, 0, cssW, cssH);
        if (kind === "rain" || kind === "storm") {
          const storm = kind === "storm";
          ctx.strokeStyle = storm ? "rgba(160, 215, 255, 0.7)" : "rgba(150, 205, 255, 0.55)";
          ctx.lineWidth = storm ? 1.6 : 1.2;
          ctx.beginPath();
          for (const p of particles) {
            p.y += p.vy * dt;
            if (p.vx) p.x += p.vx * dt;
            if (p.y > 1.08 || p.x > 1.08) {
              p.y = -0.05;
              p.x = Math.random();
            }
            const px = p.x * cssW;
            const py = p.y * cssH;
            ctx.moveTo(px, py);
            ctx.lineTo(px + (p.vx ? p.vx * cssW * 0.18 : 1.5), py + p.len * cssH);
          }
          ctx.stroke();
          if (storm) drawStorm(now);
        } else if (kind === "wind") {
          ctx.strokeStyle = "rgba(220, 240, 255, 0.5)";
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          for (const p of particles) {
            p.x += p.vx * dt;
            p.phase += dt * 2.2;
            if (p.x > 1.1) {
              p.x = -0.1 - Math.random() * 0.1;
              p.y = Math.random();
            }
            const px = p.x * cssW;
            const py = p.y * cssH + Math.sin(p.phase) * p.sway * cssH;
            ctx.moveTo(px, py);
            ctx.lineTo(px + p.len * cssW, py - 1.5);
          }
          ctx.stroke();
        } else {
          ctx.fillStyle = "rgba(245, 250, 255, 0.75)";
          for (const p of particles) {
            p.y += p.vy * dt;
            p.phase += dt * 1.6;
            if (p.y > 1.08) {
              p.y = -0.05;
              p.x = Math.random();
            }
            const px = p.x * cssW + Math.sin(p.phase) * p.sway * cssW;
            ctx.beginPath();
            ctx.arc(px, p.y * cssH, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        painted = true;
        frames += 1;
      },

      stats() {
        return { kind, intensity, count: particles.length, frames, enabled, flashCount };
      },

      // 门禁取证：真实画布上 alpha>0 的像素数（不是配置值）
      pixels() {
        if (!canvas || !ctx || canvas.width === 0) return 0;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n += 1;
        return n;
      }
    };
  }

  window.createWeatherFX = createWeatherFX;
})();
