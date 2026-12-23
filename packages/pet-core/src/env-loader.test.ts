import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRuntimeConfig, type EnvManifest } from '@xpet/pet-spec';
import { loadPack } from './loader.ts';
import { filterEnvs, loadEnvsFrom } from './env-loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pack = loadPack(resolve(here, '../../../packs/test-pixel'), { requireSprites: true }).manifest;

const roots: string[] = [];

function rootWith(envs: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'xpet-envs-'));
  roots.push(root);
  for (const [name, value] of Object.entries(envs)) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'env.json'), JSON.stringify(value));
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const validEnv = {
  specVersion: 1,
  id: 'low-fps',
  name: '低帧',
  priority: 10,
  when: { weather: ['rain'] },
  override: { animations: { idle: { fps: 3 } } },
};

describe('loadEnvsFrom', () => {
  it('加载合法情境', () => {
    const r = loadEnvsFrom([rootWith({ 'low-fps': validEnv })], pack);
    expect(r.issues).toEqual([]);
    expect(r.envs.map((e) => e.env.id)).toEqual(['low-fps']);
  });

  it('允许覆盖由运行时默认层提供的 behavior', () => {
    const aware = { ...validEnv, id: 'aware', override: { behaviors: { aware: { sampleMs: 120 } } } };
    const r = loadEnvsFrom([rootWith({ aware })], pack);
    expect(r.issues).toEqual([]);
    expect(r.envs.map((e) => e.env.id)).toEqual(['aware']);
    const cfg = buildRuntimeConfig(pack, r.envs.map((e) => e.env));
    expect((cfg.behaviors as { aware: { sampleMs: number } }).aware.sampleMs).toBe(120);
  });

  it('跳过状态不在包内的情境', () => {
    const bad = { ...validEnv, id: 'bad', override: { animations: { dash: { fps: 3 } } } };
    const r = loadEnvsFrom([rootWith({ bad })], pack);
    expect(r.envs).toEqual([]);
    expect(r.issues).toContainEqual(
      expect.objectContaining({ path: 'bad/override.animations.dash', code: 'E_ENV_STATE' }),
    );
  });

  it('跳过 id 与目录名不一致的情境', () => {
    const r = loadEnvsFrom([rootWith({ other: validEnv })], pack);
    expect(r.envs).toEqual([]);
    expect(r.issues.some((i) => i.code === 'E_ENV_ID')).toBe(true);
  });

  it('重复 id 保留先加载者', () => {
    const a = rootWith({ 'low-fps': validEnv });
    const b = rootWith({ 'low-fps': { ...validEnv, name: '重复' } });
    const r = loadEnvsFrom([a, b], pack);
    expect(r.envs).toHaveLength(1);
    expect(r.envs[0]!.env.name).toBe('低帧');
    expect(r.envs[0]!.dir).toBe(join(a, 'low-fps'));
    expect(r.issues.some((i) => i.code === 'E_ENV_DUP')).toBe(true);
  });
});

describe('filterEnvs', () => {
  const envs = [validEnv, { ...validEnv, id: 'other' }] as unknown as EnvManifest[];
  it('disabled 与 manualEnv', () => {
    expect(filterEnvs(envs, { disabled: ['other'] }).map((e) => e.id)).toEqual(['low-fps']);
    expect(filterEnvs(envs, { manualEnv: 'other' }).map((e) => e.id)).toEqual(['other']);
  });
  it('disabled 优先于 manualEnv', () => {
    expect(filterEnvs(envs, { disabled: ['other'], manualEnv: 'other' })).toEqual([]);
  });
});
