#!/usr/bin/env node
// check-disclosure.mjs — 防止内部工作流、本机路径和私有协作用语进入本仓库。
//
// 模式：
//   node tools/security/check-disclosure.mjs              检查当前工作区中的已跟踪文本
//   node tools/security/check-disclosure.mjs --rev REV   检查 REV 的目录树
//   node tools/security/check-disclosure.mjs --history REV  检查 REV 可达历史中的所有提交
//
// 命中时只报告规则名与位置，不回显命中的原文，避免把泄漏内容再次写进日志。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// 构造规则文本时拆开敏感词，避免这个检查器在扫描自身时命中自己。
export const DISCLOSURE_TERMS = [
  { name: '内部仓库名称', term: ['open-capripet', 'private'].join('-'), caseInsensitive: true },
  { name: '历史仓库名称', term: ['open-capripet', 'leaked'].join('-'), caseInsensitive: true },
  { name: '内部协作称谓', term: String.fromCharCode(0x79c1, 0x4ed3) },
  { name: '内部协作称谓', term: String.fromCharCode(0x516c, 0x5f00, 0x4ed3) },
  { name: '本机工作目录名', term: ['work', 'knowledge'].join('/'), caseInsensitive: true },
  { name: '内部资料称谓', term: String.fromCharCode(0x672c, 0x5730, 0x77e5, 0x8bc6, 0x5e93) },
  { name: '个人路径', term: ['/Users/', 'zeng'].join(''), caseInsensitive: true },
];

export function scanText(text) {
  const found = [];
  const normalized = text.toLowerCase();
  for (const rule of DISCLOSURE_TERMS) {
    const needle = rule.caseInsensitive ? rule.term.toLowerCase() : rule.term;
    const haystack = rule.caseInsensitive ? normalized : text;
    let from = 0;
    while (haystack.length) {
      const index = haystack.indexOf(needle, from);
      if (index === -1) break;
      found.push({ rule: rule.name, line: text.slice(0, index).split('\n').length });
      from = index + needle.length;
    }
  }
  return found.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

function git(args) {
  return spawnSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
}

function readFile(rev, file) {
  const result = git(['show', `${rev}:${file}`]);
  if (result.status !== 0) return null;
  return result.stdout;
}

function readWorkingTree(file) {
  try {
    return readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return null;
  }
}

function scanPaths(paths, read) {
  const problems = [];
  for (const file of paths) {
    const text = read(file);
    if (text == null || text.includes('\0')) continue;
    for (const hit of scanText(text)) problems.push(`${file}:${hit.line}: ${hit.rule}`);
  }
  return problems;
}

function workingTreePaths() {
  const result = git(['ls-files', '-z']);
  if (result.status !== 0) throw new Error('无法读取 git ls-files');
  return result.stdout.split('\0').filter(Boolean);
}

function treePaths(rev) {
  const result = git(['ls-tree', '-r', '-z', '--name-only', rev]);
  if (result.status !== 0) throw new Error(`无法读取 ${rev} 的目录树`);
  return result.stdout.split('\0').filter(Boolean);
}

function historyProblems(rev) {
  const commits = git(['rev-list', rev]);
  if (commits.status !== 0) throw new Error(`无法读取 ${rev} 的历史`);
  const problems = [];
  // 用 git grep 扫描每个历史树的文本内容；-I 会跳过二进制文件。
  for (const commit of commits.stdout.split('\n').filter(Boolean)) {
    for (const rule of DISCLOSURE_TERMS) {
      const result = git(['grep', '-I', '-n', '-i', '-F', '-e', rule.term, commit, '--']);
      if (result.status !== 0) continue;
      for (const line of result.stdout.split('\n').filter(Boolean)) {
        const first = line.indexOf(':');
        const rest = line.slice(first + 1);
        const second = rest.indexOf(':');
        const file = rest.slice(0, second);
        const lineno = rest.slice(second + 1).split(':')[0];
        problems.push(`${commit.slice(0, 12)} ${file}:${lineno}: ${rule.name}`);
      }
    }
  }
  return problems;
}

function parseArgs(argv) {
  if (argv.length === 0) return { mode: 'index' };
  if (argv.length === 1 && argv[0] === '--if-public') return { mode: 'index', ifPublic: true };
  if (argv.length === 2 && (argv[0] === '--rev' || argv[0] === '--history')) {
    return { mode: argv[0].slice(2), rev: argv[1] };
  }
  return null;
}

function isPublicRepository() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY === 'sokis/open-capripet';
  const remote = git(['remote', 'get-url', 'origin']);
  if (remote.status !== 0) return false;
  return /github\.com[:/]sokis\/open-capripet(?:\.git)?$/.test(remote.stdout.trim());
}

function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed) {
    console.error('用法：check-disclosure.mjs [--rev REV | --history REV]');
    process.exit(2);
  }

  if (parsed.ifPublic && !isPublicRepository()) {
    console.log('[disclosure] SKIP（此检查只在本仓库启用）');
    return;
  }

  let problems;
  let scope;
  try {
    if (parsed.mode === 'history') {
      problems = historyProblems(parsed.rev);
      scope = `history ${parsed.rev}`;
    } else if (parsed.mode === 'rev') {
      const paths = treePaths(parsed.rev);
      problems = scanPaths(paths, (file) => readFile(parsed.rev, file));
      scope = `rev ${parsed.rev}，${paths.length} 个路径`;
    } else {
      const paths = workingTreePaths();
      problems = scanPaths(paths, readWorkingTree);
      scope = `index，${paths.length} 个路径`;
    }
  } catch (error) {
    console.error(`[disclosure] ${error.message}`);
    process.exit(2);
  }

  if (problems.length > 0) {
    console.error(`[disclosure] BLOCK（${scope}，命中 ${problems.length} 条）`);
    for (const problem of [...new Set(problems)].slice(0, 80)) console.error(`  - ${problem}`);
    console.error('[disclosure] 删除或改写命中项后再提交；不要用跳过 hook、重写文件或只删当前文件来规避。');
    process.exit(1);
  }
  console.log(`[disclosure] PASS（${scope}）`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
