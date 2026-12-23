import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadExtension } from './extension.ts';
import { loadPack } from './loader.ts';

const ROOT = new URL('../../../', import.meta.url);
const BASE = loadPack(fileURLToPath(new URL('packs/capricorn', ROOT)), { requireSprites: true });
const hasExtensions = existsSync(new URL('extensions/', ROOT));

describe.skipIf(!hasExtensions)('builtin DLC stories', () => {
  for (const id of ['poseidon-dlc', 'companion-dlc', 'fantasy-dlc']) {
    it(`${id} has a valid story covering its actions`, () => {
      const ext = loadExtension(BASE, id, fileURLToPath(new URL(`extensions/${id}`, ROOT)));
      expect(ext.storyError).toBeNull();
      expect(ext.story).not.toBeNull();
      const actionIds = new Set(ext.actions.actions.map((a) => a.id));
      // 内置剧情是「清单」不是循环：每个动作恰好一步，避免用户看到
      // 「1. 比心 2. 比心 3. 转圈 4. 转圈」这种重复步骤（2026-12-05 用户反馈）。
      const stepActions = ext.story!.steps.map((s) => s.action);
      expect(new Set(stepActions).size).toBe(stepActions.length);
      for (const id of actionIds) expect(stepActions).toContain(id);
      for (const step of ext.story!.steps) expect(actionIds.has(step.action)).toBe(true);
    });
  }
});
