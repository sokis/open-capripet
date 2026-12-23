// body/registry.js — Body Contract 的能力注册表最小骨架（B0.0：注册 / 校验 / 快照读取）。
//
// B0.0 只做静态注册与校验：不接 ai/session、不接 search、不接 percept、不写盘。
// 唯一真源：
//   - 字段级别：@xpet/contracts/body 的 BODY_FIELDS（Node 24 原生类型擦除可直接 require .ts）
//   - 工具集合：bot/tool-contracts.js；family 由 provider 声明并派生给 companion/policy.js
//   - feature 开关：catalog/features.js 的 featureMeta
// 注册表是机制；§4 的清单是 provider 的初始盘点快照（见 snapshot.js），不是这里的常量表。
"use strict";

const {
  BODY_FIELDS,
  BODY_GROUPS,
  BODY_CAPABILITY_KINDS,
  BODY_PROVIDER_KINDS,
  BODY_TOOL_KINDS,
} = require("./contracts.js");
const { listToolContracts } = require("../bot/tool-contracts.js");
const { featureMeta } = require("../catalog/features.js");

/** meta 工具不进 BodyCapability.tools（B0-α 的 capability_search 尚未注册；这里先留排除口）。 */
const META_TOOL_NAMES = new Set(["capability_search", "guide_start"]);

/** TOOL_FAMILIES 的四个具名族；null = 只在 all（all-only 由「不属于前四族」推出）。 */
const NAMED_FAMILIES = ["pet", "memory", "workspace", "assistant"];
const FAMILY_VALUES = [...NAMED_FAMILIES, null];
// 点分稳定 id；段首小写、后续段允许 camelCase（§4 矩阵里的 assistant.pluginTask / assistant.cardAction）。
const ID_RE = /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)*$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function asSet(value) {
  if (value instanceof Set) return value;
  return new Set(Array.isArray(value) ? value : []);
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** TOOL_FAMILIES → 工具名到族（未列入四族 = null，即 all-only）的映射。 */
function expectedFamilyMap(families = {}) {
  const map = new Map();
  for (const family of NAMED_FAMILIES) {
    const names = families && Array.isArray(families[family]) ? families[family] : [];
    for (const name of names) map.set(name, family);
  }
  return map;
}

/** 当前全部 body 工具名（= tool-contracts 全部 − meta 工具）。 */
function bodyToolNames(toolContracts = listToolContracts()) {
  return toolContracts.map((c) => c.name).filter((name) => !META_TOOL_NAMES.has(name));
}

/** 校验上下文：默认全部来自真源；测试可注入假 fields / 假工具集。 */
function createValidationContext(overrides = {}) {
  const contracts = overrides.toolContracts || listToolContracts();
  const families = overrides.toolFamilies || null;
  const toolNames = overrides.toolNames ? asSet(overrides.toolNames) : new Set(contracts.map((c) => c.name));
  const metaToolNames = overrides.metaToolNames ? asSet(overrides.metaToolNames) : META_TOOL_NAMES;
  return {
    fields: overrides.fields || BODY_FIELDS,
    groups: overrides.groups ? asSet(overrides.groups) : new Set(BODY_GROUPS),
    capabilityKinds: overrides.capabilityKinds ? asSet(overrides.capabilityKinds) : new Set(BODY_CAPABILITY_KINDS),
    providerKinds: overrides.providerKinds ? asSet(overrides.providerKinds) : new Set(BODY_PROVIDER_KINDS),
    toolKinds: overrides.toolKinds ? asSet(overrides.toolKinds) : new Set(BODY_TOOL_KINDS),
    toolNames,
    metaToolNames,
    families,
    familyMap: overrides.familyMap || (families ? expectedFamilyMap(families) : null),
    featureIds: overrides.featureIds ? asSet(overrides.featureIds) : null,
    providerIds: overrides.providerIds ? asSet(overrides.providerIds) : null,
  };
}

function errorList(errors) {
  return Array.isArray(errors) ? errors : [String(errors)];
}

class BodyContractError extends Error {
  constructor(errors) {
    const list = errorList(errors);
    super(`Body Contract 校验失败（${list.length} 项）：\n- ${list.join("\n- ")}`);
    this.name = "BodyContractError";
    this.errors = list;
  }
}

function checkRead(cap, at, errors, ctx) {
  if (cap.read === undefined) return;
  if (!isObject(cap.read)) { errors.push(`${at}: read 必须是 { digest?, detail? } 对象`); return; }
  for (const key of Object.keys(cap.read)) {
    if (key !== "digest" && key !== "detail") errors.push(`${at}: read 只允许 digest / detail，发现 ${key}`);
  }
  for (const bucket of ["digest", "detail"]) {
    const list = cap.read[bucket];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { errors.push(`${at}: read.${bucket} 必须是数组`); continue; }
    const seen = new Set();
    for (const name of list) {
      if (typeof name !== "string" || !name) { errors.push(`${at}: read.${bucket} 的字段名必须是非空字符串`); continue; }
      if (seen.has(name)) { errors.push(`${at}: read.${bucket} 重复引用 ${name}`); continue; }
      seen.add(name);
      const spec = ctx.fields[name];
      if (!spec) { errors.push(`${at}: read.${bucket} 引用未注册字段 ${name}（不在 BODY_FIELDS）`); continue; }
      if (bucket === "digest" && spec.level !== "digest") {
        errors.push(`${at}: read.digest 只能引用 digest 级字段，${name} 是 ${spec.level} 级`);
      }
      if (bucket === "detail" && spec.level !== "detail") {
        errors.push(`${at}: read.detail 只能引用 detail 级字段，${name} 是 ${spec.level} 级`);
      }
    }
  }
}

function checkTools(cap, at, errors, ctx) {
  if (cap.tools === undefined) return;
  if (!Array.isArray(cap.tools)) { errors.push(`${at}: tools 必须是数组`); return; }
  const seen = new Set();
  for (const item of cap.tools) {
    if (!isObject(item)) { errors.push(`${at}: tools[] 的条目必须是对象`); continue; }
    if (!isText(item.tool)) { errors.push(`${at}: tools[].tool 必须是非空字符串`); continue; }
    const name = item.tool;
    if (seen.has(name)) errors.push(`${at}: tools 重复声明 ${name}`);
    seen.add(name);
    if (ctx.metaToolNames.has(name)) {
      errors.push(`${at}: ${name} 是 meta 工具，不进 BodyCapability.tools`);
    } else if (!ctx.toolNames.has(name)) {
      errors.push(`${at}: 工具 ${name} 未在 bot/tool-contracts 注册`);
    }
    if (!ctx.toolKinds.has(item.kind)) errors.push(`${at}: ${name} 的 kind 只能是 act / read（收到 ${JSON.stringify(item.kind)}）`);
    if (item.ack !== undefined && typeof item.ack !== "boolean") errors.push(`${at}: ${name} 的 ack 必须是 boolean`);
    if (item.canSession !== undefined && item.canSession !== false) errors.push(`${at}: ${name} 的 canSession 覆盖只能是 false`);
    const actual = item.family === undefined ? null : item.family;
    if (!FAMILY_VALUES.includes(actual)) {
      errors.push(`${at}: ${name} 的 family 非法（${JSON.stringify(item.family)}）`);
    } else if (ctx.toolNames.has(name) && ctx.familyMap) {
      const expected = ctx.familyMap.has(name) ? ctx.familyMap.get(name) : null;
      if (actual !== expected) {
        errors.push(`${at}: ${name} 的 family=${JSON.stringify(actual)} 与 TOOL_FAMILIES 不等价（应为 ${JSON.stringify(expected)}）`);
      }
    }
  }
}

function checkResources(cap, at, errors) {
  if (cap.resources === undefined) return;
  if (!Array.isArray(cap.resources)) { errors.push(`${at}: resources 必须是数组`); return; }
  const seen = new Set();
  for (const r of cap.resources) {
    if (!isObject(r)) { errors.push(`${at}: resources[] 的条目必须是对象`); continue; }
    if (!isText(r.id) || !isText(r.kind) || !isText(r.label)) errors.push(`${at}: resource 需要非空 id / kind / label`);
    if (isText(r.id)) {
      if (seen.has(r.id)) errors.push(`${at}: resources 重复 id ${r.id}`);
      seen.add(r.id);
    }
    if (r.keywords !== undefined && (!Array.isArray(r.keywords) || r.keywords.some((k) => !isText(k)))) {
      errors.push(`${at}: resource ${r.id || "?"} 的 keywords 必须是非空字符串数组`);
    }
  }
}

function checkNotApplicable(cap, at, errors) {
  if (cap.notApplicable === undefined) return;
  if (!Array.isArray(cap.notApplicable)) { errors.push(`${at}: notApplicable 必须是数组`); return; }
  for (const item of cap.notApplicable) {
    if (!isObject(item)) { errors.push(`${at}: notApplicable[] 的条目必须是对象`); continue; }
    if (!isText(item.action)) errors.push(`${at}: notApplicable[].action 必须非空`);
    if (!isText(item.reason)) errors.push(`${at}: notApplicable[].reason 必填（有理由才叫 not-applicable）`);
  }
}

function checkGuide(cap, at, errors) {
  if (cap.guidePending !== undefined) {
    if (!isText(cap.guidePending)) errors.push(`${at}: guidePending 必须写明原因 / 批次`);
    if (cap.guide !== undefined) errors.push(`${at}: guide 与 guidePending 互斥`);
  }
  if (cap.guide === undefined) return;
  const g = cap.guide;
  if (!isObject(g)) { errors.push(`${at}: guide 必须是对象`); return; }
  if (!isText(g.title)) errors.push(`${at}: guide.title 必填`);
  if (!isText(g.oneLiner)) errors.push(`${at}: guide.oneLiner 必填`);
  if (!Array.isArray(g.questions) || g.questions.length === 0 || g.questions.some((q) => !isText(q))) {
    errors.push(`${at}: guide.questions 必须是非空字符串数组`);
  }
  if (!Array.isArray(g.steps) || g.steps.length === 0) {
    errors.push(`${at}: guide.steps 必须是非空数组`);
  } else {
    for (const step of g.steps) {
      if (!isObject(step) || !isText(step.text)) errors.push(`${at}: guide.steps[].text 必填`);
      else if (step.target !== undefined && !isText(step.target)) errors.push(`${at}: guide.steps[].target 必须是非空字符串`);
    }
  }
  if (g.deepLink !== undefined) {
    if (!isObject(g.deepLink) || !isText(g.deepLink.view)) errors.push(`${at}: guide.deepLink.view 必填`);
  }
  if (g.manualOnly !== undefined && typeof g.manualOnly !== "boolean") errors.push(`${at}: guide.manualOnly 必须是 boolean`);
  if (g.completion !== undefined && !isText(g.completion)) errors.push(`${at}: guide.completion 必须是非空字符串`);
}

function checkKindConsistency(cap, at, errors) {
  const hasRead = !!(cap.read && (
    (Array.isArray(cap.read.digest) && cap.read.digest.length > 0)
    || (Array.isArray(cap.read.detail) && cap.read.detail.length > 0)
  ));
  const hasTools = Array.isArray(cap.tools) && cap.tools.length > 0;
  const hasGuide = cap.guide !== undefined || cap.guidePending !== undefined;
  if (cap.kind === "not-applicable") {
    if (!Array.isArray(cap.notApplicable) || cap.notApplicable.length === 0) {
      errors.push(`${at}: kind=not-applicable 必须给出 notApplicable 与 reason`);
    }
    if (hasTools || hasRead) errors.push(`${at}: not-applicable 不得同时声明 read / tools`);
    if (hasGuide) errors.push(`${at}: not-applicable 不进 guide（不得带 guide / guidePending）`);
    return;
  }
  if (cap.kind === "guide") {
    if (!hasGuide) errors.push(`${at}: kind=guide 必须有 guide 或 guidePending`);
    if (hasTools) errors.push(`${at}: kind=guide 不应带 tools（agent 也能做就用 kind=both）`);
    return;
  }
  if (cap.kind === "agent") {
    if (!hasTools && !hasRead) errors.push(`${at}: kind=agent 至少要有 read 或 tools`);
    if (cap.guide !== undefined) errors.push(`${at}: kind=agent 带 guide 时应改为 kind=both`);
    return;
  }
  if (cap.kind === "both") {
    if (!hasTools && !hasRead) errors.push(`${at}: kind=both 必须同时有 read / tools 与 guide`);
    if (!hasGuide) errors.push(`${at}: kind=both 需要 guide 或 guidePending`);
  }
}

/** 单条 capability 校验：id / group / provider / read / tools / notApplicable / guide / kind 一致性。 */
function validateBodyCapability(capability, context) {
  const ctx = context || createValidationContext();
  const errors = [];
  if (!isObject(capability)) return ["capability 必须是对象"];
  const cap = capability;
  const at = isText(cap.id) ? cap.id : "(未命名 capability)";
  if (!isText(cap.id)) errors.push(`${at}: id 必须是非空字符串`);
  else if (!ID_RE.test(cap.id)) errors.push(`${at}: id 必须是点分小写稳定 id（如 pet.state）`);
  if (!isText(cap.label)) errors.push(`${at}: label 必须非空`);
  if (!isText(cap.summary)) errors.push(`${at}: summary 必须非空（搜索与摘要要用）`);
  if (cap.keywords !== undefined) {
    if (!Array.isArray(cap.keywords) || cap.keywords.some((k) => !isText(k))) {
      errors.push(`${at}: keywords 必须是非空字符串数组`);
    }
  }
  if (!ctx.groups.has(cap.group)) errors.push(`${at}: group 非法（${JSON.stringify(cap.group)}）`);
  if (!ctx.capabilityKinds.has(cap.kind)) errors.push(`${at}: kind 非法（${JSON.stringify(cap.kind)}）`);
  if (!isObject(cap.provider) || !ctx.providerKinds.has(cap.provider.kind) || !isText(cap.provider.id)) {
    errors.push(`${at}: provider 必须是 { kind, id }（kind ∈ host/content/plugin）`);
  } else if (ctx.providerIds && !ctx.providerIds.has(cap.provider.id)) {
    errors.push(`${at}: provider.id ${cap.provider.id} 未注册（provider.id 已存在）`);
  }
  if (cap.enabledBy !== undefined) {
    if (!Array.isArray(cap.enabledBy) || cap.enabledBy.length === 0 || cap.enabledBy.some((id) => !isText(id))) {
      errors.push(`${at}: enabledBy 必须是非空 feature id 数组（没有就省略）`);
    } else {
      for (const id of cap.enabledBy) {
        const known = ctx.featureIds ? ctx.featureIds.has(id) : !!featureMeta(id);
        if (!known) errors.push(`${at}: enabledBy 引用了未登记的 feature ${id}`);
      }
    }
  }
  checkRead(cap, at, errors, ctx);
  checkTools(cap, at, errors, ctx);
  checkResources(cap, at, errors);
  checkNotApplicable(cap, at, errors);
  checkGuide(cap, at, errors);
  checkKindConsistency(cap, at, errors);
  return errors;
}

/**
 * 整份 capability 列表的校验：单条校验 + id 唯一 + 全部 body 工具恰好一次 + TOOL_FAMILIES 自洽。
 * 返回错误字符串数组（空数组 = 通过）。
 */
function validateBodyCapabilities(capabilities, context) {
  const ctx = context || createValidationContext();
  const errors = [];
  if (!Array.isArray(capabilities)) return ["capabilities 必须是数组"];
  const ids = new Map();
  const covered = new Map();
  for (const cap of capabilities) {
    if (!isObject(cap)) { errors.push("capabilities[] 的条目必须是对象"); continue; }
    const at = isText(cap.id) ? cap.id : "(未命名 capability)";
    if (isText(cap.id)) {
      if (ids.has(cap.id)) errors.push(`capability id 重复：${cap.id}（另见 ${ids.get(cap.id)}）`);
      else ids.set(cap.id, at);
    }
    errors.push(...validateBodyCapability(cap, ctx));
    if (Array.isArray(cap.tools)) {
      for (const item of cap.tools) {
        if (isObject(item) && isText(item.tool)) {
          if (!covered.has(item.tool)) covered.set(item.tool, []);
          covered.get(item.tool).push(at);
        }
      }
    }
  }
  const bodyTools = [...ctx.toolNames].filter((n) => !ctx.metaToolNames.has(n));
  for (const name of bodyTools) {
    const hit = covered.get(name) || [];
    if (hit.length === 0) errors.push(`工具覆盖缺失：${name} 没有被任何 capability 覆盖`);
    else if (hit.length > 1) errors.push(`工具覆盖重复：${name} 被 ${hit.length} 个 capability 覆盖（${hit.join(", ")}）`);
  }
  for (const [name, by] of covered) {
    if (bodyTools.includes(name)) continue;
    if (ctx.metaToolNames.has(name)) continue; // 单条校验已报过
    errors.push(`未登记工具：${name} 被 ${by.join(", ")} 覆盖，但不在 tool-contracts`);
  }
  // TOOL_FAMILIES 必须只引用已登记工具，且具名族之间不重叠（与能力声明无关的自身自洽）。
  const seenFamilies = new Map();
  for (const family of NAMED_FAMILIES) {
    const names = ctx.families && Array.isArray(ctx.families[family]) ? ctx.families[family] : [];
    for (const name of names) {
      if (!ctx.toolNames.has(name)) errors.push(`TOOL_FAMILIES.${family} 引用了未登记工具 ${name}`);
      if (seenFamilies.has(name)) errors.push(`TOOL_FAMILIES 重叠：${name} 同时在 ${seenFamilies.get(name)} 与 ${family}`);
      seenFamilies.set(name, family);
    }
  }
  return errors;
}

function checkProvider(provider) {
  const errors = [];
  if (!isObject(provider)) return ["provider 必须是对象"];
  if (!isText(provider.id)) errors.push("provider.id 必须是非空字符串");
  if (!BODY_PROVIDER_KINDS.includes(provider.kind)) errors.push(`provider.kind 非法（${JSON.stringify(provider.kind)}）`);
  if (!Array.isArray(provider.capabilities)) errors.push("provider.capabilities 必须是数组");
  return errors;
}

/**
 * CapabilityRegistry：最小注册 / 校验骨架。
 *   - addProvider(provider) / registerProvider(provider)：注册一个 provider 及其 capabilities；
 *   - register(capability)：给已存在的 provider 追加一条 capability；
 *   - unregister(id) / removeProvider(id)：移除（generation 递增，供 B0.2 失效已装载工具）；
 *   - validate() / assertValid()：整表校验（含 全部 body 工具恰好一次）；
 *   - list() / get(id) / snapshot()：只读快照（深拷贝，外部改不到内部）。
 */
class CapabilityRegistry {
  /** @param {Record<string, any>} [options] */
  constructor(options = {}) {
    this._options = { ...options };
    this._ctx = createValidationContext(options);
    this._providers = new Map();
    this._capabilities = new Map();
    this.generation = 0;
  }

  _context() {
    const ctx = { ...this._ctx, providerIds: new Set([...this._providers.keys()]) };
    // 动态工具进入全局契约表后：显式 toolContracts / toolNames 覆盖（初始快照、测试夹具）保持原集合；
    // 只有默认构造的注册表才实时跟随全局表（含已启用插件的动态工具）。
    if (!this._options.toolContracts && !this._options.toolNames) {
      ctx.toolNames = new Set(listToolContracts().map((contract) => contract.name));
    }
    return ctx;
  }

  addProvider(provider) {
    const errors = checkProvider(provider);
    if (errors.length) throw new BodyContractError(errors);
    if (this._providers.has(provider.id)) throw new BodyContractError([`provider.id 重复：${provider.id}`]);
    const ctx = { ...this._context(), providerIds: new Set([...this._providers.keys(), provider.id]) };
    const pending = [];
    const localIds = new Set();
    for (const cap of provider.capabilities) {
      if (isObject(cap) && isText(cap.id)) {
        if (localIds.has(cap.id)) errors.push(`provider ${provider.id} 内 capability id 重复：${cap.id}`);
        if (this._capabilities.has(cap.id)) errors.push(`capability id 已存在：${cap.id}`);
        localIds.add(cap.id);
      }
      if (isObject(cap) && isObject(cap.provider)) {
        if (cap.provider.id !== provider.id) errors.push(`${cap.id || "?"}: provider.id 应为 ${provider.id}（收到 ${cap.provider.id}）`);
        if (cap.provider.kind !== provider.kind) errors.push(`${cap.id || "?"}: provider.kind 应为 ${provider.kind}`);
      }
      errors.push(...validateBodyCapability(cap, ctx));
      pending.push(cap);
    }
    if (errors.length) throw new BodyContractError(errors);
    this._providers.set(provider.id, {
      id: provider.id,
      kind: provider.kind,
      ...(provider.group ? { group: provider.group } : {}),
    });
    for (const cap of pending) this._capabilities.set(cap.id, clone(cap));
    this.generation += 1;
    return this;
  }

  registerProvider(provider) {
    return this.addProvider(provider);
  }

  register(capability) {
    const ctx = this._context();
    const errors = validateBodyCapability(capability, ctx);
    if (isObject(capability) && isText(capability.id) && this._capabilities.has(capability.id)) {
      errors.push(`capability id 已存在：${capability.id}`);
    }
    if (errors.length) throw new BodyContractError(errors);
    this._capabilities.set(capability.id, clone(capability));
    this.generation += 1;
    return this;
  }

  unregister(id) {
    if (!this._capabilities.has(id)) return false;
    this._capabilities.delete(id);
    this.generation += 1;
    return true;
  }

  removeProvider(id) {
    if (!this._providers.has(id)) return false;
    for (const [capId, cap] of [...this._capabilities]) {
      if (cap.provider && cap.provider.id === id) this._capabilities.delete(capId);
    }
    this._providers.delete(id);
    this.generation += 1;
    return true;
  }

  has(id) { return this._capabilities.has(id); }
  get(id) { return this._capabilities.has(id) ? clone(this._capabilities.get(id)) : null; }
  list() { return [...this._capabilities.values()].map(clone); }

  providers() {
    return [...this._providers.values()].map((p) => ({ ...p }));
  }

  validate() {
    return validateBodyCapabilities(this.list(), this._context());
  }

  assertValid() {
    const errors = this.validate();
    if (errors.length) throw new BodyContractError(errors);
    return this;
  }

  snapshot() {
    return { generation: this.generation, providers: this.providers(), capabilities: this.list() };
  }
}

function createCapabilityRegistry(options = {}) {
  return new CapabilityRegistry(options);
}

module.exports = {
  META_TOOL_NAMES,
  NAMED_FAMILIES,
  BodyContractError,
  CapabilityRegistry,
  createCapabilityRegistry,
  createValidationContext,
  expectedFamilyMap,
  bodyToolNames,
  validateBodyCapability,
  validateBodyCapabilities,
};
