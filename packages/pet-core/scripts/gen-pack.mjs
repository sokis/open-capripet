import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = resolve(root, 'packs/capricorn');
const configRel = 'apps/desktop/runtime/src/renderer/config.json';
const packRel = 'packs/capricorn/pack.json';
const personaSrc = resolve(root, 'packs/capricorn/source/bubbles');
const personaDir = resolve(outDir, 'persona');

function fail(message) {
  console.error(`[pack:gen] FAIL ${message}`);
  process.exit(1);
}

function readText(abs, rel) {
  try {
    return readFileSync(abs, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      const hint = rel.endsWith('pack.json') ? '，请先运行 pnpm pack:gen' : '';
      fail(`无法读取 ${rel}：文件不存在${hint}`);
    }
    fail(`无法读取 ${rel}：${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseJsonText(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label} JSON 无效`);
  }
}

function listFiles(base) {
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(base.length + 1))
    .sort();
}

function personaMatches() {
  try {
    const srcNames = listFiles(personaSrc);
    const dstNames = listFiles(personaDir);
    if (srcNames.join('\0') !== dstNames.join('\0')) return false;
    return srcNames.every(
      (name) => readFileSync(join(personaSrc, name)).equals(readFileSync(join(personaDir, name))),
    );
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      fail('无法读取 persona 目录：文件不存在，请先运行 pnpm pack:gen');
    }
    fail(`无法读取 persona 目录：${error instanceof Error ? error.message : String(error)}`);
  }
}

function main() {
  const dist = resolve(here, '../dist/pet-core.cjs');
  if (!existsSync(dist)) {
    fail('缺少构建产物 dist/pet-core.cjs，请先运行 pnpm core:build');
  }
  if (process.argv.includes('--check') && !existsSync(personaSrc)) {
    console.log('[pack:gen] SKIP 公开快照不含 packs/capricorn/source/bubbles；无法验证生成源，pack:check 仍会验证发布包');
    return;
  }
  let buildCapricornPack;
  let languagesFromPersonaNames;
  let validatePersonaFiles;
  try {
    ({ buildCapricornPack, languagesFromPersonaNames, validatePersonaFiles } = require(dist));
  } catch (error) {
    fail(`无法加载 dist/pet-core.cjs：${error instanceof Error ? error.message : String(error)}`);
  }

  const config = parseJsonText(readText(resolve(root, configRel), configRel), 'config.json');
  const personaNames = listFiles(personaSrc);
  const languages = languagesFromPersonaNames(personaNames, config.language);
  let pack;
  try {
    pack = buildCapricornPack(config, languages);
  } catch (error) {
    if (error && Array.isArray(error.issues)) {
      const lines = error.issues.map((entry) => `[${entry.code}] ${entry.path || '<root>'}: ${entry.message}`);
      fail(`config.json 无法生成 pack.json：\n${lines.join('\n')}`);
    }
    fail(`config.json 无法生成 pack.json：${error instanceof Error ? error.message : String(error)}`);
  }
  // 声明即承诺完整：宁可生成失败，也不写出运行时必然被 loader 拒绝的包。
  const personaIssues = validatePersonaFiles(
    pack.persona,
    Object.keys(pack.animations),
    personaNames.map((name) => `${pack.persona.dir}/${name}`),
  );
  if (personaIssues.length) {
    const lines = personaIssues.map((entry) => `[${entry.code}] ${entry.path}: ${entry.message}`);
    fail(`persona 源目录不满足语言完整性：\n${lines.join('\n')}`);
  }
  const outJson = `${JSON.stringify(pack, null, 2)}\n`;

  if (process.argv.includes('--check')) {
    const current = readText(resolve(outDir, 'pack.json'), packRel);
    parseJsonText(current, 'pack.json');
    if (current !== outJson) {
      fail(
        'packs/capricorn/pack.json 与 config 不一致；请重跑 pnpm pack:gen（git diff -- packs/capricorn/pack.json 可查看差异）',
      );
    }
    if (!personaMatches()) {
      fail('packs/capricorn/persona 与 packs/capricorn/source/bubbles 不一致，请重跑 pnpm pack:gen');
    }
    console.log('[pack:gen] PASS 已是最新');
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const tmpPersona = resolve(outDir, '.persona.tmp');
  rmSync(tmpPersona, { recursive: true, force: true });
  try {
    cpSync(personaSrc, tmpPersona, { recursive: true });
    rmSync(personaDir, { recursive: true, force: true });
    renameSync(tmpPersona, personaDir);
    writeFileSync(resolve(outDir, 'pack.json'), outJson);
  } finally {
    rmSync(tmpPersona, { recursive: true, force: true });
  }

  console.log(`[pack:gen] ${Object.keys(pack.animations).length} states -> ${outDir}`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
