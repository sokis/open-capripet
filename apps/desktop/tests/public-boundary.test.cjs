const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const checkerUrl = pathToFileURL(
  path.resolve(__dirname, '../../../tools/security/check-public-boundary.mjs'),
).href;

test('公开内容边界：DLC、内置插件、制作源素材与过去式文档都不能进入当前树', async () => {
  const { loadPolicy, classifyPaths } = await import(checkerUrl);
  const policy = loadPolicy();

  const blocked = [
    'extensions/companion-dlc/actions.json',
    'plugins/builtin/ai-companion/main.js',
    'packs/capricorn/source/walk/frame_000.png',
    '.archive/notes/memory/2026-11-12.md',
    'work/design/new-plan.md',
    'docs/design/new-plan.md',
    'docs/product/new-roadmap.md',
    'docs/superpowers/specs/new-design.md',
    'docs/architecture/2026-12-23-new-adr.md',
    'docs/plugins/new-plan.md',
    'anything-new/unknown.txt',
  ];
  for (const file of blocked) {
    assert.equal(classifyPaths([file], policy).length, 1, `${file} 应被内容边界拦下`);
  }
});

test('公开内容边界：示例插件与已发布的包可以进入当前树', async () => {
  const { loadPolicy, classifyPaths } = await import(checkerUrl);
  const policy = loadPolicy();

  const allowed = [
    'plugins/examples/panel-demo/main.js',
    'packs/capricorn/pack.json',
    'packs/capricorn/sprites/atlas.webp',
    'packs/test-pixel/pack.json',
    'docs/plugins/authoring.md',
    'tools/security/check-public-boundary.mjs',
    'README.md',
  ];
  assert.deepEqual(classifyPaths(allowed, policy), []);
});

test('公开内容边界：deny 优先于 allow，且给出对应的规则原因', async () => {
  const { loadPolicy, classifyPaths } = await import(checkerUrl);
  const policy = loadPolicy();
  const result = classifyPaths(['packs/capricorn/source/walk/frame_000.png'], policy);

  assert.equal(result.length, 1);
  assert.equal(result[0].kind, 'denied');
  assert.equal(result[0].pattern, 'packs/*/source/**');
  assert.match(result[0].reason, /制作输入/);
});

test('公开内容边界：已移除的历史文档不能重新进入当前树', async () => {
  const { loadPolicy, classifyPaths } = await import(checkerUrl);
  const policy = loadPolicy();
  const legacy = 'docs/architecture/2026-12-18-runtime-boundary.md';

  assert.equal(classifyPaths([legacy], policy).length, 1);
});

test('公开内容边界：所有已登记 Wiki 页面都有公开许可', async () => {
  const { loadPolicy, classifyPaths } = await import(checkerUrl);
  const manifestUrl = pathToFileURL(
    path.resolve(__dirname, '../../../docs/.vitepress/docs-manifest.mjs'),
  ).href;
  const { DOC_GROUPS } = await import(manifestUrl);
  const policy = loadPolicy();
  const pages = DOC_GROUPS.flatMap((group) => group.items.map((item) => `docs${item.link}.md`));

  assert.deepEqual(classifyPaths(['docs/index.md', ...pages], policy), []);
});
