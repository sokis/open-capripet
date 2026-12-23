import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PackSpecError, type Issue } from '@xpet/pet-spec';
import { loadPack } from './loader.ts';
import { loadSkin, sheetSource } from './skin.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, '../../../packs/test-pixel');

function issuesOf(fn: () => unknown): Issue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof PackSpecError) return error.issues;
    throw error;
  }
  throw new Error('预期抛出 PackSpecError');
}

const hasIssue = (issues: readonly Issue[], path: string, code: string): boolean =>
  issues.some((i) => i.path === path && i.code === code);

/** 复制夹具到临时目录；调用方负责在 finally 中 rmSync 清理。 */
function copyFixture(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

describe('皮肤加载与有效素材源', () => {
  it('部分覆盖：只换 idle，其余回退基础包', () => {
    const base = loadPack(FIXTURE, { requireSprites: true });
    const skin = loadSkin(base, 'alt');
    expect(Object.keys(skin.sprites.sheets)).toEqual(['idle']);
    expect(Object.keys(skin.merged.sheets).sort()).toEqual(['drag', 'drop', 'idle', 'walk']);
    expect(skin.merged.states.idle!.frames).toBe(3);
    expect(skin.merged.states.walk!.frames).toBe(2);
    expect(skin.merged.source).toBeUndefined();
    expect(sheetSource(base, skin, 'idle')).toEqual({
      root: skin.dir,
      rel: 'sprites/idle.png',
    });
    expect(sheetSource(base, skin, 'walk')).toEqual({
      root: base.root,
      rel: 'sprites/walk.png',
    });
  });

  it('skin.json 的 id 与目录名不一致时拒绝', () => {
    const dir = copyFixture('xpet-skin-id-');
    try {
      const sf = join(dir, 'skins', 'alt', 'skin.json');
      const raw = JSON.parse(readFileSync(sf, 'utf8'));
      raw.id = 'other';
      writeFileSync(sf, JSON.stringify(raw));
      const base = loadPack(dir, { requireSprites: true });
      const issues = issuesOf(() => loadSkin(base, 'alt'));
      expect(hasIssue(issues, 'skin.id', 'E_SKIN_ID')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('皮肤 roles 与基础包不一致时拒绝', () => {
    const dir = copyFixture('xpet-skin-roles-');
    try {
      const mf = join(dir, 'skins', 'alt', 'sprites', 'manifest.json');
      const raw = JSON.parse(readFileSync(mf, 'utf8'));
      raw.roles.move = 'idle';
      writeFileSync(mf, JSON.stringify(raw));
      const base = loadPack(dir, { requireSprites: true });
      const issues = issuesOf(() => loadSkin(base, 'alt'));
      expect(hasIssue(issues, 'roles.move', 'E_SKIN_ROLE')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('皮肤改动画语义（fps）时拒绝', () => {
    const dir = copyFixture('xpet-skin-meta-');
    try {
      const mf = join(dir, 'skins', 'alt', 'sprites', 'manifest.json');
      const raw = JSON.parse(readFileSync(mf, 'utf8'));
      raw.states.idle.fps = 99;
      writeFileSync(mf, JSON.stringify(raw));
      const base = loadPack(dir, { requireSprites: true });
      const issues = issuesOf(() => loadSkin(base, 'alt'));
      expect(hasIssue(issues, 'states.idle.fps', 'E_SKIN_META')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('皮肤 sheet 伪装成 PNG 时拒绝', () => {
    const dir = copyFixture('xpet-skin-png-');
    try {
      writeFileSync(join(dir, 'skins', 'alt', 'sprites', 'idle.png'), 'not png');
      const base = loadPack(dir, { requireSprites: true });
      const issues = issuesOf(() => loadSkin(base, 'alt'));
      expect(hasIssue(issues, 'sprites/idle.png', 'E_PNG')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('不存在的皮肤报 E_SKIN_NOT_FOUND', () => {
    const base = loadPack(FIXTURE, { requireSprites: true });
    const issues = issuesOf(() => loadSkin(base, 'does-not-exist'));
    expect(hasIssue(issues, 'skin', 'E_SKIN_NOT_FOUND')).toBe(true);
  });

  it('未知状态没有有效 sheet 时报 E_MISSING', () => {
    const base = loadPack(FIXTURE, { requireSprites: true });
    const skin = loadSkin(base, 'alt');
    const issues = issuesOf(() => sheetSource(base, skin, 'nope'));
    expect(hasIssue(issues, 'sprites.nope', 'E_MISSING')).toBe(true);
  });
});
