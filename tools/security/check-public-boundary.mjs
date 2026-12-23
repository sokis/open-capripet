#!/usr/bin/env node
// check-public-boundary.mjs — 防止未公开内容进入本仓库。
//
// 模式：
//   node tools/security/check-public-boundary.mjs            检查当前 index 中的路径
//   node tools/security/check-public-boundary.mjs --rev REV  检查 REV 的目录树
//   node tools/security/check-public-boundary.mjs --history REV  检查 REV 可达历史里的所有路径
//
// 该脚本不读文件内容；它只认路径边界。凭据等由 check-sensitive.mjs 另行守门。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const DEFAULT_POLICY = resolve(HERE, 'public-boundary.json');

export function globToRegExp(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i += 1;
        if (pattern[i + 1] === '/') {
          i += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

export function loadPolicy(file = DEFAULT_POLICY) {
  const policy = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(policy.allow) || !Array.isArray(policy.deny)) {
    throw new Error('public-boundary.json 缺少 allow / deny 数组');
  }
  const toRules = (rules, fallbackReason) => (rules || [])
    .map((p) => (typeof p === 'string' ? { pattern: p, reason: fallbackReason } : p))
    .map((r) => ({ ...r, re: globToRegExp(r.pattern) }));
  return {
    ...policy,
    allowRules: toRules(policy.allow, '未在公开白名单'),
    denyRules: toRules(policy.deny, '命中禁止路径'),
  };
}

export function classifyPaths(paths, policy) {
  const violations = [];
  for (const path of new Set(paths)) {
    const denied = policy.denyRules.find((r) => r.re.test(path));
    if (denied) {
      violations.push({ path, kind: 'denied', pattern: denied.pattern, reason: denied.reason });
      continue;
    }
    if (!policy.allowRules.some((r) => r.re.test(path))) {
      violations.push({ path, kind: 'not-allowed', pattern: null, reason: '不在公开允许路径内' });
    }
  }
  return violations.sort((a, b) => a.path.localeCompare(b.path));
}

function runGit(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd || process.cwd(),
    encoding: options.encoding === 'buffer' ? undefined : 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = String(result.stderr || '').trim();
    throw new Error(`git ${args.join(' ')} 失败${detail ? `：${detail}` : ''}`);
  }
  return result.stdout;
}

function splitNul(text) {
  return text.split('\0').map((x) => x.trim()).filter(Boolean);
}

function gitRoot() {
  return runGit(['rev-parse', '--show-toplevel']).trim();
}

function pathsFromIndex() {
  return splitNul(runGit(['ls-files', '-z']));
}

function pathsFromTree(rev) {
  return splitNul(runGit(['ls-tree', '-r', '-z', '--name-only', rev]));
}

// git log --name-only 会列出每个 commit 触及的路径；root commit 的全部路径也在其中。
// 因此「当前树干净但历史里曾经有过」的情况同样会被拦下。
function pathsFromHistory(rev) {
  return splitNul(runGit(['log', '-z', '--pretty=format:', '--name-only', '--no-renames', rev]));
}

function usage() {
  console.error('用法：check-public-boundary.mjs [--rev <rev> | --history <rev>]');
  process.exit(2);
}

function main(argv) {
  let mode = 'index';
  let rev = null;
  if (argv.length === 0) {
    // 默认读取 index。
  } else if (argv.length === 2 && (argv[0] === '--rev' || argv[0] === '--history')) {
    mode = argv[0].slice(2);
    rev = argv[1];
  } else {
    usage();
  }

  const policy = loadPolicy();
  let root;
  let paths;
  try {
    root = gitRoot();
    paths = mode === 'index' ? pathsFromIndex()
      : mode === 'rev' ? pathsFromTree(rev)
      : pathsFromHistory(rev);
  } catch (error) {
    console.error(`[public-boundary] ${error.message}`);
    process.exit(2);
  }

  const violations = classifyPaths(paths, policy);
  if (violations.length > 0) {
    console.error(`[public-boundary] BLOCK（${mode}${rev ? ` ${rev}` : ''}，扫描 ${new Set(paths).size} 个路径，命中 ${violations.length} 个）`);
    for (const v of violations.slice(0, 40)) {
      console.error(`  - ${v.path}${v.pattern ? `  [${v.pattern}]` : ''}：${v.reason}`);
    }
    if (violations.length > 40) console.error(`  ... 其余 ${violations.length - 40} 项省略`);
    console.error('[public-boundary] 内容边界拒绝推送。不要只 git rm：已进历史的路径仍算泄露，请从干净快照重建历史。');
    process.exit(1);
  }
  console.log(`[public-boundary] PASS（${mode}${rev ? ` ${rev}` : ''}，${new Set(paths).size} 个路径）`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}

export { runGit, gitRoot };
