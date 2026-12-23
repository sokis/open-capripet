import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_ONLY_PERMISSIONS,
  CAPABILITIES,
  CAPABILITY_CATALOG,
  KNOWN_PLUGIN_PERMISSIONS,
  PERMISSION_INFO,
} from '@xpet/pet-plugin-sdk';

describe('能力注册表', () => {
  it('权限唯一，且命名空间/方法/宿主键/说明齐全', () => {
    const perms = CAPABILITIES.map((c) => c.permission);
    expect(new Set(perms).size).toBe(perms.length);
    for (const c of CAPABILITIES) {
      expect(c.namespace, c.permission).toBeTruthy();
      expect(c.methods.length, c.permission).toBeGreaterThan(0);
      expect(c.hostKey, c.permission).toBeTruthy();
      expect(PERMISSION_INFO[c.permission], c.permission).toBeTruthy();
    }
  });

  it('作者目录只含非内置能力', () => {
    const catalog = new Set(CAPABILITY_CATALOG.map((c) => c.permission));
    for (const c of CAPABILITIES) {
      const builtinOnly = 'builtinOnly' in c && c.builtinOnly === true;
      if (builtinOnly) expect(catalog.has(c.permission), c.permission).toBe(false);
      else expect(catalog.has(c.permission), c.permission).toBe(true);
    }
  });

  it('内置标记与 BUILTIN_ONLY_PERMISSIONS 一致', () => {
    const expected = CAPABILITIES
      .filter((c) => 'builtinOnly' in c && c.builtinOnly === true)
      .map((c) => c.permission)
      .sort();
    expect([...BUILTIN_ONLY_PERMISSIONS].sort()).toEqual(expected);
  });

  it('KNOWN_PLUGIN_PERMISSIONS 与表一致', () => {
    expect([...KNOWN_PLUGIN_PERMISSIONS].sort()).toEqual(
      CAPABILITIES.map((c) => c.permission).sort(),
    );
  });

  it('作者文档的权限表覆盖所有权限', () => {
    const doc = fileURLToPath(new URL('../../../docs/plugins/authoring.md', import.meta.url));
    const text = fs.readFileSync(doc, 'utf8');
    for (const c of CAPABILITIES) {
      expect(text, c.permission).toContain(`\`${c.permission}\``);
    }
  });
});
