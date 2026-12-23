import { describe, expect, it } from 'vitest';
import { weatherKey, ruleWeatherKey, WIND_KMH, WEATHER_KEYS, RULE_WEATHERS } from './weather.ts';

describe('weatherKey', () => {
  it('applies the fixed priority：snow > storm > rain > wind > clear', () => {
    expect(weatherKey({ snow: true, storm: true, rain: true, wind: 99 })).toBe('snow');
    expect(weatherKey({ storm: true, rain: true, wind: 99 })).toBe('storm');
    expect(weatherKey({ rain: true, wind: 99 })).toBe('rain');
    expect(weatherKey({ wind: 99 })).toBe('wind');
    expect(weatherKey({ wind: WIND_KMH })).toBe('wind');
    expect(weatherKey({ wind: WIND_KMH - 1 })).toBe('clear');
    expect(weatherKey(null)).toBe('clear');
    expect(weatherKey({})).toBe('clear');
  });

  it('treats a stale cache as no weather at all', () => {
    // 离线缓存不是「真实天气」：不能拿它驱动行为
    expect(weatherKey({ rain: true, stale: true })).toBe('clear');
  });

  it('only ever returns keys from the shared vocabulary', () => {
    const cases = [
      { snow: true }, { storm: true }, { rain: true }, { wind: 40 },
      { wind: 10 }, {}, null, undefined, { snow: false, rain: false },
    ];
    for (const c of cases) expect(WEATHER_KEYS).toContain(weatherKey(c as never));
  });
});

describe('ruleWeatherKey（交互规则词表：clear/rain/snow）', () => {
  it('storm 按「在下雨」算，wind 按晴天算', () => {
    expect(ruleWeatherKey({ storm: true, rain: true })).toBe('rain');
    expect(ruleWeatherKey({ storm: true })).toBe('rain');
    expect(ruleWeatherKey({ wind: 90 })).toBe('clear');
    expect(ruleWeatherKey({ snow: true })).toBe('snow');
    expect(ruleWeatherKey({ rain: true })).toBe('rain');
    expect(ruleWeatherKey(null)).toBe('clear');
  });

  it('只返回规则词表里的三个值', () => {
    for (const c of [{ snow: true }, { storm: true }, { rain: true }, { wind: 40 }, {}, null]) {
      expect(RULE_WEATHERS).toContain(ruleWeatherKey(c as never));
    }
  });
});
