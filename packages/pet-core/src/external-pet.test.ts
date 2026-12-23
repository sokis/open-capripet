import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACK_ID_PATTERN } from '@xpet/pet-spec';
import { importExternalPack, isExternalPetDir } from './external-pet.ts';
import { loadPack } from './loader.ts';

function fakeWebpHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

function makeExternalDir(options: {
  version?: 1 | 2;
  id?: string;
  width?: number;
  height?: number;
  submission?: Record<string, unknown>;
} = {}): { dir: string; image: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'xpet-external-src-'));
  const version = options.version ?? 2;
  const width = options.width ?? 1536;
  const height = options.height ?? (version === 2 ? 2288 : 1872);
  const image = fakeWebpHeader(width, height);
  writeFileSync(join(dir, 'spritesheet.webp'), image);
  writeFileSync(join(dir, 'pet.json'), JSON.stringify({
    id: options.id ?? 'ace-taffy--legeling',
    displayName: '测试外部宠物',
    description: 'synthetic fixture',
    spriteVersionNumber: version,
    spritesheetPath: 'spritesheet.webp',
  }));
  if (options.submission) {
    writeFileSync(join(dir, 'submission.json'), JSON.stringify(options.submission));
  }
  return { dir, image };
}

function cleanup(...dirs: string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

describe('external pet importer', () => {
  it('识别外部宠物目录并导入成单图集原生包', () => {
    const source = makeExternalDir();
    const dest = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      expect(isExternalPetDir(source.dir)).toBe(true);
      const result = importExternalPack({ sourceDir: source.dir, destRoot: dest });
      expect(PACK_ID_PATTERN.test(result.id)).toBe(true);
      expect(result.name).toBe('测试外部宠物');
      expect(result.states).toEqual(expect.arrayContaining([
        'idle', 'walk', 'drag', 'drop', 'sleep', 'greet',
        'working', 'waiting', 'review', 'failed', 'look_left', 'look_right',
      ]));
      const loaded = loadPack(join(dest, result.id), { requireSprites: true });
      expect(loaded.manifest.animations.idle?.role).toBe('idle');
      expect(loaded.manifest.animations.walk?.role).toBe('move');
      expect(loaded.manifest.animations.working).toBeDefined();
      expect(loaded.sprites?.sheets.idle?.file).toBe('atlas.webp');
      expect(loaded.sprites?.sheets.idle?.asset).toBe('single-atlas:atlas.webp');
      expect(loaded.sprites?.frameSize).toEqual({ w: 192, h: 208 });

      const atlas = JSON.parse(readFileSync(join(dest, result.id, 'sprites', 'atlas.json'), 'utf8'));
      expect(atlas.atlas.width).toBe(1536);
      expect(atlas.atlas.height).toBe(2288);
      expect(atlas.atlas.frameSize).toEqual({ w: 192, h: 208 });
      expect(atlas.atlas.sha256).toBe(createHash('sha256').update(source.image).digest('hex'));
      expect(atlas.states.idle.frames).toBe(6);
      expect(atlas.states.walk.mirrorOnMove).toBe(true);
      expect(atlas.states.walk.facing).toBe('right');
      // 冲刺行是两遍 8 帧跑步循环；按 12fps 播（约 1.33s）才配得上真实步幅。
      expect(atlas.states.dash.fps).toBe(12);
      const walkFrames = atlas.frames.filter((f: { state: string }) => f.state === 'walk');
      expect(walkFrames[0]).toMatchObject({ x: 0, y: 208, w: 192, h: 208 });
      const lookLeft = atlas.frames.find((f: { state: string }) => f.state === 'look_left');
      expect(lookLeft).toMatchObject({ x: 768, y: 2080 });
      const lookRight = atlas.frames.find((f: { state: string }) => f.state === 'look_right');
      expect(lookRight).toMatchObject({ x: 768, y: 1872 });
      // 外部图集可以省略帧级 sha，但必须保留整图 sha 与来源。
      expect(atlas.frames[0].sha256).toBeUndefined();
      expect(atlas.source.type).toBe('external-pet');
      expect(atlas.source.sourceVersion).toBe(2);

      // v2 第 9/10 行的 16 向 look 帧：atlas.looks 与运行时 sprite manifest.looks 都带上，
      // 0°=正上、顺时针，行 9 列 0..7 = 0°..157.5°，行 10 列 0..7 = 180°..337.5°。
      expect(atlas.looks).toHaveLength(16);
      expect(atlas.looks.map((l: { angle: number }) => l.angle)).toEqual(
        Array.from({ length: 16 }, (_, i) => i * 22.5),
      );
      expect(atlas.looks[0]).toEqual({ angle: 0, x: 0, y: 1872, w: 192, h: 208 });
      expect(atlas.looks[4]).toEqual({ angle: 90, x: 768, y: 1872, w: 192, h: 208 });
      expect(atlas.looks[12]).toEqual({ angle: 270, x: 768, y: 2080, w: 192, h: 208 });
      expect(atlas.looks[15]).toEqual({ angle: 337.5, x: 1344, y: 2080, w: 192, h: 208 });
      const lookRects = atlas.looks.map(
        (l: { angle: number; x: number; y: number; w: number; h: number }) => ({
          angle: l.angle, x: l.x, y: l.y, w: l.w, h: l.h,
        }),
      );
      expect(loaded.sprites?.looks).toEqual({
        file: 'atlas.webp',
        asset: 'single-atlas:atlas.webp',
        frames: lookRects,
      });

      // 向左移动帧：外部宠物 running-left 行单独写进 atlas.walkLeft，运行时向左走优先使用。
      expect(atlas.walkLeft).toHaveLength(8);
      expect(atlas.walkLeft[0]).toEqual({ x: 0, y: 416, w: 192, h: 208 });
      expect(atlas.walkLeft[7]).toEqual({ x: 1344, y: 416, w: 192, h: 208 });
      const walkLeftRects = atlas.walkLeft.map(
        (f: { x: number; y: number; w: number; h: number }) => ({ x: f.x, y: f.y, w: f.w, h: f.h }),
      );
      expect(loaded.sprites?.walkLeft).toEqual({
        file: 'atlas.webp',
        asset: 'single-atlas:atlas.webp',
        frames: walkLeftRects,
      });
      // 外部宠物只有 8 帧跑步循环；导入时声明步态自校准，运行时按实际脚/腿跨度
      // 重算步幅与速度，避免沿用内置包步幅造成滑步。
      const packJson = JSON.parse(readFileSync(join(dest, result.id, 'pack.json'), 'utf8'));
      expect(packJson.behaviors).toEqual({ swim: { autoStride: true, minFps: 4 } });

      // 逐帧时长：时间驱动状态拿到对应行的真实时长，fps 仍是平均 fps（旧运行时回退）。
      const expectedDurations: Record<string, number[]> = {
        idle: [280, 110, 110, 140, 140, 320],
        greet: [140, 140, 140, 280],
        drop: [140, 140, 140, 140, 280],
        cheer: [140, 140, 140, 140, 280],
        land: [140, 140, 140, 140, 280],
        interact: [150, 150, 150, 150, 150, 280],
        crouch: [150, 150, 150, 150, 150, 260],
        drag: [140, 140, 140, 140, 140, 140, 140, 240],
        working: [120, 120, 120, 120, 120, 220],
        waiting: [150, 150, 150, 150, 150, 260],
        review: [150, 150, 150, 150, 150, 280],
        failed: [140, 140, 140, 140, 140, 140, 140, 240],
      };
      for (const [state, expected] of Object.entries(expectedDurations)) {
        expect(atlas.states[state].frameDurationsMs).toEqual(expected);
        expect(loaded.manifest.animations[state]?.frameDurationsMs).toEqual(expected);
        expect(loaded.sprites?.states[state]?.frameDurationsMs).toEqual(expected);
      }
      // walk/dash 继续位移锁相、sleep 固定 2fps、look 状态没有对应行：都不写时长。
      for (const state of ['walk', 'dash', 'sleep', 'look_left', 'look_right']) {
        expect(atlas.states[state].frameDurationsMs).toBeUndefined();
        expect(loaded.manifest.animations[state]?.frameDurationsMs).toBeUndefined();
        expect(loaded.sprites?.states[state]?.frameDurationsMs).toBeUndefined();
      }
      expect(atlas.states.idle.fps).toBe(5);
      expect(atlas.states.walk.fps).toBe(8);
      expect(atlas.states.sleep.fps).toBe(2);

      // 原始 pet.json/submission 作为来源记录随包保存。
      expect(readFileSync(join(dest, result.id, 'external-source.json'), 'utf8')).toContain('测试外部宠物');
    } finally {
      cleanup(source.dir, dest);
    }
  });

  it('v1 没有方向行时用 idle 帧兜底 look 状态', () => {
    const source = makeExternalDir({ version: 1, id: 'v1-pet' });
    const dest = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      const result = importExternalPack({ sourceDir: source.dir, destRoot: dest });
      const atlas = JSON.parse(readFileSync(join(dest, result.id, 'sprites', 'atlas.json'), 'utf8'));
      expect(atlas.atlas.height).toBe(1872);
      expect(atlas.atlas.rows).toBe(9);
      const lookLeft = atlas.frames.find((f: { state: string }) => f.state === 'look_left');
      expect(lookLeft).toMatchObject({ x: 0, y: 0, w: 192, h: 208 });
      // v1 只有 9 行，没有方向行：不产出 looks。
      expect(atlas.looks).toBeUndefined();
      // 但 running-left 行在所有 v1/v2 宠物里都存在，向左移动仍走独立帧。
      expect(atlas.walkLeft).toHaveLength(8);
      const loaded = loadPack(join(dest, result.id), { requireSprites: true });
      expect(loaded.sprites?.looks).toBeUndefined();
      expect(loaded.sprites?.walkLeft?.frames).toHaveLength(8);
    } finally {
      cleanup(source.dir, dest);
    }
  });

  it('把超长或已存在的 id 收敛为合法且不冲突的包 id', () => {
    const source = makeExternalDir({
      id: 'my-little-orange-cat--zhou-jianwen',
    });
    const dest = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      const first = importExternalPack({ sourceDir: source.dir, destRoot: dest });
      expect(PACK_ID_PATTERN.test(first.id)).toBe(true);
      expect(first.id.length).toBeLessThanOrEqual(32);
      const second = importExternalPack({ sourceDir: source.dir, destRoot: dest });
      expect(second.id).not.toBe(first.id);
      expect(PACK_ID_PATTERN.test(second.id)).toBe(true);
    } finally {
      cleanup(source.dir, dest);
    }
  });

  it('拒绝尺寸错误、版本不符和投稿哈希不一致', () => {
    const badSize = makeExternalDir({ width: 1024 });
    const dest = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      expect(() => importExternalPack({ sourceDir: badSize.dir, destRoot: dest }))
        .toThrowError(/v2 图集必须是 1536×2288/);
    } finally {
      cleanup(badSize.dir, dest);
    }
    const badVersion = makeExternalDir();
    writeFileSync(join(badVersion.dir, 'pet.json'), JSON.stringify({
      id: 'x', spritesheetPath: 'spritesheet.webp', spriteVersionNumber: 3,
    }));
    const dest2 = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      expect(() => importExternalPack({ sourceDir: badVersion.dir, destRoot: dest2 }))
        .toThrowError(/只支持 1 或 2/);
    } finally {
      cleanup(badVersion.dir, dest2);
    }
    const badHash = makeExternalDir({
      submission: { spritesheet_sha256: 'f'.repeat(64) },
    });
    const dest3 = mkdtempSync(join(tmpdir(), 'xpet-external-dest-'));
    try {
      expect(() => importExternalPack({ sourceDir: badHash.dir, destRoot: dest3 }))
        .toThrowError(/与 spritesheet\.webp 实际 sha256 不一致/);
    } finally {
      cleanup(badHash.dir, dest3);
    }
  });
});
