import { describe, expect, it } from 'vitest';
import {
  singleAtlasToSpriteManifest,
  validateSingleAtlas,
  type SingleAtlasManifest,
} from './single-atlas.ts';

const SHA = 'a'.repeat(64);

function makeAtlas(): SingleAtlasManifest {
  const state = (role: string, frameStart: number) => ({
    role,
    fps: 8,
    loop: true,
    priority: 0,
    facing: 'front' as const,
    frames: 1,
    frameStart,
  });
  return {
    format: 'xpet-single-atlas',
    formatVersion: 1,
    packId: 'test-pixel',
    skinId: null,
    atlas: {
      file: 'atlas.webp',
      format: 'webp',
      lossless: true,
      width: 512,
      height: 512,
      columns: 2,
      rows: 2,
      layout: 'packed',
      frameSize: { w: 256, h: 256 },
      padding: 0,
    },
    frameCount: 4,
    states: {
      idle: state('idle', 0),
      walk: state('move', 1),
      drag: state('drag', 2),
      drop: state('drop', 3),
    },
    roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
    frames: [
      { index: 0, state: 'idle', stateIndex: 0, x: 0, y: 0, w: 256, h: 256, sha256: SHA },
      { index: 1, state: 'walk', stateIndex: 0, x: 256, y: 0, w: 256, h: 256, sha256: SHA },
      { index: 2, state: 'drag', stateIndex: 0, x: 0, y: 256, w: 256, h: 256, sha256: SHA },
      { index: 3, state: 'drop', stateIndex: 0, x: 256, y: 256, w: 256, h: 256, sha256: SHA },
    ],
  };
}

describe('single atlas', () => {
  it('accepts a valid manifest and converts it to the runtime sheet view', () => {
    const result = validateSingleAtlas(makeAtlas(), {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const manifest = singleAtlasToSpriteManifest(result.value);
    expect(manifest.columns).toBe(10);
    expect(manifest.sheets.idle?.file).toBe('atlas.webp');
    expect(manifest.sheets.idle?.asset).toBe('single-atlas:atlas.webp');
    expect(manifest.sheets.walk?.asset).toBe('single-atlas:atlas.webp');
    expect(manifest.sheets.idle?.frames[0]?.x).toBe(0);
    expect(manifest.sheets.walk?.frames[0]?.x).toBe(256);
    expect(manifest.sheets.idle?.width).toBe(512);
    expect(manifest.states.idle?.frames).toBe(1);
    expect(manifest.roles).toEqual({ idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' });
  });

  it('rejects missing states and bad geometry', () => {
    const atlas = makeAtlas();
    delete (atlas.states as Record<string, unknown>).drop;
    const result = validateSingleAtlas(atlas, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.some((i) => i.code === 'E_MISSING')).toBe(true);

    const bad = makeAtlas();
    bad.atlas.width = 257;
    const badResult = validateSingleAtlas(bad, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      expect(badResult.issues.some((i) => i.code === 'E_SHEET_GEOMETRY')).toBe(true);
    }
  });

  it('rejects a frame with the wrong local index or state frame start', () => {
    const atlas = makeAtlas();
    atlas.frames[1]!.stateIndex = 3;
    const result = validateSingleAtlas(atlas, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'E_INDEX')).toBe(true);
    }
  });

  it('allows repeated cell coordinates but rejects a wrong required role target', () => {
    const atlas = makeAtlas();
    atlas.frames[1]!.x = 0;
    atlas.roles.move = 'not-a-state';
    const result = validateSingleAtlas(atlas, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'E_ROLE')).toBe(true);
      expect(result.issues.some((i) => i.code === 'E_OVERLAP')).toBe(false);
    }
  });

  it('supports extension subset views with empty roles and a unique asset key', () => {
    const full = makeAtlas();
    const subset: SingleAtlasManifest = {
      ...full,
      atlas: { ...full.atlas, columns: 1, rows: 1, width: 256, height: 256 },
      frameCount: 1,
      states: { idle: full.states.idle! },
      frames: [full.frames[0]!],
      roles: {},
    };
    const result = validateSingleAtlas(subset, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
      allowSubset: true,
      requireRoles: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const manifest = singleAtlasToSpriteManifest(result.value, {
      assetKey: 'extension:test-pixel:atlas.webp',
    });
    expect(Object.keys(manifest.states)).toEqual(['idle']);
    expect(manifest.roles).toEqual({});
    expect(manifest.sheets.idle?.asset).toBe('extension:test-pixel:atlas.webp');
  });

  it('propagates looks and per-frame durations into the runtime manifest', () => {
    const atlas = makeAtlas();
    atlas.looks = [
      { angle: 0, x: 0, y: 0, w: 256, h: 256 },
      { angle: 90, x: 256, y: 0, w: 256, h: 256 },
      { angle: 270, x: 0, y: 256, w: 256, h: 256 },
    ];
    atlas.walkLeft = [
      { x: 0, y: 256, w: 256, h: 256 },
      { x: 256, y: 256, w: 256, h: 256 },
    ];
    atlas.states.idle!.frameDurationsMs = [280];
    const result = validateSingleAtlas(atlas, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const manifest = singleAtlasToSpriteManifest(result.value);
    // 时长随 state meta 原样进入运行时视图；looks 与 states 共用同一 asset 键。
    expect(manifest.states.idle?.frameDurationsMs).toEqual([280]);
    expect(manifest.states.walk?.frameDurationsMs).toBeUndefined();
    expect(manifest.looks).toEqual({
      file: 'atlas.webp',
      asset: 'single-atlas:atlas.webp',
      frames: [
        { angle: 0, x: 0, y: 0, w: 256, h: 256 },
        { angle: 90, x: 256, y: 0, w: 256, h: 256 },
        { angle: 270, x: 0, y: 256, w: 256, h: 256 },
      ],
    });
    expect(manifest.walkLeft).toEqual({
      file: 'atlas.webp',
      asset: 'single-atlas:atlas.webp',
      frames: [
        { x: 0, y: 256, w: 256, h: 256 },
        { x: 256, y: 256, w: 256, h: 256 },
      ],
    });
    // 没有 looks 的包不产生空 looks 字段（渲染器据此走旧路径）。
    const plain = makeAtlas();
    const plainResult = validateSingleAtlas(plain, {
      packId: 'test-pixel',
      states: ['idle', 'walk', 'drag', 'drop'],
    });
    expect(plainResult.ok).toBe(true);
    if (plainResult.ok) {
      const plainManifest = singleAtlasToSpriteManifest(plainResult.value);
      expect(plainManifest.looks).toBeUndefined();
      expect(plainManifest.walkLeft).toBeUndefined();
    }
  });

  it('rejects malformed walkLeft frames', () => {
    const states = ['idle', 'walk', 'drag', 'drop'];
    const bad = (mutate: (frames: Record<string, unknown>[]) => void, code: string, path?: string) => {
      const atlas = makeAtlas();
      const frames: Record<string, unknown>[] = [{ x: 0, y: 256, w: 256, h: 256 }];
      mutate(frames);
      atlas.walkLeft = frames as never;
      const result = validateSingleAtlas(atlas, { packId: 'test-pixel', states });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.issues.some((i) => i.code === code && (path === undefined || i.path === path)),
          `期望 ${code}${path ? ` @${path}` : ''}，实际 ${JSON.stringify(result.issues)}`,
        ).toBe(true);
      }
    };
    bad((f) => { f.length = 0; }, 'E_COUNT', 'walkLeft');
    bad((f) => { f[0]!.x = 384; }, 'E_RECT', 'walkLeft[0]');
    bad((f) => { f[0]!.w = 0; }, 'E_FRAME_SIZE', 'walkLeft[0].w');
    bad((f) => { f[0]!.sha256 = 'nope'; }, 'E_SHA', 'walkLeft[0].sha256');
    bad((f) => { f.push(null as never); }, 'E_TYPE', 'walkLeft[1]');
    const notArray = makeAtlas() as unknown as Record<string, unknown>;
    notArray.walkLeft = { x: 0 };
    const r = validateSingleAtlas(notArray, { packId: 'test-pixel', states });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === 'E_TYPE' && i.path === 'walkLeft')).toBe(true);
  });

  it('rejects malformed looks (empty, duplicate/out-of-range angle, bad rect, bad sha)', () => {
    const states = ['idle', 'walk', 'drag', 'drop'];
    const check = (mutate: (looks: Record<string, unknown>[]) => void, code: string, path?: string) => {
      const atlas = makeAtlas();
      const looks: Record<string, unknown>[] = [{ angle: 0, x: 0, y: 0, w: 256, h: 256 }];
      mutate(looks);
      atlas.looks = looks as never;
      const result = validateSingleAtlas(atlas, { packId: 'test-pixel', states });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.issues.some((i) => i.code === code && (path === undefined || i.path === path)),
          `期望 ${code}${path ? ` @${path}` : ''}，实际 ${JSON.stringify(result.issues)}`,
        ).toBe(true);
      }
    };
    check((looks) => { looks.length = 0; }, 'E_COUNT', 'looks');
    check((looks) => { looks[0]!.angle = 360; }, 'E_ANGLE', 'looks[0].angle');
    check((looks) => { looks[0]!.angle = -1; }, 'E_ANGLE', 'looks[0].angle');
    check((looks) => { looks[0]!.angle = 'up'; }, 'E_ANGLE', 'looks[0].angle');
    check((looks) => { looks.push({ angle: 0, x: 256, y: 0, w: 256, h: 256 }); }, 'E_ANGLE', 'looks[1].angle');
    check((looks) => { looks[0]!.x = 0.5; }, 'E_RECT', 'looks[0]');
    check((looks) => { looks[0]!.x = 384; }, 'E_RECT', 'looks[0]');
    check((looks) => { looks[0]!.w = 0; }, 'E_FRAME_SIZE', 'looks[0].w');
    check((looks) => { looks[0]!.w = 513; }, 'E_FRAME_SIZE', 'looks[0].w');
    check((looks) => { looks[0]!.sha256 = 'nope'; }, 'E_SHA', 'looks[0].sha256');
    check((looks) => { looks[0]!.source = 1; }, 'E_TYPE', 'looks[0].source');
    check((looks) => { looks.push(null as never); }, 'E_TYPE', 'looks[1]');

    // 非数组 / 超过 32 档
    const notArray = makeAtlas() as unknown as Record<string, unknown>;
    notArray.looks = { angle: 0 };
    const r1 = validateSingleAtlas(notArray, { packId: 'test-pixel', states });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.issues.some((i) => i.code === 'E_TYPE' && i.path === 'looks')).toBe(true);

    const tooMany = makeAtlas();
    tooMany.looks = Array.from({ length: 33 }, (_, i) => ({
      angle: i * 10, x: 0, y: 0, w: 256, h: 256,
    }));
    const r2 = validateSingleAtlas(tooMany, { packId: 'test-pixel', states });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.issues.some((i) => i.code === 'E_COUNT' && i.path === 'looks')).toBe(true);
  });

  it('validates per-frame durations: positive finite and matching the state frame count', () => {
    const states = ['idle', 'walk', 'drag', 'drop'];
    const countMismatch = makeAtlas();
    countMismatch.states.idle!.frameDurationsMs = [280, 110];
    const r1 = validateSingleAtlas(countMismatch, { packId: 'test-pixel', states });
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.issues.some(
        (i) => i.code === 'E_COUNT' && i.path === 'states.idle.frameDurationsMs',
      )).toBe(true);
    }

    for (const bad of [[0], [-1], [Number.NaN], [Number.POSITIVE_INFINITY], [60_001]]) {
      const atlas = makeAtlas();
      atlas.states.idle!.frameDurationsMs = bad;
      const r = validateSingleAtlas(atlas, { packId: 'test-pixel', states });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some(
          (i) => i.code === 'E_NUMBER' && i.path === 'states.idle.frameDurationsMs[0]',
        )).toBe(true);
      }
    }

    for (const bad of [[], 'fast', null]) {
      const atlas = makeAtlas();
      (atlas.states.idle as unknown as Record<string, unknown>).frameDurationsMs = bad;
      const r = validateSingleAtlas(atlas, { packId: 'test-pixel', states });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues.some((i) => i.path === 'states.idle.frameDurationsMs')).toBe(true);
      }
    }
  });
});
