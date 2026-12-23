import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { installPlugin, listInstalled, uninstallPlugin } from './install.ts';
import { PluginInstallError } from './errors.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pet-plugin-')); dirs.push(d); return d; };
const manifest = (id = 'demo-plugin') => ({
  id, name: '演示', version: '1.0.0', apiVersion: 1, main: 'main.js',
  capabilities: ['tray.contribution'], permissions: ['tray.contribution'],
});
const source = (id = 'demo-plugin') => {
  const root = tmp();
  writeFileSync(join(root, 'plugin.json'), JSON.stringify(manifest(id)));
  writeFileSync(join(root, 'main.js'), 'ctx.log("hi")');
  return root;
};

afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('installPlugin', () => {
  it('从目录安装并保持未启用', () => {
    const root = tmp();
    const installed = installPlugin(source(), { root });
    expect(installed.id).toBe('demo-plugin');
    expect(existsSync(join(root, 'demo-plugin', 'main.js'))).toBe(true);
    const state = JSON.parse(readFileSync(join(root, 'store.json'), 'utf8'));
    expect(state.plugins[0].enabled).toBe(false);
  });

  it('从 .petplugin zip 安装', () => {
    const root = tmp();
    const zip = join(tmp(), 'demo.petplugin');
    writeFileSync(zip, zipSync({
      'plugin.json': strToU8(JSON.stringify(manifest())),
      'main.js': strToU8('ctx.log("hi")'),
    }));
    const installed = installPlugin(zip, { root });
    expect(installed.id).toBe('demo-plugin');
    expect(existsSync(join(root, 'demo-plugin', 'main.js'))).toBe(true);
  });

  it('返回权限列表供面板展示', () => {
    const root = tmp();
    const installed = installPlugin(source(), { root });
    expect(installed.permissions).toEqual(['tray.contribution']);
  });

  it('返回描述与设置 schema，供面板渲染', () => {
    const root = tmp();
    const src = source();
    const raw = JSON.parse(readFileSync(join(src, 'plugin.json'), 'utf8'));
    raw.description = '带设置的演示';
    raw.permissions = ['tray.contribution', 'plugin.settings'];
    raw.settings = [{ key: 'interval', label: '间隔', type: 'number', default: 30 }];
    writeFileSync(join(src, 'plugin.json'), JSON.stringify(raw));

    const installed = installPlugin(src, { root });
    expect(installed.description).toBe('带设置的演示');
    expect(installed.settings?.[0]?.key).toBe('interval');
    expect(listInstalled({ root })[0]?.settings?.[0]?.key).toBe('interval');
  });

  it('返回面板页面声明，供面板追加标签页', () => {
    const root = tmp();
    const src = source();
    const raw = JSON.parse(readFileSync(join(src, 'plugin.json'), 'utf8'));
    raw.panel = [{ id: 'about', label: '说明', kind: 'info', zone: 'pet' }];
    writeFileSync(join(src, 'plugin.json'), JSON.stringify(raw));

    const installed = installPlugin(src, { root });
    expect(installed.panel?.[0]?.id).toBe('about');
    expect(listInstalled({ root })[0]?.panel?.[0]?.zone).toBe('pet');
  });

  it('返回能力档位，供默认策略判断', () => {
    const root = tmp();
    const src = source();
    const raw = JSON.parse(readFileSync(join(src, 'plugin.json'), 'utf8'));
    raw.tier = 'opt-in';
    raw.defaultEnabled = false;
    writeFileSync(join(src, 'plugin.json'), JSON.stringify(raw));
    expect(installPlugin(src, { root }).tier).toBe('opt-in');
    expect(listInstalled({ root })[0]?.defaultEnabled).toBe(false);
  });

  it('安装目录时按第三方拒绝内置专用权限，不留任何安装记录', () => {
    const root = tmp();
    const src = tmp();
    const raw = manifest('ai-plugin');
    writeFileSync(join(src, 'plugin.json'), JSON.stringify({
      ...raw, capabilities: ['ai.chat'], permissions: ['ai.chat'],
    }));
    writeFileSync(join(src, 'main.js'), 'ctx.log("hi")');
    try {
      installPlugin(src, { root });
      throw new Error('should not reach');
    } catch (e) {
      expect(e).toBeInstanceOf(PluginInstallError);
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PERMISSION');
      expect((e as PluginInstallError).message).toContain('内置');
    }
    expect(listInstalled({ root })).toEqual([]);
  });

  it('从 zip 安装时同样拒绝内置专用权限', () => {
    const root = tmp();
    const raw = manifest('ai-plugin');
    const zip = join(tmp(), 'ai.petplugin');
    writeFileSync(zip, zipSync({
      'plugin.json': strToU8(JSON.stringify({
        ...raw, capabilities: ['ai.chat'], permissions: ['ai.chat'],
      })),
      'main.js': strToU8('ctx.log("hi")'),
    }));
    try {
      installPlugin(zip, { root });
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_PERMISSION');
    }
    expect(listInstalled({ root })).toEqual([]);
  });

  it('同 id 拒绝覆盖', () => {
    const root = tmp();
    installPlugin(source(), { root });
    try {
      installPlugin(source(), { root });
      throw new Error('should not reach');
    } catch (e) {
      expect((e as PluginInstallError).code).toBe('E_PLUGIN_EXISTS');
    }
  });

  it('卸载删除目录与状态', () => {
    const root = tmp();
    installPlugin(source(), { root });
    uninstallPlugin('demo-plugin', { root });
    expect(existsSync(join(root, 'demo-plugin'))).toBe(false);
    expect(listInstalled({ root })).toEqual([]);
  });
});
