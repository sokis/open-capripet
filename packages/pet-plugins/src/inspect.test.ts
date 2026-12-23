import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectDirectory } from './inspect.ts';
import { PluginInstallError } from './errors.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-plugin-')); dirs.push(d); return d; };
const make = (manifest: object, code = 'ctx.log("hi")') => {
  const root = tmp();
  writeFileSync(join(root, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'main.js'), code);
  return root;
};
const manifest = {
  id: 'demo-plugin', name: '演示', version: '1.0.0', apiVersion: 1, main: 'main.js',
  capabilities: ['tray.contribution'], permissions: ['tray.contribution'],
};

afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('inspectDirectory', () => {
  it('读取清单与主文件哈希', () => {
    const r = inspectDirectory(make(manifest));
    expect(r.manifest.id).toBe('demo-plugin');
    expect(r.mainHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.files).toContain('main.js');
  });

  it('拒绝符号链接', () => {
    const root = make(manifest);
    symlinkSync('/etc/passwd', join(root, 'leak.txt'));
    try {
      inspectDirectory(root);
      throw new Error('should not reach');
    } catch (e) {
      expect(e).toBeInstanceOf(PluginInstallError);
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PATH');
    }
  });

  it('拒绝主文件缺失与超限', () => {
    const root = tmp();
    writeFileSync(join(root, 'plugin.json'), JSON.stringify(manifest));
    expect(() => inspectDirectory(root)).toThrowError(PluginInstallError);
    const big = make(manifest, 'x'.repeat(300 * 1024));
    try {
      inspectDirectory(big);
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_SIZE');
    }
  });

  it('拒绝不允许的文件类型', () => {
    const root = make(manifest);
    writeFileSync(join(root, 'main.exe'), 'x');
    try {
      inspectDirectory(root);
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PATH');
    }
  });
});

describe('inspectDirectory source 透传（内置专用权限前门）', () => {
  const builtinOnly = {
    ...manifest,
    id: 'ai-demo',
    capabilities: ['ai.chat'],
    permissions: ['ai.chat'],
  };

  it('默认按第三方处理：拒绝内置专用权限', () => {
    const root = make(builtinOnly);
    try {
      inspectDirectory(root);
      throw new Error('should not reach');
    } catch (e) {
      expect(e).toBeInstanceOf(PluginInstallError);
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PERMISSION');
      expect((e as PluginInstallError).message).toContain('内置');
    }
  });

  it('显式 thirdparty 同样拒绝内置专用权限', () => {
    const root = make(builtinOnly);
    try {
      inspectDirectory(root, { source: 'thirdparty' });
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PERMISSION');
    }
  });

  it('builtin 来源允许声明内置专用权限', () => {
    const root = make(builtinOnly);
    const r = inspectDirectory(root, { source: 'builtin' });
    expect(r.manifest.id).toBe('ai-demo');
    expect(r.manifest.permissions).toEqual(['ai.chat']);
  });

  it('普通第三方清单在 builtin 来源下也照常通过', () => {
    const r = inspectDirectory(make(manifest), { source: 'builtin' });
    expect(r.manifest.id).toBe('demo-plugin');
  });
});
