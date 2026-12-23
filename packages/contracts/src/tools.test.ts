// tools.test.ts — Agent 工具清单的结构约束与权限覆盖。
// 清单是 Agent 的唯一入口，结构错了会导致调用方生成非法请求，因此逐条断言。
import { describe, expect, it } from 'vitest';
import { CAPABILITY_CATALOG, KNOWN_PLUGIN_PERMISSIONS } from '@xpet/pet-plugin-sdk';
import { PLUGIN_API } from './plugin-api.ts';
import { AGENT_PERMISSIONS, TOOLS, TOOLS_MANIFEST_VERSION } from './tools.ts';

const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe('工具清单结构', () => {
  it('版本号为正整数', () => {
    expect(Number.isInteger(TOOLS_MANIFEST_VERSION)).toBe(true);
    expect(TOOLS_MANIFEST_VERSION).toBeGreaterThan(0);
  });

  it('id 唯一（生成物会按字典序重排）', () => {
    expect(new Set(ids(TOOLS)).size).toBe(TOOLS.length);
    expect(new Set(ids(PLUGIN_API)).size).toBe(PLUGIN_API.length);
  });

  it('只读 active 工具必须有 cli，参数与返回值是 object schema', () => {
    for (const t of TOOLS.filter((x) => x.status === 'active' && x.mode === 'read')) {
      expect(t.cli, t.id).toBeTruthy();
      expect(t.permission, t.id).toBeNull();
      expect(t.params.type, t.id).toBe('object');
      expect(t.returns.type, t.id).toBe('object');
    }
  });

  it('写入工具必须声明权限、确认与审计', () => {
    const writes = TOOLS.filter((x) => x.mode === 'write');
    expect(writes.length).toBeGreaterThan(0);
    for (const t of writes) {
      expect(t.permission, t.id).toMatch(/^agent\.[a-z]+\.write$/);
      expect(t.auditEvent, t.id).toBe('agent.tool');
      expect(t.effects?.length, t.id).toBeGreaterThan(0);
      expect(['none', 'required'], t.id).toContain(t.confirmation);
      // 逐次确认还没实现，所以标 required 的工具必须是 planned；实现后才能翻 active。
      if (t.confirmation === 'required') expect(t.status, t.id).toBe('planned');
    }
  });

  it('active 工具（读或写）都必须有 cli', () => {
    for (const t of TOOLS.filter((x) => x.status === 'active')) {
      expect(t.cli, t.id).toBeTruthy();
    }
  });

  it('必填参数都在 properties 里声明', () => {
    for (const t of TOOLS) {
      for (const key of t.params.required ?? []) {
        expect(t.params.properties[key], `${t.id}.${key}`).toBeTruthy();
      }
    }
    for (const api of PLUGIN_API) {
      for (const key of api.params.required ?? []) {
        expect(api.params.properties[key], `${api.id}.${key}`).toBeTruthy();
      }
    }
  });
});

describe('权限覆盖', () => {
  const apiPermissions = new Set(PLUGIN_API.map((x) => x.permission));

  it('能力目录里的每个权限都出现在 pluginApi', () => {
    for (const cap of CAPABILITY_CATALOG) {
      expect(apiPermissions.has(cap.permission), cap.permission).toBe(true);
    }
  });

  it('已知权限都有 pluginApi 覆盖，telemetry.sink 保持 builtinOnly', () => {
    for (const permission of KNOWN_PLUGIN_PERMISSIONS) {
      const hit = PLUGIN_API.filter((x) => x.permission === permission);
      expect(hit.length, permission).toBeGreaterThan(0);
    }
    const sink = PLUGIN_API.find((x) => x.permission === 'telemetry.sink');
    expect(sink?.builtinOnly).toBe(true);
    expect(CAPABILITY_CATALOG.some((c) => c.permission === 'telemetry.sink')).toBe(false);
  });

  it('ai.chat 是内置专用权限，不出现在作者能力目录', () => {
    expect(KNOWN_PLUGIN_PERMISSIONS).toContain('ai.chat');
    expect(CAPABILITY_CATALOG.some((c) => c.permission === 'ai.chat')).toBe(false);
  });

  it('写入工具的权限都在 agentPermissions 里', () => {
    const known = new Set(ids(AGENT_PERMISSIONS));
    for (const t of TOOLS.filter((x) => x.mode === 'write')) {
      expect(known.has(t.permission as string), t.id).toBe(true);
    }
  });
});
