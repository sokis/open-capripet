import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scaffoldPlugin } from './scaffold.ts';
import { packPlugin } from './pack.ts';
import { installPlugin } from './install.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-pack-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('packPlugin', () => {
  it('打包后可直接安装', () => {
    const work = tmp();
    const dir = join(work, 'my-plugin');
    scaffoldPlugin(dir);
    const out = join(work, 'my-plugin-0.1.0.petplugin');
    const r = packPlugin(dir, out);
    expect(r.id).toBe('my-plugin');
    const installed = installPlugin(out, { root: join(work, 'root') });
    expect(installed.id).toBe('my-plugin');
    expect(installed.permissions).toContain('tray.contribution');
  });
});
