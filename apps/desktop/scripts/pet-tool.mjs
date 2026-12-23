#!/usr/bin/env node
// pet-tool.mjs — Agent 的只读工具入口。不启动 Electron、不写文件、不联网、不 eval。
// 工具定义来自 docs/agent/tools.json（由 packages/contracts/src/tools.ts 生成）。
// planned 写入工具一律返回 E_TOOL_PLANNED；执行层与确认流在下一期。
import { createRequire } from 'node:module';
import { existsSync, openSync, closeSync, readSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MANIFEST = join(ROOT, 'docs', 'agent', 'tools.json');
const READ_LIMIT = 1024 * 1024; // 单次读取上限，从文件尾部截取
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;

class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const schema = createRequire(import.meta.url)('../runtime/dist/vendor/pet-telemetry.cjs');

function parseArgs(argv) {
  const out = { positional: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out.positional.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out.flags[key] = true;
    else { out.flags[key] = next; i++; }
  }
  return out;
}

function userDataDir(flags) {
  if (typeof flags['user-data'] === 'string') return resolve(flags['user-data']);
  if (process.env.XPET_USER_DATA) return resolve(process.env.XPET_USER_DATA);
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), '小羯桌宠');
  }
  return join(homedir(), 'Library', 'Application Support', '小羯桌宠');
}

function readManifest() {
  try {
    return JSON.parse(readFileSync(MANIFEST, 'utf8'));
  } catch (e) {
    throw new ToolError('E_INTERNAL', `工具清单不可读：${e.message}`);
  }
}

function intFlag(flags, name, def, min, max) {
  const raw = flags[name];
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ToolError('E_ARGS', `--${name} 必须是 ${min}–${max} 的整数`);
  }
  return n;
}

/** 读文件尾部：最多 1MB，按行切。首行可能被字节截断，丢弃。 */
function readTail(file, limit) {
  const size = statSync(file).size;
  const start = Math.max(0, size - READ_LIMIT);
  const fd = openSync(file, 'r');
  let text;
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    text = buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
  let truncated = start > 0;
  let lines = text.split('\n');
  if (truncated) lines.shift();
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.length > limit) {
    lines = lines.slice(-limit);
    truncated = true;
  }
  return { lines, truncated };
}

function tailOrMissing(file, limit, label) {
  if (!existsSync(file)) throw new ToolError('E_DATA_MISSING', `${label}不存在：${file}`);
  return readTail(file, limit);
}

function readJson(file, label) {
  if (!existsSync(file)) throw new ToolError('E_DATA_MISSING', `${label}不存在：${file}`);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ToolError('E_INTERNAL', `${label}不是合法 JSON：${e.message}`);
  }
}

// ── 写入与感知工具：经本机 socket 交给运行中的应用执行 ──

function agentSocketPath(udir) {
  return process.platform === 'win32' ? '\\\\.\\pipe\\xpet-agent' : join(udir, 'agent.sock');
}

function callAgent(udir, tool, params) {
  const socketPath = agentSocketPath(udir);
  return new Promise((done) => {
    const sock = connect(socketPath);
    let buf = '';
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      done(payload);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, code: 'E_AGENT_TIMEOUT', message: '宿主无响应' });
    }, 70000);
    sock.on('connect', () => {
      sock.write(`${JSON.stringify({ id: String(Date.now()), tool, params })}\n`);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        finish(JSON.parse(buf.slice(0, nl)));
      } catch {
        finish({ ok: false, code: 'E_INTERNAL', message: '响应不是合法 JSON' });
      }
    });
    sock.on('error', (e) => {
      finish({
        ok: false,
        code: 'E_APP_NOT_RUNNING',
        message: `应用未运行或 agent socket 不存在（${socketPath}）：${e.code || e.message}`,
      });
    });
  });
}

function requireString(flags, key) {
  if (typeof flags[key] !== 'string' || !flags[key]) {
    throw new ToolError('E_ARGS', `--${key} 必填`);
  }
  return flags[key];
}

function numberFlag(flags, key) {
  const n = Number(flags[key]);
  if (!Number.isFinite(n)) throw new ToolError('E_ARGS', `--${key} 必须是数字`);
  return n;
}

/** CLI flag → params；与 docs/agent/README.md 的表一致。 */
function socketParams(name, flags) {
  switch (name) {
    case 'pet.query':
      return {};
    case 'pet.say': {
      const params = { text: requireString(flags, 'text') };
      if (typeof flags.tone === 'string') params.tone = flags.tone;
      if (flags.panel === true) params.panel = true;
      return params;
    }
    case 'pet.move':
      return { x: numberFlag(flags, 'x'), y: numberFlag(flags, 'y') };
    case 'pet.follow': {
      if (flags.off === true) return { target: 'cursor', on: false };
      const params = { target: typeof flags.target === 'string' ? flags.target : 'cursor' };
      if (flags.distance !== undefined) params.distance = numberFlag(flags, 'distance');
      return params;
    }
    case 'pet.wander': {
      const params = {};
      if (flags.off === true) params.on = false;
      if (flags.intensity !== undefined) params.intensity = numberFlag(flags, 'intensity');
      return params;
    }
    case 'pet.pose':
      return { state: requireString(flags, 'state') };
    case 'pet.interact':
      return { type: typeof flags.type === 'string' ? flags.type : 'click' };
    default:
      throw new ToolError('E_TOOL_UNKNOWN', `未知工具：${name}`);
  }
}

function listPackIds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      try { return statSync(join(dir, name)).isDirectory() && existsSync(join(dir, name, 'pack.json')); } catch { return false; }
    })
    .sort();
}

function readPluginManifest(dir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
    return {
      id: typeof raw.id === 'string' ? raw.id : null,
      name: typeof raw.name === 'string' ? raw.name : null,
      version: typeof raw.version === 'string' ? raw.version : null,
    };
  } catch {
    return null;
  }
}

// ── 工具实现：每个只做读取与形状收敛，不做任何写入 ──

const tools = {
  'app.info'(flags, udir) {
    const pkg = readJson(join(ROOT, 'apps', 'desktop', 'runtime', 'package.json'), '应用清单');
    return { version: String(pkg.version || ''), productName: String(pkg.productName || ''), userData: udir };
  },

  'logs.tail'(flags, udir) {
    const lines = intFlag(flags, 'lines', 50, 1, 200);
    const { lines: raw, truncated } = tailOrMissing(join(udir, '.gate.log'), lines, '宿主日志');
    const filter = typeof flags.filter === 'string' ? flags.filter : null;
    const rawPaths = flags.raw === true;
    const home = homedir();
    const redact = (line) => line.split(udir).join('<userData>').split(home).join('~');
    const out = raw.filter((line) => !filter || line.includes(filter));
    return { lines: rawPaths ? out : out.map(redact), truncated };
  },

  'packs.list'(flags, udir) {
    return { builtin: listPackIds(join(ROOT, 'packs')), user: listPackIds(join(udir, 'packs')) };
  },

  'plugin.logs'(flags, udir) {
    const id = flags.id;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      throw new ToolError('E_ARGS', '--id 必须是合法插件 id（小写字母/数字/连字符）');
    }
    const lines = intFlag(flags, 'lines', 50, 1, 500);
    const file = join(udir, 'plugin-logs', `${id}.log`);
    const { lines: out, truncated } = tailOrMissing(file, lines, `插件 ${id} 的日志`);
    return { id, lines: out, truncated };
  },

  'plugins.list'(flags, udir) {
    const plugins = [];
    const builtinDir = join(ROOT, 'plugins/builtin');
    if (existsSync(builtinDir)) {
      for (const name of readdirSync(builtinDir).sort()) {
        const m = readPluginManifest(join(builtinDir, name));
        if (m && m.id) plugins.push({ id: m.id, name: m.name, version: m.version, enabled: true, builtin: true });
      }
    }
    const pluginsRoot = join(udir, 'plugins');
    const storeFile = join(pluginsRoot, 'store.json');
    if (existsSync(storeFile)) {
      const store = readJson(storeFile, '插件 store');
      for (const entry of Array.isArray(store.plugins) ? store.plugins : []) {
        if (!entry || typeof entry.id !== 'string') continue;
        if (plugins.some((p) => p.id === entry.id)) continue;
        const m = readPluginManifest(join(pluginsRoot, entry.id));
        plugins.push({
          id: entry.id,
          name: m ? m.name : null,
          version: m ? m.version : null,
          enabled: entry.enabled === true,
          builtin: false,
        });
      }
    }
    return { plugins };
  },

  'state.get'(flags, udir) {
    const raw = readJson(join(udir, 'pet-state.json'), '用户状态');
    return {
      settings: raw && typeof raw.settings === 'object' && raw.settings ? raw.settings : {},
      rev: Number.isFinite(raw && raw.rev) ? raw.rev : 0,
    };
  },

  'telemetry.config'(flags, udir) {
    const file = join(udir, 'telemetry', 'config.json');
    if (!existsSync(file)) {
      const base = schema.defaultConfig();
      return { ...base, source: 'default' };
    }
    const cfg = schema.normalizeConfig(readJson(file, '遥测配置'));
    return { ...cfg, source: 'file' };
  },

  'telemetry.tail'(flags, udir) {
    const limit = intFlag(flags, 'lines', 50, 1, 500);
    const kind = flags.kind;
    if (kind !== undefined && kind !== 'metric' && kind !== 'event') {
      throw new ToolError('E_ARGS', '--kind 只能是 metric 或 event');
    }
    const current = join(udir, 'telemetry', 'current.jsonl');
    if (!existsSync(current)) throw new ToolError('E_DATA_MISSING', `遥测文件不存在：${current}`);
    // 按 kind 过滤时多读一些原始行，保证过滤后仍能凑满 limit。
    const scan = kind ? Math.min(limit * 4, 2000) : limit;
    let lines = [];
    let truncated = false;
    const cur = readTail(current, scan);
    lines = cur.lines;
    truncated = cur.truncated;
    const previous = `${current}.1`;
    if (lines.length < scan && existsSync(previous)) {
      const prev = readTail(previous, scan - lines.length);
      lines = [...prev.lines, ...lines];
      truncated = truncated || prev.truncated;
    }
    const records = [];
    for (const line of lines) {
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (kind && rec && rec.kind !== kind) continue;
      records.push(rec);
    }
    return { records: records.slice(-limit), truncated };
  },
};

function formatList(manifest) {
  const rows = manifest.tools.map((t) => {
    const status = t.status !== 'active' ? '未实现' : t.mode === 'read' ? '可用' : '可写';
    const mode = t.mode === 'read' ? '读' : '写';
    return `${t.id.padEnd(24)} ${mode} ${status}  ${t.title}`;
  });
  return `工具清单（共 ${manifest.tools.length} 个；pet.* 需应用运行并由 agent.pet.write 授权）：\n${rows.join('\n')}`;
}

function emit(ok, payload, asJson) {
  if (asJson || !ok) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  const data = payload.data;
  if (typeof data === 'string') process.stdout.write(`${data}\n`);
  else process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const asJson = flags.json === true;
  const name = positional[0];
  const manifest = readManifest();

  if (!name) {
    process.stdout.write(`${formatList(manifest)}\n\n用法：pnpm pet:tool <工具> [--json]\n`);
    return 0;
  }
  if (name === 'list') {
    const data = {
      count: manifest.tools.length,
      tools: manifest.tools.map((t) => ({ id: t.id, title: t.title, mode: t.mode, status: t.status, cli: t.cli || null })),
    };
    if (!asJson) emit(true, { ok: true, tool: 'list', at: new Date().toISOString(), data: formatList(manifest) }, false);
    else emit(true, { ok: true, tool: 'list', at: new Date().toISOString(), data }, true);
    return 0;
  }

  const spec = manifest.tools.find((t) => t.id === name);
  if (!spec) throw new ToolError('E_TOOL_UNKNOWN', `未知工具：${name}`);
  if (spec.status === 'planned') {
    throw new ToolError('E_TOOL_PLANNED', `工具 ${name} 是写入工具，本期只定义、不执行`);
  }

  // 感知与写入：交给运行中的应用执行（需要应用开着）。只读文件工具走下面的本地实现。
  if (spec.mode === 'write' || name === 'pet.query') {
    const udir = userDataDir(flags);
    const res = await callAgent(udir, name, socketParams(name, flags));
    if (!res || res.ok !== true) {
      throw new ToolError((res && res.code) || 'E_INTERNAL', (res && res.message) || '执行失败');
    }
    const data = res.data === undefined ? {} : res.data;
    emit(true, { ok: true, tool: name, at: new Date().toISOString(), data }, asJson);
    return 0;
  }

  const implFn = tools[name];
  if (!implFn) throw new ToolError('E_TOOL_UNKNOWN', `清单里有 ${name}，但 CLI 未实现`);
  const udir = userDataDir(flags);
  const data = implFn(flags, udir);
  emit(true, { ok: true, tool: name, at: new Date().toISOString(), data }, asJson);
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((e) => {
  const payload = e instanceof ToolError
    ? { ok: false, code: e.code, message: e.message }
    : { ok: false, code: 'E_INTERNAL', message: e.message };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = 2;
});
