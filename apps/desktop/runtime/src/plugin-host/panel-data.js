// plugin-host/panel-data.js — W2 插件面板（list/form）的宿主侧纯函数：表单值校验、
// list 结果清洗、命令结果归一化、错误文案与上限。
//
// 约定：插件返回的一切文本都按「纯文本」处理——只去控制字符、压空白、trim、按上限截断，
// 不解析/不拼接 HTML 或 Markdown（渲染端用 textContent 展示，这里是第一道边界）。
// 不读写文件、不调用插件、不持有运行时状态，方便单测与复用。
"use strict";

/** 契约 §2 的硬上限（字符数均指 JS 字符串长度；payload 以 UTF-8 JSON 字节计）。 */
const PANEL_LIMITS = Object.freeze({
  summary: 200,        // list.summary
  empty: 120,          // list.empty
  items: 20,           // list.items 最多条数
  title: 120,          // item.title
  meta: 240,           // item.meta
  badge: 24,           // item.badge
  id: 64,              // item.id
  actions: 3,          // 每项最多 action 数
  actionLabel: 16,     // action.label
  actionId: 32,        // action.id
  confirm: 60,         // action.confirm
  payloadBytes: 2048,  // list action payload / panelAction payload 的 JSON 上限
  message: 200,        // form/action 成功 message
  error: 200,          // 插件返回的失败文案
  fields: 8,           // form 字段数上限（manifest 已校验，这里只用于文档/兜底）
  label: 24,
  help: 80,
  placeholder: 60,
  textMaxLength: 200,  // text.maxLength 最大允许值
  textDefaultMaxLength: 80,
  selectMinOptions: 2,
  selectMaxOptions: 12,
  commandBytes: 8192,  // 既有命令通道：入参
  resultBytes: 16384,  // 既有命令通道：结果
});

/** 错误码 → 统一用户可读文案（code 仍原样回给调用方）。 */
const PANEL_ERROR_TEXT = Object.freeze({
  E_PLUGIN_NOT_FOUND: "插件不存在或已卸载",
  E_PLUGIN_DISABLED: "插件未启用，请先在插件中心启用",
  E_PANEL_UNKNOWN: "面板不存在或类型不符",
  E_COMMAND_UNKNOWN: "命令未声明或未注册",
  E_COMMAND_FAILED: "插件命令执行失败",
  E_PAYLOAD_LIMIT: "参数不合法或超过大小限制",
  E_RESULT_LIMIT: "插件返回的结果过大",
  E_PANEL_INPUT: "表单内容不合法",
  E_PANEL_FAILED: "插件返回失败",
  E_PANEL_DATA: "插件返回的数据格式不正确",
});

function panelErrorText(code) {
  return PANEL_ERROR_TEXT[code] || "操作失败，请稍后重试";
}

/** 统一的失败回包：{ok:false, error, code, field?}；extra.error 可覆盖默认文案。 */
function panelFailure(code, extra) {
  const out = { ok: false, error: panelErrorText(code), code };
  if (extra && typeof extra === "object") {
    if (typeof extra.error === "string" && extra.error) out.error = extra.error;
    if (typeof extra.field === "string" && extra.field) out.field = extra.field;
  }
  return out;
}

/**
 * 去控制字符 + 压空白 + trim：
 * - C0/C1 控制字符、BOM、零宽空格、双向控制符直接删掉；
 * - 制表/换行等空白统一压成一个空格（不解析标签，`<b>` 原样保留为文本）。
 */
// eslint-disable-next-line no-control-regex
const PANEL_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

function cleanText(value) {
  if (typeof value !== "string") return "";
  return value.replace(PANEL_CONTROL_RE, "").replace(/\s+/g, " ").trim();
}

/** 清洗后按「字符数」截断（按码点切，避免把 emoji 代理对劈成半个；结果仍满足 .length ≤ max）。 */
function clipText(value, max) {
  const text = cleanText(value);
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return "";
  if (text.length <= max) return text;
  // 按码点累加，超限就停在完整码点之前；不先按「码点数 = max」截再 slice（那样会劈开 emoji 代理对）。
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** 普通对象：非 null、非数组、原型是 Object.prototype 或 null（不接受 Date/Map/类实例）。 */
function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** JSON 序列化后的 UTF-8 字节数；不可序列化（循环引用/BigInt 等）返回 null。 */
function jsonBytes(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string") return null;
    return Buffer.byteLength(text, "utf8");
  } catch {
    return null;
  }
}

/** 从清单 contributions.commands 取已声明命令 id（去重、保持顺序；非法项忽略）。 */
function declaredCommandIds(contributions) {
  const list = contributions && Array.isArray(contributions.commands) ? contributions.commands : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const id = entry && typeof entry.id === "string" ? entry.id : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function toCommandSet(commandIds) {
  if (commandIds instanceof Set) {
    return new Set([...commandIds].filter((id) => typeof id === "string" && id));
  }
  if (Array.isArray(commandIds)) {
    return new Set(commandIds.filter((id) => typeof id === "string" && id));
  }
  return new Set();
}

/** 取插件失败文案：error 优先、其次 message，均清洗 ≤200；没有可用文本时用兜底。 */
function pickErrorText(result, fallback) {
  for (const key of ["error", "message"]) {
    const raw = result && result[key];
    if (typeof raw !== "string") continue;
    const text = clipText(raw, PANEL_LIMITS.error);
    if (text) return text;
  }
  return fallback;
}

function fieldLabel(field, key) {
  const label = typeof field.label === "string" ? cleanText(field.label) : "";
  return label || key;
}

function fieldError(field, key, message) {
  return { ok: false, field: key, error: `「${fieldLabel(field, key)}」${message}` };
}

function textMaxLengthOf(field) {
  const raw = field.maxLength;
  if (Number.isInteger(raw) && raw >= 1 && raw <= PANEL_LIMITS.textMaxLength) return raw;
  return PANEL_LIMITS.textDefaultMaxLength;
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 校验一次 form 提交的原始值（契约 §2.2）。
 * @param {Array<object>} fields 清单里声明的 form 字段
 * @param {unknown} raw 渲染端提交的 values
 * @returns {{ok:true, values:Record<string, unknown>} | {ok:false, error:string, field?:string}}
 *   - 只输出已声明字段；未知键忽略；
 *   - text：缺省用 default（无则 ""）→ trim → required 空串报错 → 超 maxLength 报错（不截断）；
 *   - number：缺省/空串用 default；无 default 且非 required 则省略该键；必须 number 或数字字符串；min/max 越界报错；
 *   - select：缺省用 default；必须是 options 里的 string；
 *   - boolean：缺省用 default（缺省 false）；必须是 boolean；
 *   - 错误文案统一以「label」开头。
 */
function validatePanelValues(fields, raw) {
  if (!isPlainObject(raw)) return { ok: false, error: "表单内容不合法" };
  const list = Array.isArray(fields) ? fields : [];
  const values = {};
  for (const field of list) {
    if (!isPlainObject(field)) continue;
    const key = typeof field.key === "string" ? field.key : "";
    if (!key) continue;
    const has = Object.prototype.hasOwnProperty.call(raw, key);
    const provided = has ? raw[key] : undefined;

    if (field.type === "text") {
      const maxLength = textMaxLengthOf(field);
      let value = provided === undefined
        ? (typeof field.default === "string" ? field.default : "")
        : provided;
      if (typeof value !== "string") return fieldError(field, key, "必须是文本");
      value = value.trim();
      if (field.required === true && value === "") return fieldError(field, key, "不能为空");
      if (value.length > maxLength) return fieldError(field, key, `不能超过 ${maxLength} 个字符`);
      values[key] = value;
      continue;
    }

    if (field.type === "number") {
      const blank = provided === undefined || provided === null
        || (typeof provided === "string" && provided.trim() === "");
      let value;
      if (blank) {
        const def = finiteOrNull(field.default);
        if (def !== null) value = def;
        else if (field.required === true) return fieldError(field, key, "不能为空");
        else continue; // 无默认且非必填：省略该键
      } else if (typeof provided === "number") {
        if (!Number.isFinite(provided)) return fieldError(field, key, "必须是数字");
        value = provided;
      } else if (typeof provided === "string") {
        const num = Number(provided.trim());
        if (!Number.isFinite(num)) return fieldError(field, key, "必须是数字");
        value = num;
      } else {
        return fieldError(field, key, "必须是数字");
      }
      const min = finiteOrNull(field.min);
      const max = finiteOrNull(field.max);
      if (min !== null && value < min) return fieldError(field, key, `不能小于 ${min}`);
      if (max !== null && value > max) return fieldError(field, key, `不能大于 ${max}`);
      values[key] = value;
      continue;
    }

    if (field.type === "select") {
      const options = Array.isArray(field.options) ? field.options : [];
      const allowed = options
        .filter((opt) => isPlainObject(opt) && typeof opt.value === "string")
        .map((opt) => opt.value);
      const value = provided === undefined ? field.default : provided;
      if (typeof value !== "string" || !allowed.includes(value)) {
        return fieldError(field, key, "不是有效选项");
      }
      values[key] = value;
      continue;
    }

    if (field.type === "boolean") {
      const fallback = typeof field.default === "boolean" ? field.default : false;
      const value = provided === undefined ? fallback : provided;
      if (typeof value !== "boolean") return fieldError(field, key, "必须是 true 或 false");
      values[key] = value;
      continue;
    }
    // 未知类型（清单校验会先拦住）不写入，交给清单校验负责。
  }
  return { ok: true, values };
}

/** 归一化单个 action；非法返回 null（调用方丢弃并保留条目）。 */
function normalizeAction(raw, commands) {
  if (!isPlainObject(raw)) return null;
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (!command || !commands.has(command)) return null;

  // label：清洗后为空 → 非法；超长按上限截断（展示文本，与 title 同口径）。
  const label = clipText(raw.label, PANEL_LIMITS.actionLabel);
  if (!label) return null;

  // payload：缺省 {}；必须是普通对象，且 JSON ≤ 2048 字节；否则整条 action 丢弃。
  const payload = raw.payload === undefined ? {} : raw.payload;
  if (!isPlainObject(payload)) return null;
  const bytes = jsonBytes(payload);
  if (bytes === null || bytes > PANEL_LIMITS.payloadBytes) return null;

  const id = clipText(raw.id, PANEL_LIMITS.actionId) || command;
  return {
    id,
    label,
    command,
    payload,
    confirm: clipText(raw.confirm, PANEL_LIMITS.confirm),
    danger: raw.danger === true,
  };
}

/**
 * 归一化 list 命令的返回（契约 §2.1）。
 * @param {unknown} result 插件命令返回的对象
 * @param {Iterable<string>|Array<string>} commandIds 该插件已声明的命令 id
 * @returns {{ok:true, panel:{summary:string, empty:string, items:Array<object>}}
 *          | {ok:false, error:string, code:"E_PANEL_FAILED"|"E_PANEL_DATA"}}
 */
function normalizeListResult(result, commandIds) {
  const commands = toCommandSet(commandIds);
  if (isPlainObject(result) && result.ok === false) {
    return {
      ok: false,
      error: pickErrorText(result, "插件返回失败"),
      code: "E_PANEL_FAILED",
    };
  }
  if (!isPlainObject(result) || !Array.isArray(result.items)) {
    return { ok: false, error: "插件返回的数据格式不正确", code: "E_PANEL_DATA" };
  }

  const items = [];
  for (const rawItem of result.items) {
    if (items.length >= PANEL_LIMITS.items) break;
    if (!isPlainObject(rawItem)) continue;
    const title = clipText(rawItem.title, PANEL_LIMITS.title);
    if (!title) continue; // 标题为空/非字符串的项跳过
    const rawActions = Array.isArray(rawItem.actions) ? rawItem.actions : [];
    const actions = [];
    for (const rawAction of rawActions) {
      if (actions.length >= PANEL_LIMITS.actions) break;
      const action = normalizeAction(rawAction, commands);
      if (action) actions.push(action);
    }
    items.push({
      id: clipText(rawItem.id, PANEL_LIMITS.id),
      title,
      meta: clipText(rawItem.meta, PANEL_LIMITS.meta),
      badge: clipText(rawItem.badge, PANEL_LIMITS.badge),
      actions,
    });
  }

  return {
    ok: true,
    panel: {
      summary: clipText(result.summary, PANEL_LIMITS.summary),
      empty: clipText(result.empty, PANEL_LIMITS.empty),
      items,
    },
  };
}

/**
 * 归一化 form 提交 / list 行操作命令的返回（契约 §2.2/§2.3）。
 * result.ok === false → E_PANEL_FAILED（取 error/message）；其余一律成功，message 清洗 ≤200，缺省“已完成”。
 * @returns {{ok:true, message:string} | {ok:false, error:string, code:"E_PANEL_FAILED"}}
 */
function normalizeCommandResult(result) {
  if (isPlainObject(result) && result.ok === false) {
    return { ok: false, error: pickErrorText(result, "插件返回失败"), code: "E_PANEL_FAILED" };
  }
  const message = isPlainObject(result) ? clipText(result.message, PANEL_LIMITS.message) : "";
  return { ok: true, message: message || "已完成" };
}

/**
 * 校验 list 行操作的 payload（契约 §2.3）：缺省 {}；必须是普通对象；JSON ≤ 2048 字节。
 * @returns {{ok:true, payload:object} | {ok:false, error:string, code:"E_PAYLOAD_LIMIT"}}
 */
function normalizeActionPayload(rawPayload) {
  const payload = rawPayload === undefined ? {} : rawPayload;
  if (!isPlainObject(payload)) return panelFailure("E_PAYLOAD_LIMIT");
  const bytes = jsonBytes(payload);
  if (bytes === null || bytes > PANEL_LIMITS.payloadBytes) return panelFailure("E_PAYLOAD_LIMIT");
  return { ok: true, payload };
}

module.exports = {
  PANEL_LIMITS,
  PANEL_ERROR_TEXT,
  panelErrorText,
  panelFailure,
  cleanText,
  clipText,
  isPlainObject,
  jsonBytes,
  declaredCommandIds,
  validatePanelValues,
  normalizeListResult,
  normalizeCommandResult,
  normalizeActionPayload,
};
