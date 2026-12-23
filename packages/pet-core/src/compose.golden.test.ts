/**
 * 金标准测试：compose(capricorn) 与 v20 冻结参考深度等价。
 *
 * `capricorn-reference.v20.json` 是 apps/desktop/runtime 运行时 config.json 的 v20 冻结只读快照，
 * 永不重新生成；任何差异都必须来自实现或 pack 的变化，而不是参考被刷新。
 *
 * 升级到 v21 的步骤：
 * 1. 新增 `capricorn-reference.v21.json`（保留 v20 文件不动）；
 * 2. 更新本文件、gen-pack.test.ts 与 committed-pack.test.ts 的 fixture 引用及 sha256 断言；
 * 3. 运行 `pnpm pack:gen` 重新生成 `packs/capricorn/pack.json`；
 * 4. 同步本文件 describe 文案中的版本号。
 *
 * v19 → v20：只有 behaviors.motion 的可感运动参数（accelPx/brakePx/turnMs）变化，
 * 目的是让起步/掉头有惯性；其余字段逐字未动。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { buildRuntimeConfig, validatePack, type PackManifest } from '@xpet/pet-spec';

const root = new URL('../../..', import.meta.url);

const referenceUrl = new URL('../fixtures/capricorn-reference.v20.json', import.meta.url);
if (!existsSync(referenceUrl)) {
  throw new Error('缺少 packages/pet-core/fixtures/capricorn-reference.v20.json（v20 冻结快照，请勿重新生成）');
}
const reference = JSON.parse(readFileSync(referenceUrl, 'utf8'));

const packUrl = new URL('packs/capricorn/pack.json', root);
if (!existsSync(packUrl)) {
  throw new Error('缺少 packs/capricorn/pack.json，请先运行 pnpm pack:gen');
}
const pack = JSON.parse(readFileSync(packUrl, 'utf8')) as PackManifest;

function stripAdditive(config: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(config);
  const behaviors = copy.behaviors as Record<string, unknown> | undefined;
  if (behaviors) {
    delete behaviors.interactions;
    // drives 是 S2 新增的 additive 默认值；v20 参考里没有它。
    delete behaviors.drives;
    // 行走动画时间下限是 S2 之后的 additive 默认值；v20 参考里没有它。
    const swim = behaviors.swim as Record<string, unknown> | undefined;
    if (swim) delete swim.minFps;
  }
  // 动作目录是 S1 新增的 additive 字段；v20 参考里没有它。
  delete copy.actions;
  // 可热更新键清单是新增的 additive 字段；v20 参考里没有它。
  delete copy.patchableKeys;
  // Agent 语义状态回退表是可选状态的 additive 字段；v20 参考里没有它。
  delete copy.stateFallbacks;
  return copy;
}

describe('golden: capricorn pack -> v20 runtime config', () => {
  it('equals the frozen reference except for additive clickReactions', () => {
    const actual = buildRuntimeConfig(pack);
    expect(stripAdditive(actual as unknown as Record<string, unknown>)).toStrictEqual(reference);
    const behaviors = actual.behaviors as unknown as {
      interactions: { clickReactions: string[] };
    };
    expect(Object.keys(behaviors.interactions)).toEqual(['clickReactions']);
    expect(behaviors.interactions.clickReactions).toEqual([
      'cheer', 'look_left', 'rise', 'interact', 'crouch', 'land', 'greet',
    ]);
  });

  it('removes role and sheet from runtime animations', () => {
    const actual = buildRuntimeConfig(pack);
    for (const animation of Object.values(actual.animations)) {
      expect('role' in animation).toBe(false);
      expect('sheet' in animation).toBe(false);
    }
  });

  it('keeps the committed pack valid', () => {
    const result = validatePack(pack);
    expect(result.ok, result.ok ? '' : JSON.stringify(result.issues)).toBe(true);
  });
});
