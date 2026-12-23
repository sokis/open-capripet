// bot/data-backup.js — Wave 3 F5：用户数据域注册表 + 导出 / 导入 / 按域清理。
//
// 只备份「小羯自己的用户数据」：记忆、例程、技能、工作日志、运行回执、授权规则、随手记、AI 配置等。
// 凭据（agent/credentials.json）、聊天镜像（chat-history.json）、会话原文（agent/session*.json、
// agent/routines/*.session.json）与任务历史（agent/jobs.json，含 prompt / 结果原文）永不读取、永不导出。
//
// 约定：
// - 备份是纯 JSON 文本；每个数据域带 schema / version / encoding / data / sha256（sha256 取 JSON.stringify(data)）。
// - 缺失的文件在导出时直接省略（不写空壳）；导入时只覆盖备份里出现的数据域。
// - 导入先把整包校验完（格式、版本、未知数据域、schema 版本、数据形状、sha256）再动盘：任何一项不过都不写。
// - 覆盖前把目标数据域已存在的文件按相同相对路径复制到 <userData>/agent/backups/import-<UTC 时间戳>/；
//   若本来没有旧文件则 backupDir 为 null。写盘一律「同目录临时文件 + rename」，JSON 格式化、JSONL 一行一条。
// - 目标路径全部由静态注册表拼出并校验仍在 userData 内；不接收调用方给的相对路径，不做任意删除。
// - 导出（以及导入落盘前）递归剔除疑似密钥字段；只剔键名，不猜内容。
//
// 失败统一为 { ok:false, error:<E_* 错误码>, message:<中文说明>, details?:[{domain,error,message}] }。
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FORMAT = "xiaojie-agent-backup";
const FORMAT_VERSION = 1;
const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
const MAX_WARNING_PATHS = 6;
const MAX_BACKUP_COLLISIONS = 1000;

// 疑似密钥字段名：整键剔除（递归数组/对象）。只认这些精确键名，不误伤 tokenCount / monkey 之类。
const SECRET_KEY_RE = /^(apiKey|api_key|apiKeyEncrypted|secret|token|webhookToken|password|authorization|credentials?)$/i;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const len = (v) => (Array.isArray(v) ? v.length : 0);

/** now 可为函数（返回 ms / Date）、数字、Date；拿不到就回落到当前时间。 */
function ms(now) {
  try {
    const v = typeof now === "function" ? now() : now;
    if (v == null || v === "") return Date.now();
    const n = v && typeof v.getTime === "function" ? v.getTime() : Number(v);
    return Number.isFinite(n) ? n : Date.now();
  } catch { return Date.now(); }
}

// 数据域注册表（顺序即 UI / 备份里的顺序）。empty 是工厂：清理与缺失默认值都从它来，不共享可变引用。
// countOf 只做展示计数：memory 记「事实 + 约定 + 待确认提议 + 后续事项」，ai 记一份配置（0/1）。
const DOMAINS = Object.freeze([
  Object.freeze({
    id: "memory", label: "记忆与约定", relativeFile: "companion/memory.json",
    encoding: "json", version: 3, exportable: true, clearable: true, shape: "object",
    empty: (now) => ({
      version: 3, profile: { name: "" },
      facts: [], agreements: [], proposals: [], recent: [],
      threads: [],
      attention: { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 },
      meta: { lastGreetDay: null }, updatedAt: now,
    }),
    countOf: (d) => len(d.facts) + len(d.agreements) + len(d.proposals) + len(d.threads),
  }),
  Object.freeze({
    id: "routines", label: "AI 例程", relativeFile: "agent/routines.json",
    encoding: "json", version: 1, exportable: true, clearable: false, shape: "object",
    empty: () => ({ version: 1, routines: [] }),
    countOf: (d) => len(d.routines),
  }),
  Object.freeze({
    id: "skills", label: "技能模板", relativeFile: "agent/skills.json",
    encoding: "json", version: 1, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 1, skills: [] }),
    countOf: (d) => len(d.skills),
  }),
  Object.freeze({
    id: "worklog", label: "工作日志", relativeFile: "agent/worklog.jsonl",
    encoding: "jsonl", version: 1, exportable: true, clearable: true, shape: "jsonl",
    empty: () => [],
    countOf: (d) => len(d),
  }),
  Object.freeze({
    id: "runs", label: "运行回执", relativeFile: "agent/runs.json",
    encoding: "json", version: 1, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 1, runs: [] }),
    countOf: (d) => len(d.runs),
  }),
  Object.freeze({
    id: "automation", label: "自动化事件记录", relativeFile: "agent/automation.json",
    encoding: "json", version: 1, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 1, seen: [] }),
    countOf: (d) => len(d.seen),
  }),
  Object.freeze({
    id: "toolPolicy", label: "工具授权规则", relativeFile: "agent/tool-policy.json",
    encoding: "json", version: 2, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 2, rules: [] }),
    countOf: (d) => len(d.rules),
  }),
  Object.freeze({
    id: "folders", label: "用户文件夹", relativeFile: "agent/user-folders.json",
    encoding: "json", version: 1, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 1, folders: [] }),
    countOf: (d) => len(d.folders),
  }),
  Object.freeze({
    id: "notes", label: "随手记", relativeFile: "assistant/notes.json",
    encoding: "json", version: 1, exportable: true, clearable: true, shape: "object",
    empty: () => ({ version: 1, notes: [] }),
    countOf: (d) => len(d.notes),
  }),
  Object.freeze({
    id: "assistantEvents", label: "助理事件记录", relativeFile: "assistant/events.json",
    encoding: "json", version: 1, exportable: true, clearable: false, shape: "array",
    empty: () => [],
    countOf: (d) => len(d),
  }),
  Object.freeze({
    id: "assistantRules", label: "提醒规则", relativeFile: "assistant/rules.json",
    encoding: "json", version: 1, exportable: true, clearable: false, shape: "object",
    empty: () => ({ version: 1, rules: [] }),
    countOf: (d) => len(d.rules),
  }),
  Object.freeze({
    id: "ai", label: "AI 模型设置", relativeFile: "agent/ai.json",
    encoding: "json", version: 2, exportable: true, clearable: false, shape: "object",
    // 与 ai/config.js 的 DEFAULTS 对齐；只含非密钥字段（Key 在 credentials / 钥匙串，永不进这里）。
    empty: () => ({
      version: 2, provider: "ollama", model: "", baseUrl: "http://127.0.0.1:11434",
      thinkingLevel: "off", timeoutMs: 60000, runTimeoutMs: 600000, agentEndpoint: "",
      cloudConsent: {}, features: { tools: true, images: false },
    }),
    countOf: () => 1,
  }),
]);

// 明确不在备份 / 本模块清理范围内的数据：只用于说明（domainState.excluded），不参与读写。
const EXCLUDED = Object.freeze([
  Object.freeze({
    id: "credentials", label: "API Key 凭据", file: "agent/credentials.json",
    exportable: false, clearable: false,
    reason: "密钥只在本机钥匙串 / 加密凭据里，备份模块从不读取，也绝不导出。",
  }),
  Object.freeze({
    id: "jobs", label: "任务历史", file: "agent/jobs.json",
    exportable: false, clearable: false,
    reason: "含提示词与结果原文，不进备份；可在「运行与授权」里单独清空（不归本模块）。",
  }),
  Object.freeze({
    id: "chatHistory", label: "聊天镜像", file: "chat-history.json",
    exportable: false, clearable: false,
    reason: "原始聊天展示记录，不进备份。",
  }),
  Object.freeze({
    id: "chat", label: "主会话原文", file: "agent/session.json、agent/session-summary.json",
    exportable: false, clearable: false,
    reason: "对话原文与摘要，不进备份。",
  }),
  Object.freeze({
    id: "routineSessions", label: "例程会话原文", file: "agent/routines/*.session.json",
    exportable: false, clearable: false,
    reason: "后台例程的对话原文，不进备份。",
  }),
]);

const DOMAIN_BY_ID = new Map(DOMAINS.map((d) => [d.id, d]));
const EXCLUDED_BY_ID = new Map(EXCLUDED.map((e) => [e.id, e]));

function fail(error, message, details) {
  const out = { ok: false, error };
  if (message) out.message = message;
  if (Array.isArray(details) && details.length) out.details = details;
  return out;
}

function detail(domain, error, message) {
  return { domain, error, message };
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function sameHash(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a.toLowerCase(), "utf8");
  const y = Buffer.from(b.toLowerCase(), "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** userData 必须是明确的目录路径；返回绝对路径，否则 null。 */
function resolveUserData(userData) {
  if (typeof userData !== "string" || !userData.trim()) return null;
  return path.resolve(userData);
}

/** 静态相对路径 → userData 内的绝对路径；任何越界 / 绝对路径 / 反斜杠都拒绝（注册表是静态的，正常不会触发）。 */
function resolveInside(root, relativeFile) {
  const parts = String(relativeFile).split("/");
  if (!parts.length || parts.some((p) => !p || p === "." || p === ".." || p.includes("\\") || p.includes("\0"))) {
    throw new Error(`非法相对路径：${relativeFile}`);
  }
  const target = path.resolve(root, ...parts);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`路径越出 userData：${relativeFile}`);
  return target;
}

function tempPath(target, kind) {
  return `${target}.tmp-${kind}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
}

/** 递归剔除疑似密钥字段；返回新对象（不改输入）。info 收集数量与前几个路径，仅用于提示，不带值。 */
function stripSecrets(value, info, trail) {
  const acc = info || { count: 0, paths: [] };
  const at = trail || "";
  if (Array.isArray(value)) return value.map((v, i) => stripSecrets(v, acc, `${at}[${i}]`));
  if (!isObject(value)) return value;
  const entries = [];
  for (const key of Object.keys(value)) {
    const keyPath = at ? `${at}.${key}` : key;
    if (SECRET_KEY_RE.test(key)) {
      acc.count += 1;
      if (acc.paths.length < MAX_WARNING_PATHS) acc.paths.push(keyPath);
      continue;
    }
    entries.push([key, stripSecrets(value[key], acc, keyPath)]);
  }
  return Object.fromEntries(entries);
}

function stripWarning(domain, info) {
  if (!info.count) return "";
  const shown = info.paths.map((p) => `${domain.id}.${p}`).join("、");
  return `「${domain.label}」已忽略 ${info.count} 个疑似密钥字段（${shown}${info.count > info.paths.length ? " 等" : ""}）`;
}

/** 数据域 → 落盘文本：JSON 两格缩进 + 换行；JSONL 一行一条 + 换行，空数组写空文件。 */
function serializeDomainData(domain, data) {
  if (domain.encoding === "jsonl") {
    return data.length ? `${data.map((entry) => JSON.stringify(entry)).join("\n")}\n` : "";
  }
  return `${JSON.stringify(data, null, 2)}\n`;
}

function parseJsonLines(raw) {
  const out = [];
  const lines = String(raw).replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let value;
    try { value = JSON.parse(line); }
    catch { return { ok: false, line: i + 1, message: `第 ${i + 1} 行不是合法 JSON` }; }
    if (!isObject(value)) return { ok: false, line: i + 1, message: `第 ${i + 1} 行不是对象` };
    out.push(value);
  }
  return { ok: true, data: out };
}

/** domainState 用的宽容计数：坏行跳过并报告，不拖垮整个状态。 */
function countJsonLines(raw) {
  let count = 0;
  let bad = 0;
  for (const rawLine of String(raw).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      if (isObject(JSON.parse(line))) count += 1; else bad += 1;
    } catch { bad += 1; }
  }
  return { count, bad };
}

function orderedDomainIds(domains) {
  const present = new Set(Object.keys(domains));
  return DOMAINS.filter((d) => present.has(d.id)).map((d) => d.id);
}

/** 备份对象 → 文本（pretty JSON + 结尾换行）。仅接受对象，避免把 undefined / 数组误当备份写出。 */
function serializeBundle(bundle) {
  if (!isObject(bundle)) throw new TypeError("serializeBundle 需要一个备份对象");
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

/** 注册表快照（拷贝，不暴露内部字段 / 可变引用）；顺序即 UI 顺序。 */
function listDomains() {
  return DOMAINS.map((d) => ({
    id: d.id, label: d.label, version: d.version,
    exportable: d.exportable, clearable: d.clearable, encoding: d.encoding,
  }));
}

/**
 * 各数据域现状：只读，不创建目录、不改文件。
 * 文件缺失：exists=false、bytes=0、count=0；损坏：exists=true、count 尽量取可读部分，并带 error 字段。
 */
function domainState(opts) {
  const { userData } = opts || {};
  const root = resolveUserData(userData);
  if (!root) return fail("E_BAD_USERDATA", "缺少有效的 userData 目录");

  const domains = DOMAINS.map((domain) => {
    const entry = {
      id: domain.id, label: domain.label, version: domain.version,
      exportable: domain.exportable, clearable: domain.clearable,
      bytes: 0, count: 0, exists: false,
    };
    let target;
    try { target = resolveInside(root, domain.relativeFile); }
    catch { entry.error = "E_BAD_PATH"; return entry; }
    try {
      const st = fs.statSync(target);
      if (!st.isFile()) { entry.error = "E_BAD_PATH"; return entry; }
      entry.exists = true;
      entry.bytes = st.size;
    } catch (e) {
      if (e && e.code !== "ENOENT") entry.error = "E_READ";
      return entry;
    }
    let text;
    try { text = fs.readFileSync(target, "utf8"); }
    catch { entry.error = "E_READ"; return entry; }
    if (domain.encoding === "jsonl") {
      const parsed = countJsonLines(text);
      entry.count = parsed.count;
      if (parsed.bad) entry.error = "E_BAD_DATA";
      return entry;
    }
    let data;
    try { data = JSON.parse(text.replace(/^\uFEFF/, "")); }
    catch { entry.error = "E_BAD_DATA"; return entry; }
    if (domain.shape === "array" ? !Array.isArray(data) : !isObject(data)) {
      entry.error = "E_BAD_DATA";
      return entry;
    }
    entry.count = domain.countOf(data);
    return entry;
  });

  return { ok: true, domains, excluded: EXCLUDED.map((e) => ({ ...e })) };
}

/**
 * 从 userData 收集可导出的数据域。缺失文件省略；存在但损坏 / 读不了直接失败（不导出半截备份）。
 * 成功返回 {ok:true, bundle, warnings}（warnings 说明剔除了哪些疑似密钥字段，不含值）。
 */
function exportData(opts) {
  const { userData, now = Date.now, appVersion = "" } = opts || {};
  const root = resolveUserData(userData);
  if (!root) return fail("E_BAD_USERDATA", "缺少有效的 userData 目录");
  const nowValue = ms(now);
  const domains = {};
  const warnings = [];
  const problems = [];

  for (const domain of DOMAINS) {
    if (!domain.exportable) continue;
    let target;
    try { target = resolveInside(root, domain.relativeFile); }
    catch (e) { problems.push(detail(domain.id, "E_BAD_PATH", e.message)); continue; }

    let stat;
    try { stat = fs.statSync(target); }
    catch (e) {
      if (e && e.code === "ENOENT") continue; // 缺失即省略：不导出空壳，避免把「没有」误当成「已清空」
      problems.push(detail(domain.id, "E_READ", `读取「${domain.label}」失败：${e.message}`));
      continue;
    }
    if (!stat.isFile()) { problems.push(detail(domain.id, "E_READ", `「${domain.label}」路径不是普通文件`)); continue; }
    if (stat.size > MAX_EXPORT_BYTES) {
      problems.push(detail(domain.id, "E_DATA_TOO_LARGE", `「${domain.label}」超过 ${MAX_EXPORT_BYTES} 字节上限`));
      continue;
    }

    let text;
    try { text = fs.readFileSync(target, "utf8"); }
    catch (e) { problems.push(detail(domain.id, "E_READ", `读取「${domain.label}」失败：${e.message}`)); continue; }
    text = text.replace(/^\uFEFF/, "");

    let data;
    if (domain.encoding === "jsonl") {
      const parsed = parseJsonLines(text);
      if (!parsed.ok) { problems.push(detail(domain.id, "E_BAD_DATA", `「${domain.label}」${parsed.message}`)); continue; }
      data = parsed.data;
    } else {
      try { data = JSON.parse(text); }
      catch { problems.push(detail(domain.id, "E_BAD_DATA", `「${domain.label}」不是合法 JSON`)); continue; }
      if (domain.shape === "array" ? !Array.isArray(data) : !isObject(data)) {
        problems.push(detail(domain.id, "E_BAD_DATA", `「${domain.label}」的数据形状不符合预期`));
        continue;
      }
    }

    const info = { count: 0, paths: [] };
    const clean = stripSecrets(data, info);
    const warning = stripWarning(domain, info);
    if (warning) warnings.push(warning);
    domains[domain.id] = {
      schema: domain.id,
      version: domain.version,
      encoding: domain.encoding,
      data: clean,
      sha256: sha256(JSON.stringify(clean)),
    };
  }

  if (problems.length) {
    return fail(problems[0].error, problems.length === 1 ? problems[0].message : `导出失败（${problems.length} 项数据有问题）`, problems);
  }

  const bundle = {
    kind: FORMAT,
    formatVersion: FORMAT_VERSION,
    exportedAt: new Date(nowValue).toISOString(),
    appVersion: String(appVersion == null ? "" : appVersion).slice(0, 80),
    domains,
  };
  const text = serializeBundle(bundle);
  if (Buffer.byteLength(text, "utf8") > MAX_EXPORT_BYTES) {
    return fail("E_DATA_TOO_LARGE", `备份超过 ${MAX_EXPORT_BYTES} 字节（8MB）上限，请先清理部分数据`);
  }
  return { ok: true, bundle, warnings };
}

/** 导出到用户选定的文件（可覆盖；先写同目录临时文件再 rename）。 */
function exportToFile(file, opts) {
  const target = typeof file === "string" && file.trim() ? path.resolve(file) : null;
  if (!target) return fail("E_BAD_FILE", "备份文件路径为空");
  const res = exportData(opts || {});
  if (!res.ok) return res;
  const text = serializeBundle(res.bundle);
  const bytes = Buffer.byteLength(text, "utf8");
  const tmp = tempPath(target, "export");
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return fail("E_WRITE", `写入备份文件失败：${e.message}`);
  }
  return {
    ok: true,
    file: target,
    bytes,
    domains: orderedDomainIds(res.bundle.domains),
    exportedAt: res.bundle.exportedAt,
    warnings: res.warnings || [],
  };
}

/**
 * 校验备份（对象 / JSON 文本 / Buffer），不接触文件系统。
 * 成功：{ok:true, bundle, domains, warnings}；失败：{ok:false, error, message, details}。
 * 未知数据域、不在备份范围的数据域、schema 版本高于支持值、形状不符、sha256 不符都拒绝；旧版本接受并提示。
 */
function validateBundle(input) {
  let bundle = input;
  if (typeof input === "string" || Buffer.isBuffer(input)) {
    let text = Buffer.isBuffer(input) ? input.toString("utf8") : input;
    text = text.replace(/^\uFEFF/, "");
    if (Buffer.byteLength(text, "utf8") > MAX_EXPORT_BYTES) {
      return fail("E_DATA_TOO_LARGE", `备份超过 ${MAX_EXPORT_BYTES} 字节（8MB）上限`);
    }
    if (!text.trim()) return fail("E_BAD_BUNDLE", "备份内容为空");
    try { bundle = JSON.parse(text); }
    catch (e) { return fail("E_BAD_BUNDLE", `备份不是合法 JSON：${e.message}`); }
  }
  if (!isObject(bundle)) return fail("E_BAD_BUNDLE", "备份格式不正确：顶层应为对象");
  if (bundle.kind !== FORMAT) return fail("E_BAD_FORMAT", `不是小羯数据备份（kind 应为 ${FORMAT}）`);
  if (bundle.formatVersion !== FORMAT_VERSION) {
    if (!Number.isInteger(bundle.formatVersion) || bundle.formatVersion < 1) {
      return fail("E_UNSUPPORTED_VERSION", "备份格式版本缺失或不合法");
    }
    return fail("E_UNSUPPORTED_VERSION", bundle.formatVersion > FORMAT_VERSION
      ? `备份来自更新版本（formatVersion ${bundle.formatVersion} > ${FORMAT_VERSION}），请先升级应用再导入`
      : `不支持的备份格式版本：${bundle.formatVersion}`);
  }
  if (!isObject(bundle.domains)) return fail("E_BAD_BUNDLE", "备份缺少 domains 数据域集合");
  let prettySize;
  try { prettySize = Buffer.byteLength(serializeBundle(bundle), "utf8"); }
  catch { return fail("E_BAD_BUNDLE", "备份数据无法序列化"); }
  if (prettySize > MAX_EXPORT_BYTES) return fail("E_DATA_TOO_LARGE", `备份超过 ${MAX_EXPORT_BYTES} 字节（8MB）上限`);

  const warnings = [];
  if (typeof bundle.exportedAt !== "string" || !Number.isFinite(Date.parse(bundle.exportedAt))) {
    warnings.push("exportedAt 缺失或不是合法时间（仅告警，不影响导入）");
  }
  const issues = [];

  for (const id of Object.keys(bundle.domains)) {
    const domain = DOMAIN_BY_ID.get(id);
    if (!domain) {
      const excluded = EXCLUDED_BY_ID.get(id);
      if (excluded) issues.push(detail(id, "E_NOT_EXPORTABLE", `「${excluded.label}」不在备份范围内，拒绝导入`));
      else issues.push(detail(id, "E_UNKNOWN_DOMAIN", `未知数据域：${id}`));
      continue;
    }
    const entry = bundle.domains[id];
    if (!isObject(entry)) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」条目应为对象`)); continue; }
    if (entry.schema !== id) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」schema 应为 ${id}`)); continue; }
    if (entry.encoding !== domain.encoding) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」encoding 应为 ${domain.encoding}`)); continue; }
    if (!Number.isInteger(entry.version) || entry.version < 1) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」version 不合法`)); continue; }
    if (entry.version > domain.version) {
      issues.push(detail(id, "E_DOMAIN_VERSION", `「${domain.label}」数据版本 v${entry.version} 高于本应用支持的 v${domain.version}，请先升级应用`));
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(entry, "data")) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」缺少 data`)); continue; }

    const data = entry.data;
    if (domain.shape === "jsonl") {
      if (!Array.isArray(data) || data.some((item) => !isObject(item))) {
        issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」应为条目对象数组`)); continue;
      }
    } else if (domain.shape === "array") {
      if (!Array.isArray(data)) { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」应为数组`)); continue; }
    } else if (!isObject(data)) {
      issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」应为对象`)); continue;
    }

    if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
      issues.push(detail(id, "E_CHECKSUM", `「${domain.label}」缺少合法的 sha256 校验值`)); continue;
    }
    let actual;
    try { actual = sha256(JSON.stringify(data)); }
    catch { issues.push(detail(id, "E_BAD_DATA", `「${domain.label}」数据无法序列化`)); continue; }
    if (!sameHash(entry.sha256, actual)) {
      issues.push(detail(id, "E_CHECKSUM", `「${domain.label}」sha256 校验失败：数据可能被改动或损坏`)); continue;
    }
    if (entry.version < domain.version) {
      warnings.push(`「${domain.label}」为旧版数据 v${entry.version}（当前 v${domain.version}），导入后由运行时自动迁移`);
    }
  }

  if (issues.length) {
    return fail(issues[0].error, issues.length === 1 ? issues[0].message : `备份校验失败（${issues.length} 项问题）`, issues);
  }
  return { ok: true, bundle, domains: orderedDomainIds(bundle.domains), warnings };
}

/** 生成唯一的导入备份目录：agent/backups/import-<UTC 时间戳>（同一毫秒/秒重复时追加 -2、-3…）。 */
function makeBackupDir(root, nowValue) {
  const stem = `import-${new Date(nowValue).toISOString().replace(/[:.]/g, "-")}`;
  let backups;
  try { backups = resolveInside(root, "agent/backups"); }
  catch { return null; }
  try { fs.mkdirSync(backups, { recursive: true }); } catch { return null; }
  for (let i = 1; i <= MAX_BACKUP_COLLISIONS; i += 1) {
    const dir = path.join(backups, i === 1 ? stem : `${stem}-${i}`);
    try { fs.mkdirSync(dir, { mode: 0o700 }); return dir; }
    catch (e) { if (e && e.code === "EEXIST") continue; return null; }
  }
  return null;
}

/**
 * 导入备份到 userData：先整包校验，再把被覆盖的旧文件复制进 agent/backups/import-<timestamp>/，
 * 然后把所有新内容写成同目录临时文件，最后依次 rename。校验不过不写任何东西。
 * 成功：{ok:true, imported, backupDir, requiresRestart:true, warnings}；backupDir 在没有旧文件可备份时为 null。
 */
function importData(bundleOrString, opts) {
  const { userData, now = Date.now } = opts || {};
  const root = resolveUserData(userData);
  if (!root) return fail("E_BAD_USERDATA", "缺少有效的 userData 目录");

  const checked = validateBundle(bundleOrString);
  if (!checked.ok) return checked;
  const warnings = checked.warnings.slice();
  const nowValue = ms(now);

  // ① 只做检查与准备（不写盘）：目标路径、是否已有旧文件、落盘前再剔一次疑似密钥。
  const plan = [];
  const conflicts = [];
  for (const id of checked.domains) {
    const domain = DOMAIN_BY_ID.get(id);
    const entry = checked.bundle.domains[id];
    let target;
    try { target = resolveInside(root, domain.relativeFile); }
    catch (e) { conflicts.push(detail(id, "E_BAD_PATH", e.message)); continue; }

    let exists = false;
    try {
      const st = fs.statSync(target);
      if (!st.isFile()) {
        conflicts.push(detail(id, "E_TARGET_NOT_FILE", `目标「${domain.label}」路径已存在且不是普通文件`));
        continue;
      }
      exists = true;
    } catch (e) {
      if (!e || e.code !== "ENOENT") {
        conflicts.push(detail(id, "E_READ", `检查「${domain.label}」目标失败：${e && e.message}`));
        continue;
      }
    }

    const info = { count: 0, paths: [] };
    const data = stripSecrets(entry.data, info);
    const warning = stripWarning(domain, info);
    if (warning) warnings.push(warning);
    plan.push({ domain, data, target, exists });
  }
  if (conflicts.length) {
    return fail(conflicts[0].error, conflicts.length === 1 ? conflicts[0].message : `导入前检查失败（${conflicts.length} 项问题）`, conflicts);
  }

  // ② 覆盖前备份旧文件（同一相对树）；备份失败则中止，此时目标文件还未动。
  const existing = plan.filter((p) => p.exists);
  let backupDir = null;
  if (existing.length) {
    backupDir = makeBackupDir(root, nowValue);
    if (!backupDir) return fail("E_BACKUP", "创建导入备份目录失败，未写入任何导入数据");
    try {
      for (const p of existing) {
        const dst = resolveInside(backupDir, p.domain.relativeFile);
        fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
        fs.copyFileSync(p.target, dst);
        try { fs.chmodSync(dst, 0o600); } catch { /* 某些文件系统不支持 chmod */ }
      }
    } catch (e) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch { /* ignore */ }
      return fail("E_BACKUP", `备份现有数据失败，未写入任何导入数据：${e.message}`);
    }
  }

  // ③ 先把所有新内容写进同目录临时文件（任一失败都清理临时文件，目标文件保持原样）。
  const staged = [];
  try {
    for (const p of plan) {
      const text = serializeDomainData(p.domain, p.data);
      fs.mkdirSync(path.dirname(p.target), { recursive: true });
      const tmp = tempPath(p.target, "import");
      fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
      staged.push({ ...p, tmp });
    }
  } catch (e) {
    for (const s of staged) { try { fs.unlinkSync(s.tmp); } catch { /* ignore */ } }
    return {
      ...fail("E_WRITE", `写入导入数据失败，目标文件未被覆盖：${e.message}`),
      imported: [],
      backupDir: backupDir || null,
    };
  }

  // ④ 依次 rename 覆盖；中途失败时如实报告已写入的数据域与备份位置。
  const imported = [];
  try {
    for (const s of staged) {
      fs.renameSync(s.tmp, s.target);
      imported.push(s.domain.id);
    }
  } catch (e) {
    for (const s of staged) { try { fs.unlinkSync(s.tmp); } catch { /* ignore */ } }
    const done = new Set(imported);
    return {
      ...fail(
        "E_WRITE",
        `覆盖数据文件失败（已写入 ${imported.length}/${staged.length} 项）：${e.message}`,
        staged.filter((s) => !done.has(s.domain.id)).map((s) => detail(s.domain.id, "E_WRITE", `写入「${s.domain.label}」失败`)),
      ),
      imported,
      backupDir: backupDir || null,
    };
  }

  return { ok: true, imported, backupDir: backupDir || null, requiresRestart: true, warnings };
}

/** 从备份文件导入（读取后交给 importData；校验、备份、原子写盘规则完全相同）。 */
function importFromFile(file, opts) {
  if (typeof file !== "string" || !file.trim()) return fail("E_BAD_FILE", "备份文件路径为空");
  const source = path.resolve(file);
  let stat;
  try { stat = fs.statSync(source); }
  catch (e) {
    const why = e && e.code === "ENOENT" ? "文件不存在" : (e && e.message) || String(e);
    return fail("E_READ", `读取备份文件失败：${why}`);
  }
  if (!stat.isFile()) return fail("E_READ", "备份路径不是普通文件");
  if (stat.size > MAX_EXPORT_BYTES) return fail("E_DATA_TOO_LARGE", `备份文件超过 ${MAX_EXPORT_BYTES} 字节（8MB）上限`);
  let text;
  try { text = fs.readFileSync(source, "utf8"); }
  catch (e) { return fail("E_READ", `读取备份文件失败：${e.message}`); }
  return importData(text, opts || {});
}

/**
 * 按域清理：只允许注册表里 clearable 的数据域，把该域文件原子写回空值（不删除文件、不碰别的路径）。
 * 非 clearable / 不在范围内的（含 jobs、credentials）拒绝；未知 id 返回 E_UNKNOWN_DOMAIN。
 */
function clearDomainData(domainId, opts) {
  const { userData, now = Date.now } = opts || {};
  const domain = typeof domainId === "string" ? DOMAIN_BY_ID.get(domainId) : null;
  if (!domain) {
    const excluded = typeof domainId === "string" ? EXCLUDED_BY_ID.get(domainId) : null;
    if (excluded) {
      const extra = excluded.id === "jobs" ? "，请在「运行与授权」里单独清空" : "";
      return fail("E_NOT_CLEARABLE", `「${excluded.label}」不在本模块清理范围${extra}`);
    }
    return fail("E_UNKNOWN_DOMAIN", `未知数据域：${String(domainId)}`);
  }
  if (!domain.clearable) return fail("E_NOT_CLEARABLE", `「${domain.label}」不允许清理`);

  const root = resolveUserData(userData);
  if (!root) return fail("E_BAD_USERDATA", "缺少有效的 userData 目录");

  let target;
  try { target = resolveInside(root, domain.relativeFile); }
  catch (e) { return fail("E_BAD_PATH", e.message); }

  const text = serializeDomainData(domain, domain.empty(ms(now)));
  const tmp = tempPath(target, "clear");
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return fail("E_WRITE", `清理「${domain.label}」失败：${e.message}`);
  }
  return { ok: true, id: domain.id };
}

module.exports = {
  FORMAT,
  FORMAT_VERSION,
  MAX_EXPORT_BYTES,
  DOMAINS,
  EXCLUDED,
  listDomains,
  domainState,
  exportData,
  serializeBundle,
  exportToFile,
  validateBundle,
  importData,
  importFromFile,
  clearDomainData,
};
