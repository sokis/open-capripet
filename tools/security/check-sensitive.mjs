#!/usr/bin/env node
// check-sensitive.mjs — 防止凭据、私钥、环境文件和 source map 进入仓库。
// 只扫描 git 跟踪的文件（含工作区当前内容）；命中时只报告类型与位置，不回显原文。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const res = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (res.status !== 0) {
  console.error('[security] 无法读取 git ls-files（需在仓库内运行）');
  process.exit(1);
}
const files = res.stdout.split('\0').filter(Boolean);
const problems = [];

const ENV_TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template)$/i;
const FILE_RULES = [
  [/\.map$/i, 'source map 是构建产物，会暴露源码；请删除并加入 .gitignore'],
  [/\.(?:pem|key|p12|pfx|jks|keystore|crt|cer|der|ppk)$/i, '证书/私钥文件不应入库'],
  [/(?:^|\/)(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i, 'SSH 密钥不应入库'],
  [/(?:^|\/)\.DS_Store$/i, 'macOS 元数据文件不应入库'],
];
for (const f of files) {
  if (!ENV_TEMPLATE.test(f) && /(?:^|\/)\.env(?:\.|$)/i.test(f)) {
    problems.push(`${f}: 环境变量文件可能含密钥；可提交 .env.example 模板`);
  }
  for (const [re, msg] of FILE_RULES) if (re.test(f)) problems.push(`${f}: ${msg}`);
}

// 高信号模式：宁可少报，也不要把测试夹具里的普通字符串当密钥。
const SECRET_RULES = [
  ['私钥', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
  ['AI provider API key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/g],
  ['支付服务密钥', /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g],
  ['npm auth token', /(?:^|\n)\s*(?:\/\/[^\s:]+:)?_authToken\s*=\s*[^\s#]{10,}/g],
  ['URL 内嵌凭据', /https?:\/\/[^/\s:@]+:[^/\s@]+@/g],
  ['Bearer token', /Authorization['"]?\s*[:=]\s*['"]?Bearer\s+[A-Za-z0-9._-]{24,}/gi],
];

for (const f of files) {
  let buf;
  try { buf = readFileSync(join(ROOT, f)); } catch { continue; }
  if (buf.includes(0)) continue; // 二进制
  const text = buf.toString('utf8');
  for (const [name, re] of SECRET_RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      // 三个文档/测试用示例 URL 里的占位凭据（user:pass）不是真实密钥。
      if (name === 'URL 内嵌凭据' && /user:pass@/.test(m[0])) continue;
      const line = text.slice(0, m.index).split('\n').length;
      problems.push(`${f}:${line}: 疑似${name}`);
      if (problems.length > 50) break;
    }
  }
}

if (problems.length) {
  console.error('[security] 疑似敏感信息，拒绝通过：');
  for (const p of [...new Set(problems)].slice(0, 80)) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`[security] PASS（${files.length} 个跟踪文件：无 source map / 凭据文件命中）`);
