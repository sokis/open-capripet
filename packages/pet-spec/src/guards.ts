import type { Facing } from '@xpet/contracts';

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const isFacing = (v: unknown): v is Facing =>
  v === 'front' || v === 'left' || v === 'right';

/** 包内相对路径：不允许绝对路径、反斜杠、空段或 `..`。 */
export const isSafeRelativePath = (v: string): boolean => {
  if (!v || v.startsWith('/') || v.includes('\\')) return false;
  return !v.split('/').some((s) => s === '' || s === '..');
};
