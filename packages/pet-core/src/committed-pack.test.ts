// 分工：本测试用冻结的 v20 参考配置锁生成语义（toStrictEqual 不抓 pack.json 的空白/格式漂移）；
// `pnpm pack:gen:check` 才构建 dist 后与 live config 逐字节比对，锁字节与实时漂移。
// CLI 的 PASS/FAIL 由 `pnpm pack:gen:check` 在 Phase A 收尾/CI 验证，不放进 `pnpm test`，避免测试写 dist。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCapricornPack, languagesFromPersonaNames } from './gen-pack.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const hasSource = existsSync(resolve(root, 'packs/capricorn/source'));

function listFiles(base: string): string[] {
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(base.length + 1))
    .sort();
}

describe('committed capricorn 包不漂移', () => {
  it.skipIf(!hasSource)('buildCapricornPack(reference) 与 packs/capricorn/pack.json 深度相等', () => {
    const reference = JSON.parse(
      readFileSync(resolve(here, '../fixtures/capricorn-reference.v20.json'), 'utf8'),
    );
    const committed = JSON.parse(
      readFileSync(resolve(root, 'packs/capricorn/pack.json'), 'utf8'),
    );
    const languages = languagesFromPersonaNames(
      listFiles(resolve(root, 'packs/capricorn/source/bubbles')),
      reference.language,
    );
    expect(buildCapricornPack(reference, languages)).toStrictEqual(committed);
  });

  it('build 不修改参考配置', () => {
    // fixture 没有自带 sha 记录，退而锁定「生成是纯函数、不改输入」。
    const reference = JSON.parse(
      readFileSync(resolve(here, '../fixtures/capricorn-reference.v20.json'), 'utf8'),
    );
    const before = structuredClone(reference);
    buildCapricornPack(reference);
    expect(reference).toStrictEqual(before);
  });

  it.skipIf(!hasSource)('persona 与 assets/bubbles 逐字节一致', () => {
    const src = resolve(root, 'packs/capricorn/source/bubbles');
    const dst = resolve(root, 'packs/capricorn/persona');
    const names = listFiles(src);
    expect(listFiles(dst)).toEqual(names);
    for (const name of names) {
      expect(readFileSync(join(dst, name))).toEqual(readFileSync(join(src, name)));
    }
  });
});
