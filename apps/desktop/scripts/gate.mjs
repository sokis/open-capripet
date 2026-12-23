#!/usr/bin/env node
// 门禁统一执行器：只跑打包版 Electron（不是 npm start 的开发壳），
// 每个门禁都带 --gate-exit 自动退出；输出只留结论行，出现 FAIL 即整轮非零退出。
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const contractUrl = new URL('../gate-contract.json', import.meta.url);
const contract = JSON.parse(readFileSync(contractUrl, 'utf8'));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// 支持单选、多选、契约子集与 changed：gate.mjs quick；gate.mjs feel drives；gate.mjs changed。
const groups = contract.groups || {};
const CHANGED_RULES = [
  { re: /^packages\/contracts\//, flags: ['body', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^(packages\/(pet-spec|pet-core|contracts|pet-agent)\/|packs\/)/, flags: ['pack', 'env', 'traits', 'persona'] },
  { re: /^envs\//, flags: ['env', 'env-content'] },
  { re: /^apps\/desktop\/runtime\/src\/renderer\/runtime\/(assistant|bubble|machine|loop|drives|drive-model|say-policy|action-catalog|actions|intent|intent-model|mind|ui|pointer|frame|state|overstim)\.js$/, flags: ['assistant', 'chat', 'drives', 'feel', 'interactions', 'loop', 'bubble'] },
  { re: /^apps\/desktop\/gates\//, flags: ['assistant', 'drives', 'interactions', 'loop', 'onboard', 'memory', 'bot', 'bot-contrib', 'plugin-author', 'companion', 'bubble', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^apps\/desktop\/runtime\/src\/renderer\//, flags: ['motion-visual', 'feel', 'interactions', 'drives', 'viewport', 'onboard', 'memory', 'bot', 'plugin-author', 'companion', 'bubble', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^apps\/desktop\/runtime\/src\/(assistant|chat|ai|voice|companion)\//, flags: ['assistant', 'chat', 'memory', 'bot', 'bot-contrib', 'companion', 'b1', 'b1-admin', 'b1-tail'] },
  { re: /^apps\/desktop\/runtime\/src\/bot\//, flags: ['memory', 'bot', 'bot-contrib', 'companion', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^apps\/desktop\/runtime\/src\/body\//, flags: ['body', 'bot-contrib', 'bot', 'b1', 'b1-admin', 'b1-tail'] },
  { re: /^apps\/desktop\/runtime\/src\/(main|hostkit|host|tray|ipc|app|telemetry|pets|agent)\//, flags: ['tray', 'settings', 'scene', 'viewport', 'memory', 'bot', 'bot-contrib', 'plugin-author', 'b1', 'b1-admin', 'b1-tail'] },
  { re: /^apps\/desktop\/runtime\/src\/(main|preload)\.js$/, flags: ['tray', 'settings', 'scene', 'viewport', 'memory', 'bot', 'bot-contrib', 'plugin-author', 'chat', 'plugins', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^apps\/desktop\/runtime\/src\/(pack-load|plugin-host)\//, flags: ['pack', 'env', 'interactions', 'kernel', 'plugins', 'bot-contrib', 'plugin-author', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^packages\/(pet-kernel|pet-plugin-sdk|pet-plugins)\//, flags: ['kernel', 'plugins', 'plugin-dev', 'plugin-settings', 'bot-contrib', 'plugin-author', 'b1', 'b1-admin', 'b1-tail', 'w3'] },
  { re: /^plugins\/builtin\//, flags: ['plugins', 'plugin-dev', 'weather-fx', 'telemetry', 'memory', 'bot-contrib', 'b1', 'b1-admin', 'b1-tail'] },
  { re: /^plugins\/examples\//, flags: ['plugins', 'plugin-dev', 'plugin-settings', 'bot-contrib', 'plugin-author', 'b1', 'b1-admin', 'b1-tail'] },
  { re: /^apps\/desktop\/runtime\/tests\/plugin-host\//, flags: ['w3', 'plugins', 'plugin-dev', 'plugin-settings'] },
  { re: /^docs\/plugins\/authoring\.md$/, flags: ['w3'] },
];

/** 供单测：给定路径列表，返回 changed 规则命中的门禁 flag 集合。 */
export function flagsForChangedFiles(files) {
  const picked = new Set();
  for (const file of files) {
    const rel = String(file).replaceAll('\\', '/');
    for (const rule of CHANGED_RULES) {
      if (rule.re.test(rel)) for (const f of rule.flags) picked.add(f);
    }
  }
  return [...picked];
}

// 按当前改动挑子集：有未提交改动看 git status，否则看最近一次提交。
// 只做开发期提示；发布前仍必须 gate:all。
function changedFlags() {
  let files = [];
  const st = spawnSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' });
  if (st.status === 0 && st.stdout.trim()) {
    files = st.stdout.split('\n').map((line) => line.slice(3).trim()).filter(Boolean);
  } else {
    const d = spawnSync('git', ['diff', '--name-only', 'HEAD~1..HEAD'], { cwd: repoRoot, encoding: 'utf8' });
    if (d.status === 0) files = d.stdout.split('\n').filter(Boolean);
  }
  const picked = new Set();
  let relevant = false;
  for (const file of files) {
    if (/^(docs\/|archive\/|README)/.test(file)) continue;
    relevant = true;
    for (const rule of CHANGED_RULES) {
      if (rule.re.test(file)) rule.flags.forEach((flag) => picked.add(flag));
    }
  }
  if (relevant && !picked.size) ['motion-visual', 'feel', 'interactions', 'drives'].forEach((f) => picked.add(f));
  return [...picked].filter((flag) => contract.flags.includes(flag));
}

const __gateIsMain = Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (__gateIsMain) {
const wantsChanged = process.argv.includes('changed');
const requested = process.argv.slice(2).flatMap((arg) => (
  arg === 'changed' ? changedFlags() : (groups[arg] || [arg])
));
if (wantsChanged && !requested.length) {
  console.log('[gate-run] 改动未匹配到门禁（可能只有文档）；建议先跑 pnpm test。');
  process.exit(0);
}
const flags = [...new Set(requested.length ? requested : contract.flags)];

const unknown = flags.filter((flag) => !contract.flags.includes(flag));
if (unknown.length) {
  const names = [...Object.keys(groups), 'changed', ...contract.flags].join(', ');
  console.error(`未知门禁 ${unknown.map((f) => `--gate-${f}`).join(', ')}；可用：${names}`);
  process.exit(2);
}
const missingContracts = flags.filter((flag) => !contract.conclusions?.[flag]?.line);
if (missingContracts.length) {
  console.error(`门禁未声明结论行（contract.conclusions）：${missingContracts.join(', ')}`);
  process.exit(2);
}
if (process.env.GATE_DRY === '1') {
  console.log(flags.join(' '));
  process.exit(0);
}
const EXTRA_ARGS = {
  pack: [`--gate-fixture=${resolve(repoRoot, 'packs/test-pixel')}`],
  env: [
    `--gate-fixture=${resolve(repoRoot, 'packs/test-pixel')}`,
    `--gate-env-fixture=${resolve(repoRoot, 'packages/pet-core/fixtures/envs')}`,
  ],
  traits: [`--gate-traits-fixture=${resolve(repoRoot, 'packages/pet-core/fixtures/trait-packs')}`],
  'skin-hotswap': [
    `--gate-persona-fixture=${resolve(repoRoot, 'packages/pet-core/fixtures/persona-pack')}`,
  ],
  persona: [
    `--gate-persona-fixture=${resolve(repoRoot, 'packages/pet-core/fixtures/persona-pack')}`,
    `--gate-fallback-pack=${resolve(repoRoot, 'packages/pet-core/fixtures/trait-packs/low')}`,
  ],
  plugins: [
    `--gate-plugin-fixture=${resolve(repoRoot, 'packages/pet-plugins/fixtures/plugins')}`,
    `--gate-plugin-example=${resolve(repoRoot, 'plugins/examples')}`,
  ],
  interactions: [`--gate-fixture=${resolve(repoRoot, 'packs/test-pixel')}`],
  bubble: ['--js-flags=--expose-gc'],
  extensions: [
    `--gate-extensions-fixture=${resolve(repoRoot, 'tools/gates/fixtures/extensions')}`,
  ],
};

const app = fileURLToPath(new URL(contract.app, contractUrl));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // 开发壳残留会让 Electron 以纯 Node 模式启动
// 门禁实现留在仓库、不随 .app 交付；宿主仅在验收运行时按这个变量加载它。
env.PET_GATE_ROOT = resolve(repoRoot, 'apps/desktop/gates');

// 沙箱/死循环类断言如果回归，主进程可能整块卡死；没有超时会把 CI 永久挂起。
// 这里只做兜底：正常门禁远早于上限退出，超时一律按 FAIL 处理。
const TIMEOUTS = {
  plugins: 120000,
  'plugin-dev': 150000,
  'plugin-settings': 120000,
  interactions: 90000,
  drives: 120000,
  loop: 150000,
  onboard: 90000,
  memory: 90000,
  kernel: 30000,
  'weather-fx': 90000,
  telemetry: 120000,
  'pet-drive': 120000,
  chat: 150000,
  'skin-hotswap': 150000,
  assistant: 180000,
  companion: 120000,
  'bot-contrib': 120000,
  'plugin-author': 120000,
  b1: 150000,
  'b1-admin': 150000,
  'b1-tail': 150000,
  w3: 150000,
  bubble: 150000,
};

let failed = 0;
const durations = [];
const startedAt = Date.now();
for (const flag of flags) {
  const gateStarted = Date.now();
  console.log(`\n=== --gate-${flag} ===`);
  // 开发门禁会改写 main.js 验证热重载，必须在临时目录里跑，不能污染仓库夹具。
  let extra = EXTRA_ARGS[flag] || [];
  let devTmp = null;
  if (flag === 'plugin-dev') {
    devTmp = mkdtempSync(join(tmpdir(), 'xpet-dev-plugin-'));
    cpSync(resolve(repoRoot, 'packages/pet-plugins/fixtures/plugins/dev-plugin'), devTmp, { recursive: true });
    extra = [`--gate-plugin-dev=${devTmp}`];
  }
  const r = spawnSync(app, [`--gate-${flag}`, ...extra, ...contract.args], {
    encoding: 'utf8',
    env,
    maxBuffer: 32 * 1024 * 1024,
    timeout: TIMEOUTS[flag] ?? 180000,
    // 主进程若卡在 WASM 死循环里，SIGTERM 的 JS 处理器永远轮不到；必须硬杀。
    killSignal: 'SIGKILL',
  });
  if (devTmp) {
    rmSync(devTmp, { recursive: true, force: true });
    devTmp = null;
  }
  if (r.error && r.error.code === 'ETIMEDOUT') {
    console.log(`[gate-run] ${flag} TIMEOUT`);
  }
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const lines = out.split('\n').filter((l) => /GATE|FAIL|叫回来|walk ramp|dash v=/.test(l));
  for (const line of lines.slice(-12)) console.log(line);
  const hasFail = /\bFAIL\b/.test(out);
  // 结论行由契约驱动：声明了就必须出现，缺了就是没跑完。
  const conclusion = contract.conclusions?.[flag];
  const missingConclusion = !conclusion?.line?.trim() || !new RegExp(conclusion.line).test(out);
  const conclusionPass = !!(conclusion?.pass?.trim() && new RegExp(conclusion.pass).test(out));
  // 插件门禁故意制造超时/OOM runtime，宿主用 SIGKILL 保证不留僵尸进程；
  // 面板窗口存在时 Electron 原生退出也可能卡在 process.exit，宿主会挂看门狗硬杀。
  // 只要结论行明确 PASS，SIGKILL 视为正常收尾；没有结论行的门禁仍按超时失败。
  const killedAfterPass = r.signal === 'SIGKILL' && conclusionPass;
  const ok = (r.status === 0 || killedAfterPass) && !hasFail && !missingConclusion;
  console.log(`[gate-run] ${flag} ${ok ? 'PASS' : 'FAIL'} exit=${r.status}`);
  durations.push([flag, Date.now() - gateStarted]);
  if (!ok) failed += 1;
  // 项间短暂停顿：连续启动/销毁透明置顶窗后，WindowServer / LaunchServices 的回收
  // 有时慢于下一次启动，插件类门禁会因内部等待过期而假超时。这里只让系统喘口气，
  // 不放宽任何断言或超时阈值。开发期可用 GATE_PAUSE_MS=600 临时缩短。
  const pauseMs = Number(process.env.GATE_PAUSE_MS ?? 1200);
  if (pauseMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
}

const totalMs = Date.now() - startedAt;
const slowest = [...durations].sort((a, b) => b[1] - a[1]).slice(0, 5)
  .map(([flag, ms]) => `${flag} ${(ms / 1000).toFixed(1)}s`).join(', ');
console.log(`[gate-run] 最慢：${slowest || '-'}`);
console.log(`[gate-run] 总耗时 ${(totalMs / 1000).toFixed(1)}s`);
console.log(`\n[gate-run] ${flags.length - failed}/${flags.length} 门禁通过`);
process.exit(failed ? 1 : 0);

}
