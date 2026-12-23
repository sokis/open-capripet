// mood-provider.js — 情绪输入的可插拔总线。
//
// 存在的意义：让「谁在决定小羯的心情」变成一件可替换、可审计的事。
// 现在只有本地规则；以后接 AI / 摄像头 / 日历 / 可穿戴设备，只要实现同一个
// provider 契约，不需要改渲染层、也不需要在业务代码里到处加 if。
//
// 契约（provider 是普通对象，不用继承）：
//   {
//     id: 'local-rules' | 'remote-ai' | 任意唯一字符串,
//     kind: 'local' | 'remote' | 'sensor',
//     enabled: boolean,
//     status(): { id, kind, enabled, state, calls, lastAt, lastError },
//     poll(ctx, now): Promise<MoodInput|null>   // 可选，周期采样
//   }
//
// MoodInput（统一输入格式，bus 会做校验与归一化）：
//   { mode: 'delta',  dv, da, weight, source, reason }        增量，本地规则用
//   { mode: 'target', valence, arousal, confidence, source, reason }  目标值，AI/外部用
//
// 硬规则：**没有启用 AI 时，RemoteMoodProvider 一次网络请求都不会发，
// 也不会编造情绪数据**。面板上会如实显示 disabled，而不是假装「AI 已连接」。
'use strict';

const clamp = (v, a, b) => Math.max(a, Math.min(b, Number(v) || 0));

function normalize(input) {
  if (!input || typeof input !== 'object') return null;
  const source = String(input.source || 'unknown').slice(0, 40);
  const reason = String(input.reason || '').slice(0, 160);
  if (input.mode === 'delta') {
    return {
      mode: 'delta', source, reason,
      dv: clamp(input.dv, -1, 1), da: clamp(input.da, -1, 1),
      weight: clamp(input.weight ?? 0.2, 0, 1)
    };
  }
  if (!Number.isFinite(Number(input.valence)) || !Number.isFinite(Number(input.arousal))) return null;
  return {
    mode: 'target', source, reason,
    valence: clamp(input.valence, -1, 1),
    arousal: clamp(input.arousal, 0, 1),
    confidence: clamp(input.confidence ?? 0.5, 0, 1)
  };
}

class MoodBus {
  constructor({ log = () => {}, fetchImpl = null } = {}) {
    this.log = log;
    this.fetchImpl = fetchImpl;
    this._providers = [];
    this.inputs = [];          // 最近 40 条真实输入，供面板/门禁审计
    this.pollErrors = 0;
  }

  register(p) {
    if (!p || !p.id || this._providers.some((x) => x.id === p.id)) return false;
    this._providers.push(p);
    return true;
  }

  providers() {
    return this._providers.map((p) => (p.status ? p.status() : {
      id: p.id, kind: p.kind || 'unknown', enabled: !!p.enabled, state: 'idle'
    }));
  }

  // 统一记录：无论哪一来源，都留下可追溯的一条，面板能回答「它为什么这样」
  record(input) {
    const n = normalize(input);
    if (!n) return null;
    this.inputs.push({ at: Date.now(), ...n });
    while (this.inputs.length > 40) this.inputs.shift();
    return n;
  }

  async poll(ctx, now) {
    const out = [];
    for (const p of this._providers) {
      if (!p.enabled || typeof p.poll !== 'function') continue;
      try {
        const r = await p.poll(ctx, now);
        const n = this.record(r);
        if (n) out.push(n);
      } catch (e) {
        this.pollErrors++;
        this.log(`[mood] provider ${p.id} poll FAIL ${e.message}`);
      }
    }
    return out;
  }
}

// 本地规则 provider：现有 cfg.emotion.signals 的声明式包装。
// 真正的增量计算仍在 emotion.observe 里做，这里只负责让来源可审计。
function createLocalProvider() {
  let calls = 0, lastAt = 0;
  return {
    id: 'local-rules', kind: 'local', enabled: true,
    note: '交互 / 系统负载 / 深夜 / 天气 / 提醒反馈的加权增量',
    mark() { calls++; lastAt = Date.now(); },
    status() {
      return {
        id: 'local-rules', kind: 'local', enabled: true, state: 'active',
        calls, lastAt, lastError: null, note: this.note
      };
    }
  };
}

// 远程 AI provider：默认禁用。启用后是真实的 HTTP 调用，不是占位假数据。
// 请求体只带结构化上下文，不带上任何用户文件内容；响应必须给出二维情绪与置信度。
function createRemoteProvider({ settings = {}, fetchImpl = null, log = () => {} } = {}) {
  const state = {
    calls: 0, ok: 0, lastAt: 0, lastError: null, lastReason: '', state: 'disabled'
  };
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  let lastPollAt = 0;

  const cfgOf = () => settings();
  return {
    id: 'remote-ai', kind: 'remote',
    get enabled() {
      const s = cfgOf();
      return !!(s && s.moodAi === true && s.moodAiEndpoint);
    },
    note: '把场景/应用/系统/天气上下文交给外部模型，返回 valence / arousal / confidence',
    status() {
      const s = cfgOf();
      const on = !!(s && s.moodAi === true && s.moodAiEndpoint);
      return {
        id: 'remote-ai', kind: 'remote', enabled: on,
        state: !on ? 'disabled' : (doFetch ? state.state : 'no-fetch'),
        endpoint: on ? String(s.moodAiEndpoint).slice(0, 120) : '',
        pollSec: s ? Number(s.moodAiPollSec) || 30 : 30,
        calls: state.calls, ok: state.ok, lastAt: state.lastAt,
        lastError: state.lastError, lastReason: state.lastReason,
        note: this.note
      };
    },
    async poll(ctx, now) {
      const s = cfgOf();
      if (!s || s.moodAi !== true || !s.moodAiEndpoint) return null;   // 硬闸门：不启用就绝不联网
      if (!doFetch) { state.state = 'no-fetch'; return null; }
      const gapMs = Math.max(5, Number(s.moodAiPollSec) || 30) * 1000;
      if (now - lastPollAt < gapMs) return null;
      lastPollAt = now;
      state.calls++;
      state.lastAt = now;
      state.state = 'calling';
      const minConf = Number(s.moodAiMinConfidence) || 0.35;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
      try {
        const res = await doFetch(String(s.moodAiEndpoint), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({
            schema: 'mood-input/1',
            at: new Date(now).toISOString(),
            context: {
              scene: ctx.scene || null,
              frontApp: ctx.frontApp || null,
              weather: ctx.weather ? { rain: !!ctx.weather.rain, desc: ctx.weather.desc || '' } : null,
              sys: ctx.sys ? { cpu: ctx.sys.cpu, busy: !!ctx.sys.busy } : null,
              emotion: ctx.emotion || null,
              hour: new Date(now).getHours()
            }
          })
        });
        if (!res || !res.ok) throw new Error(`http ${res ? res.status : 'no-response'}`);
        const data = typeof res.json === 'function' ? await res.json() : res;
        if (!data || !Number.isFinite(Number(data.valence)) || !Number.isFinite(Number(data.arousal))) {
          throw new Error('bad-payload');
        }
        const confidence = Number(data.confidence ?? 0.6);
        if (confidence < minConf) { state.state = 'low-confidence'; return null; }
        state.ok++;
        state.state = 'ok';
        state.lastError = null;
        state.lastReason = String(data.reason || '').slice(0, 160);
        return {
          mode: 'target', source: 'remote-ai', reason: state.lastReason,
          valence: Number(data.valence), arousal: Number(data.arousal), confidence
        };
      } catch (e) {
        state.state = 'error';
        state.lastError = String(e.message || e).slice(0, 160);
        log(`[mood] remote-ai FAIL ${state.lastError}`);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
}

module.exports = { MoodBus, normalize, createLocalProvider, createRemoteProvider };
