/**
 * 天气键：真实天气快照 → 行为词表里的一个键。
 *
 * 这是**唯一真源**。以前四处各写一份，而且已经走样了：
 * 渲染器 `when` 是 snow>storm>rain>wind，宿主触发也是这套，
 * 但 `pack-load/click.js` 只认 snow>rain——点击规则永远匹配不到 storm/wind。
 *
 * 顺序写死在这里：雪 > 雷暴 > 雨 > 风（≥30）> 晴。改这里就同时改所有调用方。
 */
export const WEATHER_KEYS = ['clear', 'rain', 'snow', 'storm', 'wind'] as const;
export type WeatherKey = (typeof WEATHER_KEYS)[number];

/** 风速达到这个值才算「风天」——粒子层与点击规则、when 条件共用同一个阈值。 */
export const WIND_KMH = 30;

export interface WeatherLike {
  rain?: boolean;
  snow?: boolean;
  storm?: boolean;
  wind?: number | null;
  stale?: boolean;
}

/**
 * 快照 → 键。`stale`（离线缓存）与空快照一律算 clear：
 * 「离线缓存」不是真实天气，不能拿它驱动行为。
 */
export function weatherKey(weather: WeatherLike | null | undefined): WeatherKey {
  if (!weather || weather.stale) return 'clear';
  if (weather.snow) return 'snow';
  if (weather.storm) return 'storm';
  if (weather.rain) return 'rain';
  if (typeof weather.wind === 'number' && Number.isFinite(weather.wind) && weather.wind >= WIND_KMH) {
    return 'wind';
  }
  return 'clear';
}

/**
 * 规则词表：交互规则只允许 `clear|rain|snow`（见 validate-interactions.ts），
 * 所以不能直接拿 5 值的行为词表去匹配——否则 storm 天里 `weather:["rain"]` 的规则会失效，
 * 而作者写「雨天」时显然希望雷暴也算。风天在规则里就是晴天。
 */
export const RULE_WEATHERS = ['clear', 'rain', 'snow'] as const;
export type RuleWeather = (typeof RULE_WEATHERS)[number];

export function ruleWeatherKey(weather: WeatherLike | null | undefined): RuleWeather {
  const key = weatherKey(weather);
  if (key === 'snow') return 'snow';
  if (key === 'rain' || key === 'storm') return 'rain';
  return 'clear';
}
