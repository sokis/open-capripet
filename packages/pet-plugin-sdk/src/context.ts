/**
 * 插件作者可用的 `ctx` 类型。
 * 权限未授予时对应命名空间在运行时根本不存在，这里用可选属性表达。
 */
import type { SettingValue } from './settings.ts';

export type Tone = 'calm' | 'curious' | 'warn';

export interface WeatherSnapshot {
  desc: string;
  temp: number | null;
  rain: boolean;
  snow: boolean;
  storm: boolean;
  wind: number | null;
}

export interface PluginTask {
  id: string;
  title: string;
  status: 'open' | 'done' | 'failed';
  dueAt: number | null;
}

export interface PluginTaskInput {
  title: string;
  dueMin?: number;
}

export interface TrayItemOptions {
  id: string;
  label: string;
  enabled?: boolean;
  onClick?: () => void;
}

export interface PetPluginContext {
  readonly id: string;
  log(message: string): void;
  onDispose(fn: () => void): void;
  tray?: {
    addItem(item: TrayItemOptions): { id: string } | undefined;
    removeItem(id: string): void;
    updateItem(id: string, patch: { label?: string; enabled?: boolean }): void;
  };
  pet?: { bubble(text: string, opts?: { tone?: Tone }): void };
  storage?: { get(key: string): string | null; set(key: string, value: string): void };
  timer?: { after(ms: number, fn: () => void): number; clear(id: number): void };
  events?: {
    on(topic: string, fn: (payload: unknown) => void): void;
    emit(topic: string, payload?: unknown): void;
  };
  weather?: {
    current(): WeatherSnapshot | null;
    overlay?(kind: 'rain' | 'snow' | null, intensity?: 'light' | 'medium' | 'heavy'): void;
  };
  task?: {
    add(input: PluginTaskInput): string;
    list(): PluginTask[];
    complete(id: string): void;
    fail(id: string): void;
  };
  settings?: {
    get(key: string): SettingValue | null;
    onChange(fn: () => void): void;
  };
}

export type PluginBody = (ctx: PetPluginContext) => void | (() => void);

/** 作者侧纯类型辅助：让编辑器推断 `ctx`，运行时不产生任何行为。 */
export function definePlugin(body: PluginBody): PluginBody {
  return body;
}
