import { describe, expect, it } from 'vitest';
import { inferKindFromPath, resolveManifestKind } from './kind.ts';
import type { Issue } from './errors.ts';

describe('resolveManifestKind', () => {
  it('缺省时按期望推断', () => {
    const issues: Issue[] = [];
    expect(resolveManifestKind({}, 'pack', issues)).toBe('pack');
    expect(issues).toEqual([]);
  });

  it('缺省时按路径推断（覆盖调用方期望）', () => {
    const issues: Issue[] = [];
    expect(resolveManifestKind({}, 'pack', issues, 'envs/rainy-day/env.json')).toBe('env');
    expect(issues).toEqual([]);
  });

  it('缺省且路径无法识别时回退期望', () => {
    const issues: Issue[] = [];
    expect(resolveManifestKind({}, 'extension', issues, 'readme.md')).toBe('extension');
    expect(issues).toEqual([]);
  });

  it('匹配时通过', () => {
    const issues: Issue[] = [];
    expect(resolveManifestKind({ kind: 'env' }, 'env', issues)).toBe('env');
    expect(issues).toEqual([]);
  });

  it('不匹配时报 E_KIND', () => {
    const issues: Issue[] = [];
    expect(resolveManifestKind({ kind: 'skin' }, 'pack', issues)).toBe('pack');
    expect(issues[0]?.code).toBe('E_KIND');
  });
});

describe('inferKindFromPath', () => {
  it('按文件名与 skins 路径推断', () => {
    expect(inferKindFromPath('packs/capricorn/pack.json')).toBe('pack');
    expect(inferKindFromPath('packs/test-pixel/skins/alt/skin.json')).toBe('skin');
    expect(inferKindFromPath('envs/rainy-day/env.json')).toBe('env');
    expect(inferKindFromPath('extensions/poseidon-dlc/extension.json')).toBe('extension');
    expect(inferKindFromPath('plugins/builtin/ai-companion/plugin.json')).toBe('plugin');
    expect(inferKindFromPath('builtin-plugins/ai-companion/plugin.json')).toBe('plugin');
    expect(inferKindFromPath('examples/plugins/event-ping/plugin.json')).toBe('plugin');
    expect(inferKindFromPath('readme.md')).toBeNull();
  });
});
