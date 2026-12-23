// schema.ts — 遥测事件目录、强度档位与硬边界（唯一真源）。
// 宿主的准入控制、内置 telemetry 插件、门禁断言都从这里取值，避免两边漂移。
// 构建后经 apps/desktop/runtime/dist/vendor/pet-telemetry.cjs 供 CJS 运行时消费。

export const SCHEMA_VERSION = 1;
export const LEVELS = ["off", "minimal", "normal", "debug"] as const;
export type Level = (typeof LEVELS)[number];

export interface TelemetryRate {
  globalPerSec: number;
  perDomainPerSec: number;
  metricEveryMs: number;
  fileEveryMs: number;
}

// 每档的硬边界：进入内核事件总线之前的令牌桶与采样节奏。
export const RATES: Record<Level, TelemetryRate> = {
  off:     { globalPerSec: 0,  perDomainPerSec: 0,  metricEveryMs: 0,     fileEveryMs: 0 },
  minimal: { globalPerSec: 2,  perDomainPerSec: 1,  metricEveryMs: 30000, fileEveryMs: 30000 },
  normal:  { globalPerSec: 20, perDomainPerSec: 10, metricEveryMs: 2000,  fileEveryMs: 10000 },
  debug:   { globalPerSec: 100, perDomainPerSec: 50, metricEveryMs: 2000, fileEveryMs: 1000 },
};

export interface TelemetryLimits {
  maxBytes: number;
  maxRecordBytes: number;
  streamBufferBytes: number;
  metricRing: number;
  eventRing: number;
  snapshotEvents: number;
}

export const LIMITS: TelemetryLimits = {
  maxBytes: 2 * 1024 * 1024,   // 单个 JSONL 文件上限
  maxRecordBytes: 1024,        // 单条记录上限，超出截断
  streamBufferBytes: 64 * 1024, // 写流排队上限，超出丢弃
  metricRing: 900,             // 指标环形保留（2s 样本约 30 分钟）
  eventRing: 500,              // 事件环形保留
  snapshotEvents: 100,         // 快照返回的最近事件数
};

// 门禁断言阈值：所有消费者共用这一份。
export const BUDGETS = {
  fpsMin: 55,
  desyncMax: 1,
  loopP99Ms: 50,
} as const;

export const DOMAINS = ["lifecycle", "perf", "pack", "plugin", "assistant", "ui", "tray", "gate", "error", "agent", "chat"] as const;
export type TelemetryDomain = (typeof DOMAINS)[number];

export type EventFieldSpec =
  | { type: "string"; max: number }
  | { type: "number" }
  | { type: "boolean" }
  | { type: "stringArray"; max: number };

const STR = (max = 80): EventFieldSpec => ({ type: "string", max });
const NUM = (): EventFieldSpec => ({ type: "number" });
const BOOL = (): EventFieldSpec => ({ type: "boolean" });
const ARR = (max = 40): EventFieldSpec => ({ type: "stringArray", max });

// 事件目录：字段固定；未列出的字段一律丢弃。不含任何用户原文。
export const EVENT_FIELDS: Record<string, Record<string, EventFieldSpec>> = {
  "app.lifecycle": { phase: STR(10) },
  "renderer.boot": { bootId: STR(40), cfg: NUM(), packId: STR(40), skinId: STR(40), mode: STR(10) },
  "pack.switch": { from: STR(40), to: STR(40), ok: BOOL() },
  "skin.swap": { from: STR(40), to: STR(40), ok: BOOL() },
  "env.change": { envs: ARR(40) },
  "plugin.install": { id: STR(40), builtin: BOOL(), ok: BOOL() },
  "plugin.uninstall": { id: STR(40), builtin: BOOL(), ok: BOOL() },
  "plugin.enable": { id: STR(40), builtin: BOOL(), ok: BOOL() },
  "plugin.disable": { id: STR(40), builtin: BOOL(), ok: BOOL() },
  "plugin.dev": { action: STR(10), id: STR(40), ok: BOOL() },
  "plugin.error": { id: STR(40), code: STR(40), msgLen: NUM() },
  "gate.result": { flag: STR(40), pass: BOOL(), ms: NUM() },
  "assistant.scene": { from: STR(20), to: STR(20), reason: STR(30) },
  "assistant.notify": { kind: STR(10), len: NUM() },
  "ui.interaction": { kind: STR(12) },
  "tray.click": { id: STR(40), checked: BOOL() },
  "telemetry.ghost": { score: NUM(), blobs: NUM(), double: BOOL() },
  "error.renderer": { reason: STR(40), code: STR(40), msgLen: NUM() },
  "error.main": { where: STR(40), code: STR(40), msgLen: NUM() },
  // Agent 写入 / 行为调用：只记工具名与结果，不记参数与文本。
  "agent.tool": { tool: STR(40), ok: BOOL(), ms: NUM(), confirm: STR(10) },
  "pet.drive": { mode: STR(10) },
  // 聊天只记轮次耗时与工具数；用户与模型文本绝不落遥测。
  "chat.turn": { ms: NUM(), tools: NUM(), ok: BOOL() },
};

export interface TelemetryFocus {
  domain: TelemetryDomain;
  until: number;
}

export interface TelemetryConfig {
  version: number;
  level: Level;
  domains: Partial<Record<TelemetryDomain, Level>>;
  focus: TelemetryFocus | null;
  limits: TelemetryLimits;
}

export function defaultConfig(): TelemetryConfig {
  return {
    version: SCHEMA_VERSION,
    level: "normal",
    domains: {},
    focus: null,
    limits: { ...LIMITS },
  };
}

export function isLevel(v: unknown): v is Level {
  return typeof v === "string" && (LEVELS as readonly string[]).includes(v);
}

function isDomain(v: unknown): v is TelemetryDomain {
  return typeof v === "string" && (DOMAINS as readonly string[]).includes(v);
}

// 把磁盘上的任意配置收敛成合法配置；非法值回落默认，不抛异常。
export function normalizeConfig(raw: unknown): TelemetryConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Record<string, unknown>;
  if (isLevel(input.level)) base.level = input.level;
  if (input.domains && typeof input.domains === "object") {
    const domains = input.domains as Record<string, unknown>;
    for (const d of DOMAINS) {
      const value = domains[d];
      if (isLevel(value)) base.domains[d] = value;
    }
  }
  if (input.focus && typeof input.focus === "object") {
    const focus = input.focus as Record<string, unknown>;
    if (isDomain(focus.domain)) {
      const until = Date.parse(String(focus.until || ""));
      if (Number.isFinite(until) && until > Date.now()) {
        base.focus = { domain: focus.domain, until };
      }
    }
  }
  if (input.limits && typeof input.limits === "object") {
    const limits = input.limits as Record<string, unknown>;
    const mb = Number(limits.maxBytes);
    if (Number.isFinite(mb)) base.limits.maxBytes = Math.max(1024, Math.min(16 * 1024 * 1024, mb));
    const rb = Number(limits.maxRecordBytes);
    if (Number.isFinite(rb)) base.limits.maxRecordBytes = Math.max(128, Math.min(8192, rb));
  }
  return base;
}

export function effectiveLevel(domain: TelemetryDomain, config: TelemetryConfig, now = Date.now()): Level {
  if (config.focus && config.focus.domain === domain && config.focus.until > now) return "debug";
  const own = config.domains[domain];
  if (isLevel(own)) return own;
  return config.level;
}

export function rateFor(level: Level): TelemetryRate {
  return RATES[level] || RATES.normal;
}

// 路径与文本脱敏：绝不把 home / userData 的真实路径写进遥测。
export function sanitizeText(value: unknown, max = 80, homes: readonly string[] = []): string {
  let text = String(value == null ? "" : value);
  for (const h of homes) {
    if (h && typeof h === "string") text = text.split(h).join("<userData>");
  }
  text = text.replace(/\/Users\/[^/\s]+/g, "~");
  text = text.replace(/\s+/g, " ").trim();
  return text.slice(0, max);
}

const ENUMS: Record<string, readonly string[]> = {
  phase: ["boot", "ready", "quit"],
  action: ["load", "reload", "remove"],
  kind: ["card", "toast", "bubble", "click", "drag", "throw", "wheel", "dblclick"],
  reason: ["pack-config", "atlas-manifest", "atlas-frame", "states-missing", "uncaught", "focus", "manual"],
};

export type SanitizedEventValue = string | number | boolean | string[];
export type SanitizedEvent = Record<string, SanitizedEventValue>;

export function sanitizeEvent(type: string, payload: unknown, homes: readonly string[] = []): SanitizedEvent | null {
  const fields = EVENT_FIELDS[type];
  if (!fields) return null;
  const src = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const out: SanitizedEvent = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = src[key];
    if (spec.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      out[key] = value;
    } else if (spec.type === "boolean") {
      if (typeof value !== "boolean") return null;
      out[key] = value;
    } else if (spec.type === "stringArray") {
      if (!Array.isArray(value)) return null;
      out[key] = value.slice(0, spec.max).map((v) => sanitizeText(v, 40, homes));
    } else {
      if (typeof value !== "string") return null;
      const allowed = ENUMS[key];
      if (allowed && !allowed.includes(value)) return null;
      out[key] = sanitizeText(value, spec.max, homes);
    }
  }
  return out;
}

export interface SanitizedMetric {
  at: number;
  fps: number | null;
  pos: number | null;
  seq: string;
  micro: string;
  aware: string;
  desyncMax: number | null;
  ghostMax: number | null;
  blobsMax: number | null;
  doubleMax: number | null;
  poseStill: number | null;
}

export function sanitizeMetric(payload: unknown, homes: readonly string[] = []): SanitizedMetric {
  const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    at: num(p.at) ?? Date.now(),
    fps: num(p.fps),
    pos: num(p.pos),
    seq: sanitizeText(p.seq, 120, homes),
    micro: sanitizeText(p.micro, 40, homes),
    aware: sanitizeText(p.aware, 40, homes),
    desyncMax: num(p.desyncMax),
    ghostMax: num(p.ghostMax),
    blobsMax: num(p.blobsMax),
    doubleMax: num(p.doubleMax),
    poseStill: num(p.poseStill),
  };
}
