import { describe, expect, it } from 'vitest';
import { validateManifest } from './manifest.ts';

const base = () => ({
  kind: 'plugin', id: 'focus-coach', name: '专注教练', version: '1.0.0', apiVersion: 1, main: 'main.js',
  capabilities: ['assistant.task'], permissions: ['assistant.task', 'notify.bubble'],
});

interface ValidContributions {
  commands: Array<{ id: string; label: string }>;
  botTools: Array<{
    id: string; label: string; description: string; command: string;
    parameters: Record<string, any>; risk?: string; policy?: string;
  }>;
}

const valid = (): ValidContributions => ({
  commands: [{ id: 'createFocusTask', label: '创建专注任务' }],
  botTools: [{
    id: 'createFocusTask', label: '创建专注任务', description: '创建一个专注任务', command: 'createFocusTask',
    parameters: {
      type: 'object', properties: { title: { type: 'string' }, dueMin: { type: 'number', minimum: 1 } }, required: ['title'],
    },
    risk: 'low', policy: 'allow',
  }],
});

describe('插件 contributions 契约', () => {
  it('合法 commands + botTools 被校验、透传且不被静默丢弃', () => {
    const result = validateManifest({ ...base(), contributions: valid() });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const contributions = result.value.contributions;
      expect(contributions?.commands?.[0]?.id).toBe('createFocusTask');
      expect(contributions?.botTools?.[0]?.command).toBe('createFocusTask');
      expect(contributions?.botTools?.[0]?.parameters).toMatchObject({ type: 'object' });
    }
  });

  it('拒绝未声明 command 引用、重复 id 与非法 schema', () => {
    const missing = valid();
    missing.botTools[0]!.command = 'missing';
    expect(validateManifest({ ...base(), contributions: missing })).toMatchObject({ ok: false });
    const duplicate = valid();
    duplicate.commands.push({ ...duplicate.commands[0]! });
    expect(validateManifest({ ...base(), contributions: duplicate })).toMatchObject({ ok: false });
    const dupTool = valid();
    dupTool.botTools.push({ ...dupTool.botTools[0]! });
    expect(validateManifest({ ...base(), contributions: dupTool })).toMatchObject({ ok: false });
    const schema = valid();
    schema.botTools[0]!.parameters = { type: 'object', properties: { title: { type: 'string', secret: true } } };
    expect(validateManifest({ ...base(), contributions: schema })).toMatchObject({ ok: false });
  });

  it('拒绝非法 risk / policy、缺 command、空 label 与 required 未声明字段', () => {
    const risk = valid();
    risk.botTools[0]!.risk = 'extreme';
    expect(validateManifest({ ...base(), contributions: risk })).toMatchObject({ ok: false });
    const policy = valid();
    policy.botTools[0]!.policy = 'never';
    expect(validateManifest({ ...base(), contributions: policy })).toMatchObject({ ok: false });
    const noCommand = valid();
    delete (noCommand.botTools[0] as { command?: string }).command;
    expect(validateManifest({ ...base(), contributions: noCommand })).toMatchObject({ ok: false });
    const empty = valid();
    empty.commands[0]!.label = '   ';
    expect(validateManifest({ ...base(), contributions: empty })).toMatchObject({ ok: false });
    const badRequired = valid();
    badRequired.botTools[0]!.parameters.required = ['nope'];
    expect(validateManifest({ ...base(), contributions: badRequired })).toMatchObject({ ok: false });
    const notObject = valid();
    notObject.botTools[0]!.parameters = { type: 'string' };
    expect(validateManifest({ ...base(), contributions: notObject })).toMatchObject({ ok: false });
    const requiredWithoutProps = valid();
    requiredWithoutProps.botTools[0]!.parameters = { type: 'object', required: ['title'] };
    expect(validateManifest({ ...base(), contributions: requiredWithoutProps })).toMatchObject({ ok: false });
  });

  it('拒绝超量、未知字段与危险字段名', () => {
    const unknown = { ...valid(), extra: true };
    expect(validateManifest({ ...base(), contributions: unknown })).toMatchObject({ ok: false });
    const tooManyCommands = valid();
    for (let i = 0; i < 9; i += 1) tooManyCommands.commands.push({ id: `c${i}`, label: `命令${i}` });
    expect(validateManifest({ ...base(), contributions: tooManyCommands })).toMatchObject({ ok: false });
    const tooManyTools = valid();
    for (let i = 0; i < 9; i += 1) tooManyTools.botTools.push({ ...tooManyTools.botTools[0]!, id: `t${i}`, command: 'createFocusTask' });
    expect(validateManifest({ ...base(), contributions: tooManyTools })).toMatchObject({ ok: false });
    const proto = valid();
    proto.botTools[0]!.parameters.properties = JSON.parse('{"__proto__":{"type":"object"}}');
    expect(validateManifest({ ...base(), contributions: proto })).toMatchObject({ ok: false });
  });
});
