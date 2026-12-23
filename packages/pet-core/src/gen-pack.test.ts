import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildCapricornPack, languagesFromPersonaNames } from './gen-pack.ts';
import { validatePack } from '@xpet/pet-spec';

const refUrl = new URL('../fixtures/capricorn-reference.v20.json', import.meta.url);
const reference = JSON.parse(readFileSync(refUrl, 'utf8'));

describe('buildCapricornPack', () => {
  it('converts every animation and assigns the four roles', () => {
    const pack = buildCapricornPack(reference);
    expect(validatePack(pack).ok).toBe(true);
    expect(Object.keys(pack.animations)).toHaveLength(Object.keys(reference.animations).length);
    expect(pack.animations.idle?.role).toBe('idle');
    expect(pack.animations.walk?.role).toBe('move');
    expect(pack.animations.drag?.role).toBe('drag');
    expect(pack.animations.drop?.role).toBe('drop');
    expect(pack.animations.drop?.fps).toBe(24);
    expect(pack.runtimeConfigVersion).toBe(reference.version);
  });

  it('keeps viewSets/bubble verbatim and adds capricorn minFps=8 as an additive override', () => {
    const pack = buildCapricornPack(reference);
    expect(pack.viewSets).toEqual(reference.viewSets);
    expect(pack.bubble).toEqual(reference.bubble);
    expect(pack.behaviors).toEqual({
      ...reference.behaviors,
      swim: { ...reference.behaviors.swim, minFps: 8 },
    });
    expect(pack.persona).toEqual({ name: '小羯', language: 'zh', dir: 'persona' });
  });

  it('derives languages from persona file names', () => {
    expect(languagesFromPersonaNames(['idle.txt', 'idle_en.txt'], 'zh')).toEqual(['zh', 'en']);
    expect(
      languagesFromPersonaNames(
        ['idle.txt', 'idle_en.txt', 'idle_ja.txt', 'idle_en.txt', 'README.md'],
        'zh',
      ),
    ).toEqual(['zh', 'en', 'ja']);
    expect(languagesFromPersonaNames(['idle.txt', 'walk.txt'], 'zh')).toEqual(['zh']);
  });

  it('declares languages only when more than one', () => {
    expect(buildCapricornPack(reference, ['zh', 'en']).persona.languages).toEqual(['zh', 'en']);
    expect(buildCapricornPack(reference, ['zh']).persona.languages).toBeUndefined();
    expect(buildCapricornPack(reference).persona.languages).toBeUndefined();
  });

  it('rejects config missing petName', () => {
    const config = { ...reference };
    delete config.petName;
    expect(() => buildCapricornPack(config)).toThrow(/petName/);
  });

  it('rejects config missing version', () => {
    const config = { ...reference };
    delete config.version;
    expect(() => buildCapricornPack(config)).toThrow(/version/);
  });

  it('rejects config missing animations', () => {
    const config = { ...reference };
    delete config.animations;
    expect(() => buildCapricornPack(config)).toThrow(/animations/);
  });

  it('keeps the frozen v20 reference byte-identical', () => {
    const hash = createHash('sha256').update(readFileSync(refUrl)).digest('hex');
    expect(hash).toBe('cebfaa6d5e68324112a367bae5c8cd87ece2244b5b6c97e9d6d381b100528a8a');
  });
});
