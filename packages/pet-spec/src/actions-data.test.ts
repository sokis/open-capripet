import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateActions } from './validate-actions.ts';

const FILES = [
  '../../../packs/capricorn/actions.json',
  '../../../extensions/companion-dlc/actions.json',
  '../../../extensions/poseidon-dlc/actions.json',
  '../../../extensions/fantasy-dlc/actions.json',
].filter((rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url))));

describe('内置动作数据符合 ActionSpec', () => {
  for (const rel of FILES) {
    it(rel, () => {
      const file = fileURLToPath(new URL(rel, import.meta.url));
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      const r = validateActions(raw);
      expect(r.ok, r.ok ? '' : JSON.stringify(r.issues)).toBe(true);
      if (r.ok) {
        const autonomous = r.value.actions.filter((a) => a.autonomous);
        for (const a of autonomous) expect(a.intents?.length, a.id).toBeGreaterThan(0);
      }
    });
  }
});
