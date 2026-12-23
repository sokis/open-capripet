import type { PermissionSetLike } from './types.ts';

/** 默认拒绝：只持有显式授予的权限。 */
export class PermissionSet implements PermissionSetLike {
  private readonly granted: Set<string>;

  constructor(granted: readonly string[] = []) {
    this.granted = new Set(granted);
  }

  has(permission: string): boolean {
    return this.granted.has(permission);
  }

  list(): string[] {
    return [...this.granted];
  }
}

/** 插件声明里的未知权限直接拒绝，避免拼写错误变成静默放行。 */
export function unknownPermissions(
  requested: readonly string[],
  known: readonly string[],
): string[] {
  const allow = new Set(known);
  return requested.filter((p) => !allow.has(p));
}
