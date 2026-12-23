import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectDirectory } from './inspect.ts';

const root = fileURLToPath(new URL('../../../plugins/examples', import.meta.url));

describe('随包示例插件', () => {
  it('每个示例都能通过安装前静态校验，且 id 唯一', () => {
    const dirs = readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory());
    expect(dirs.length).toBeGreaterThanOrEqual(8);
    const ids = dirs.map((name) => inspectDirectory(join(root, name)).manifest.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('quick-notes');
  });
});
