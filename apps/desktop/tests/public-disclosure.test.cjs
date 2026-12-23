const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const checkerUrl = pathToFileURL(
  path.resolve(__dirname, '../../../tools/security/check-disclosure.mjs'),
).href;

test('公开内容门禁：拦截内部仓库名、内部协作称谓和本机路径', async () => {
  const { scanText } = await import(checkerUrl);
  const examples = [
    ['内部仓库名称', ['open-capripet', 'private'].join('-')],
    ['内部协作称谓', String.fromCharCode(0x79c1, 0x4ed3)],
    ['内部协作称谓', String.fromCharCode(0x516c, 0x5f00, 0x4ed3)],
    ['本机工作目录名', ['work', 'knowledge'].join('/')],
    ['个人路径', ['/Users/', 'zeng'].join('')],
  ];

  for (const [rule, text] of examples) {
    const hits = scanText(`first line\n${text}\nlast line`);
    assert(hits.some((hit) => hit.rule === rule && hit.line === 2), `${rule} 应在第二行命中`);
  }
});

test('公开内容门禁：普通 private / public 与示例路径不误报', async () => {
  const { scanText } = await import(checkerUrl);
  assert.deepEqual(
    scanText('private mode is optional; OpenAI is a provider; /Users/example/Documents'),
    [],
  );
});
