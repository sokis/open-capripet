const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const checkerUrl = pathToFileURL(
  path.resolve(__dirname, '../../../tools/dev/check-work.mjs'),
).href;

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xpet-work-layout-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('work 布局：允许已登记分类目录和本地 AGENTS.md', async (t) => {
  const { inspectWork } = await import(checkerUrl);
  const directory = fixture(t);
  fs.mkdirSync(path.join(directory, 'knowledge'));
  fs.mkdirSync(path.join(directory, 'debug'));
  fs.writeFileSync(path.join(directory, 'AGENTS.md'), '# local\n');

  assert.deepEqual(inspectWork(directory), []);
  assert.deepEqual(inspectWork(path.join(directory, 'missing')), []);
});

test('work 布局：拒绝顶层散文件、系统垃圾和未登记目录', async (t) => {
  const { inspectWork } = await import(checkerUrl);
  const directory = fixture(t);
  fs.writeFileSync(path.join(directory, 'notes.md'), '');
  fs.writeFileSync(path.join(directory, '.DS_Store'), '');
  fs.mkdirSync(path.join(directory, 'random'));

  const errors = inspectWork(directory);
  assert.equal(errors.length, 3);
  assert.match(errors.join('\n'), /notes\.md/);
  assert.match(errors.join('\n'), /\.DS_Store/);
  assert.match(errors.join('\n'), /random\//);
});
