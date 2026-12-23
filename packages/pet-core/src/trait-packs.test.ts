import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadPack } from './loader.ts';

const root = fileURLToPath(new URL('../fixtures/trait-packs', import.meta.url));

describe('trait fixture packs', () => {
  for (const [variant, value] of [['low', 0], ['high', 1]] as const) {
    it(`loads ${variant} with sleep and traits=${value}`, () => {
      const loaded = loadPack(`${root}/${variant}`, { requireSprites: true });
      expect(loaded.manifest.id).toBe(`trait-${variant}`);
      expect(loaded.manifest.traits).toEqual({
        energy: value, clinginess: value, curiosity: value, laziness: value,
      });
      expect(loaded.manifest.animations.sleep).toBeDefined();
      expect(loaded.sprites?.sheets.sleep).toBeDefined();
    });
  }
});
