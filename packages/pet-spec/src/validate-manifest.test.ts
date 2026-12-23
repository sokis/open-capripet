import { describe, expect, it } from 'vitest';
import type { Issue } from './errors.ts';
import { validateSpriteManifestV2 } from './validate-manifest.ts';
import { planStates } from './roles.ts';
import type { PackManifest } from './types.ts';

const STATES = ['idle', 'walk', 'drag', 'drop'];

const pack = {
  specVersion: 1,
  id: 'test-pixel',
  name: '方块',
  version: '0.0.1',
  runtimeConfigVersion: 1,
  canvas: { width: 256, height: 256, scale: 0.5 },
  anchor: 'feet-center',
  animations: {
    idle: { role: 'idle', fps: 8, loop: true, priority: 0, facing: 'front' },
    walk: { role: 'move', fps: 10, loop: true, priority: 1, facing: 'front' },
    drag: { role: 'drag', fps: 8, loop: true, priority: 8, facing: 'front' },
    drop: { role: 'drop', fps: 8, loop: false, priority: 9, next: 'idle', facing: 'front' },
  },
  persona: { name: '方块', language: 'zh', dir: 'persona' },
} as PackManifest;

const SHA = 'a'.repeat(64);

/** 生成按 10 列网格排布的帧；行数取模 32，避免帧数上限用例先被几何错误掩盖。 */
function framesGrid(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    source: `frame_${String(i).padStart(3, '0')}.png`,
    sha256: SHA,
    x: (i % 10) * 256,
    y: (Math.floor(i / 10) % 32) * 256,
    w: 256,
    h: 256,
  }));
}

function sheet(name: string, frames = 1) {
  return {
    file: `${name}.png`,
    width: 2560,
    height: 256,
    columns: 10,
    rows: 1,
    frames: framesGrid(frames),
  };
}

function stateMeta(role: string, frames = 1) {
  return {
    role, fps: 8, loop: true, priority: 0, facing: 'front' as const, frames,
  } as {
    role: string;
    fps: number;
    loop: boolean;
    priority: number;
    facing: 'front';
    frames: number;
    frameDurationsMs?: number[];
  };
}

function makeManifest() {
  return {
    schemaVersion: 2,
    generatedBy: 'test',
    frameSize: { w: 256, h: 256 },
    padding: 0,
    columns: 10,
    sheetFormat: 'png' as const,
    sheets: {
      idle: sheet('idle', 2),
      walk: sheet('walk'),
      drag: sheet('drag'),
      drop: sheet('drop'),
    },
    states: {
      idle: stateMeta('idle', 2),
      walk: stateMeta('move'),
      drag: stateMeta('drag'),
      drop: stateMeta('drop'),
    },
    roles: { idle: 'idle', move: 'walk', drag: 'drag', drop: 'drop' },
    source: { digest: 'b'.repeat(64), frameCount: 5, packId: 'test-pixel' },
  };
}

type Fixture = ReturnType<typeof makeManifest>;

function baseManifest(overrides: Partial<Fixture> = {}): Fixture {
  return { ...makeManifest(), ...overrides };
}

const validate = (input: unknown, allowSubset = false) =>
  validateSpriteManifestV2(input, { states: STATES, allowSubset });

type Result = ReturnType<typeof validate>;

function issuesOf(result: Result): Issue[] {
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.issues;
}

function expectIssue(result: Result, path: string, code: string): void {
  expect(issuesOf(result).some((i) => i.path === path && i.code === code)).toBe(true);
}

function expectValid(result: Result): void {
  // 断言恒被执行：失败时展开全部诊断，便于定位。
  expect(result.ok ? [] : result.issues).toEqual([]);
}

describe('manifest v2 基础校验', () => {
  it('接受完整的四状态 manifest', () => {
    expectValid(validate(baseManifest()));
  });

  it('拒绝 v1 manifest', () => {
    expectIssue(validate(baseManifest({ schemaVersion: 1 })), 'schemaVersion', 'E_VERSION');
  });

  it('拒绝越出 sheet 的帧', () => {
    const bad = baseManifest();
    bad.sheets.idle.frames[1]!.x = 2560;
    expectIssue(validate(bad), 'sheets.idle.frames[1]', 'E_RECT');
  });

  it('允许皮肤使用状态子集', () => {
    const subset = baseManifest();
    delete (subset.sheets as Record<string, unknown>).drop;
    delete (subset.states as Record<string, unknown>).drop;
    subset.source.frameCount = 4;
    expectValid(validate(subset, true));
  });

  it('规划缺失状态并禁用 dash', () => {
    const plan = planStates(pack);
    expect(plan.present).toEqual(['idle', 'walk', 'drag', 'drop']);
    expect(plan.dashDisabled).toBe(true);
    expect(plan.removed).toContain('sleep');
    expect(plan.removed).not.toContain('idle');
  });

  it('非子集模式拒绝缺少状态', () => {
    const bad = baseManifest();
    delete (bad.states as Record<string, unknown>).drop;
    expectIssue(validate(bad), 'states.drop', 'E_MISSING');
  });

  it('拒绝指向不存在状态的 roles', () => {
    const bad = baseManifest();
    bad.roles.move = 'nope';
    expectIssue(validate(bad), 'roles.move', 'E_ROLE');
  });

  it('拒绝格式错误的 sha256', () => {
    const bad = baseManifest();
    bad.sheets.walk.frames[0]!.sha256 = 'zz';
    expectIssue(validate(bad), 'sheets.walk.frames[0].sha256', 'E_SHA');
  });

  it('拒绝 states.frames 与 sheet 帧数不一致', () => {
    const bad = baseManifest();
    bad.states.idle.frames = 99;
    expectIssue(validate(bad), 'states.idle.frames', 'E_COUNT');
  });

  it('拒绝非对象根输入', () => {
    expectIssue(validate([]), '', 'E_TYPE');
  });

  it('拒绝非对象帧，且不级联 source.frameCount', () => {
    const bad = baseManifest();
    (bad.sheets.idle as unknown as { frames: unknown[] }).frames = [null];
    const issues = issuesOf(validate(bad));
    expect(issues.some((i) => i.path === 'sheets.idle.frames[0]' && i.code === 'E_TYPE')).toBe(true);
    expect(issues.some((i) => i.path === 'source.frameCount')).toBe(false);
  });

  it('拒绝非有限数值字段', () => {
    const badFps = baseManifest();
    badFps.states.idle.fps = Number.NaN;
    expectIssue(validate(badFps), 'states.idle.fps', 'E_NUMBER');

    const badX = baseManifest();
    badX.sheets.idle.frames[0]!.x = Number.NaN;
    expectIssue(validate(badX), 'sheets.idle.frames[0]', 'E_RECT');
  });

  it('拒绝子集 manifest 中 sheets/states 键不一致', () => {
    const bad = baseManifest();
    delete (bad.sheets as Record<string, unknown>).drop;
    expectIssue(validate(bad, true), 'sheets.drop', 'E_MISSING');
  });
});

describe('manifest v2 硬校验', () => {
  it('接受合法 manifest', () => {
    expectValid(validate(baseManifest()));
  });

  it('拒绝 columns !== 10', () => {
    const m = baseManifest();
    m.columns = 8;
    expectIssue(validate(m), 'columns', 'E_COLUMNS');
  });

  it('拒绝非 .png sheet', () => {
    const m = baseManifest();
    m.sheets.idle.file = 'idle.jpg';
    expectIssue(validate(m), 'sheets.idle.file', 'E_PATH');
  });

  it('拒绝 width !== 10*256', () => {
    const m = baseManifest();
    m.sheets.idle.width = 2048;
    expectIssue(validate(m), 'sheets.idle.width', 'E_SHEET_GEOMETRY');
  });

  it('拒绝 height !== rows*256', () => {
    const m = baseManifest();
    m.sheets.walk.height = 512;
    expectIssue(validate(m), 'sheets.walk.height', 'E_SHEET_GEOMETRY');
  });

  it('拒绝 frame.index 与下标不一致', () => {
    const m = baseManifest();
    m.sheets.idle.frames[0]!.index = 3;
    expectIssue(validate(m), 'sheets.idle.frames[0].index', 'E_INDEX');
  });

  it('拒绝未对齐网格的 rect', () => {
    const m = baseManifest();
    m.sheets.idle.frames[0]!.x = 100;
    expectIssue(validate(m), 'sheets.idle.frames[0]', 'E_RECT');
  });

  it('接受 320 帧上限并核对 source', () => {
    const m = baseManifest();
    m.sheets.idle.frames = framesGrid(320);
    m.sheets.idle.rows = 32;
    m.sheets.idle.height = 8192;
    m.states.idle.frames = 320;
    m.source.frameCount = 323;
    expectValid(validate(m));
  });

  it('拒绝超过 320 帧的状态', () => {
    const m = baseManifest();
    m.sheets.idle.frames = framesGrid(321);
    m.sheets.idle.rows = 32;
    m.sheets.idle.height = 8192;
    m.states.idle.frames = 321;
    m.source.frameCount = 324;
    const issues = issuesOf(validate(m));
    expect(issues.filter((i) => i.code === 'E_FRAME_COUNT')).toHaveLength(1);
    expect(issues.some((i) => i.path === 'sheets.idle.frames' && i.code === 'E_FRAME_COUNT')).toBe(true);
  });

  it('拒绝超出 8192 的 sheet 高度', () => {
    const m = baseManifest();
    m.sheets.idle.rows = 33;
    m.sheets.idle.height = 8448;
    expectIssue(validate(m), 'sheets.idle.height', 'E_SHEET_GEOMETRY');
  });

  it('拒绝非法 rows', () => {
    const m = baseManifest();
    m.sheets.idle.rows = 0;
    expectIssue(validate(m), 'sheets.idle.rows', 'E_ROWS');
  });

  it('拒绝超过 rows×columns 容量的帧数', () => {
    const m = baseManifest();
    m.sheets.idle.frames = framesGrid(11).map((f) => ({ ...f, y: 0 }));
    m.states.idle.frames = 11;
    m.source.frameCount = 14;
    expectIssue(validate(m), 'sheets.idle.frames', 'E_CAPACITY');
  });

  it('容量超限时仍保留逐帧越界检查', () => {
    const m = baseManifest();
    // 第 11 帧 y=256 越出 rows=1 的 sheet，容量与 rect 两条诊断都要出现。
    m.sheets.idle.frames = framesGrid(11);
    m.states.idle.frames = 11;
    m.source.frameCount = 14;
    const result = validate(m);
    expectIssue(result, 'sheets.idle.frames', 'E_CAPACITY');
    expectIssue(result, 'sheets.idle.frames[10]', 'E_RECT');
  });

  it('拒绝 sprites/ 子目录里的 sheet 文件名', () => {
    const m = baseManifest();
    m.sheets.idle.file = 'sub/idle.png';
    expectIssue(validate(m), 'sheets.idle.file', 'E_PATH');
  });

  it('拒绝 source.frameCount 与实际帧数不符', () => {
    const m = baseManifest();
    m.source.frameCount = 6;
    expectIssue(validate(m), 'source.frameCount', 'E_FRAME_COUNT');
  });

  it('拒绝 source.frameCount 非数字', () => {
    const m = baseManifest();
    (m.source as Record<string, unknown>).frameCount = '5';
    expectIssue(validate(m), 'source.frameCount', 'E_NUMBER');
  });

  it('拒绝 source.digest 非 sha256', () => {
    const m = baseManifest();
    m.source.digest = 'xyz';
    expectIssue(validate(m), 'source.digest', 'E_SHA');
  });

  it('拒绝非法 source.packId 与 source.configVersion', () => {
    const m = baseManifest();
    m.source.packId = 'Bad_ID';
    (m.source as Record<string, unknown>).configVersion = 0;
    expectIssue(validate(m), 'source.packId', 'E_ID');
    expectIssue(validate(m), 'source.configVersion', 'E_INT');
  });

  it('拒绝非数字的 states.moveSpeed', () => {
    const m = baseManifest();
    (m.states.idle as Record<string, unknown>).moveSpeed = 'fast';
    expectIssue(validate(m), 'states.idle.moveSpeed', 'E_NUMBER');
  });

  it('拒绝缺字段的 states.swim', () => {
    const m = baseManifest();
    (m.states.walk as Record<string, unknown>).swim = { stridePx: 1 };
    expectIssue(validate(m), 'states.walk.swim', 'E_SWIM');
  });

  it('拒绝非字符串 states.role', () => {
    const m = baseManifest();
    (m.states.idle as Record<string, unknown>).role = 123;
    expectIssue(validate(m), 'states.idle.role', 'E_ROLE');
  });

  it('接受任意字符串 states.role', () => {
    const m = baseManifest();
    m.states.idle.role = 'sleep';
    expectValid(validate(m));
  });

  it('接受与 sheet 帧数一致的 states.frameDurationsMs', () => {
    const m = baseManifest();
    m.states.idle.frameDurationsMs = [280, 110];
    expectValid(validate(m));
  });

  it('拒绝长度与 sheet 帧数不一致的 states.frameDurationsMs', () => {
    const m = baseManifest();
    m.states.idle.frameDurationsMs = [280];
    expectIssue(validate(m), 'states.idle.frameDurationsMs', 'E_COUNT');
  });

  it('拒绝非正/非有限/超上限的 states.frameDurationsMs 项', () => {
    const m = baseManifest();
    m.states.idle.frameDurationsMs = [280, 0];
    expectIssue(validate(m), 'states.idle.frameDurationsMs[1]', 'E_NUMBER');

    const bad = baseManifest();
    bad.states.idle.frameDurationsMs = [280, 60_001];
    expectIssue(validate(bad), 'states.idle.frameDurationsMs[1]', 'E_NUMBER');
  });

  it('拒绝非数组/空的 states.frameDurationsMs', () => {
    const m = baseManifest();
    (m.states.idle as Record<string, unknown>).frameDurationsMs = 'fast';
    expectIssue(validate(m), 'states.idle.frameDurationsMs', 'E_TYPE');

    const empty = baseManifest();
    empty.states.idle.frameDurationsMs = [];
    expectIssue(validate(empty), 'states.idle.frameDurationsMs', 'E_COUNT');
  });

  it('拒绝非字符串的帧 source', () => {
    const m = baseManifest();
    (m.sheets.idle.frames[0] as Record<string, unknown>).source = 123;
    expectIssue(validate(m), 'sheets.idle.frames[0].source', 'E_TYPE');
  });

  it('必填角色非法时只报一条 E_ROLE', () => {
    const m = baseManifest();
    m.roles.move = 'nope';
    const issues = issuesOf(validate(m));
    expect(issues.filter((i) => i.path === 'roles.move' && i.code === 'E_ROLE')).toHaveLength(1);
  });
});
