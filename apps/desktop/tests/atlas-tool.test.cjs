const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const ROOT = resolve(__dirname, '../../..');
const TOOL = resolve(ROOT, 'tools/assets/compose_atlas.py');
const PYTHON = process.env.XPET_PYTHON || 'python3';

function runTool(args) {
  return spawnSync(PYTHON, [TOOL, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('compose_atlas: 合并分状态 sheet，支持状态分行与皮肤覆盖，产物可复现', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xpet-atlas-'));
  try {
    const args = [
      '--pack', 'test-pixel',
      '--skin', 'alt',
      '--layout', 'state-rows',
      '--columns', '10',
      '--out', dir,
    ];
    const first = runTool(args);
    assert.equal(first.status, 0, first.stderr);
    const atlasPath = join(dir, 'atlas.webp');
    const manifestPath = join(dir, 'atlas.json');
    const atlas = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(atlas.format, 'xpet-single-atlas');
    assert.equal(atlas.formatVersion, 1);
    assert.equal(atlas.frameCount, 9);
    assert.equal(atlas.states.idle.frames, 3);
    assert.equal(atlas.states.idle.frameStart, 0);
    assert.equal(atlas.states.walk.frameStart, 3);
    assert.equal(atlas.atlas.width, 2560);
    assert.equal(atlas.atlas.height, 1024);
    assert.equal(atlas.frames[0].x, 0);
    assert.equal(atlas.frames[1].x, 256);
    // state-rows：idle 占第 0 行，walk 从第 1 行开始
    assert.equal(atlas.frames[3].y, 256);
    assert.ok(statSync(atlasPath).size > 0);

    const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const firstHashes = [hash(atlasPath), hash(manifestPath)];
    const second = runTool(args);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual([hash(atlasPath), hash(manifestPath)], firstHashes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compose_atlas: 超出单边上限时拒绝落盘', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xpet-atlas-limit-'));
  try {
    const result = runTool([
      '--pack', 'test-pixel',
      '--layout', 'state-rows',
      '--columns', '10',
      '--max-side', '512',
      '--out', dir,
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /超过 max-side/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
