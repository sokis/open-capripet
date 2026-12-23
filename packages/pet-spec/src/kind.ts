/** 清单 kind：与 docs/architecture/taxonomy.md 对齐。缺省时按路径 / 调用方期望推断。 */
import { issue, type Issue } from './errors.ts';

export const CONTENT_KINDS = ['pack', 'skin', 'env', 'extension'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
export type ManifestKind = ContentKind | 'plugin';

const KIND_SET = new Set<string>([...CONTENT_KINDS, 'plugin']);

/**
 * 校验可选的 `kind` 字段。
 * 缺省 → 若提供 filePath 则 `inferKindFromPath`，否则采用 expected；
 * 写了但与 expected 不符 → E_KIND。
 * 返回规范化后的 kind（始终有值）。
 */
export function resolveManifestKind(
  input: Record<string, unknown>,
  expected: ManifestKind,
  issues: Issue[],
  filePath?: string,
): ManifestKind {
  const raw = input.kind;
  if (raw === undefined) {
    const inferred = filePath ? inferKindFromPath(filePath) : null;
    return inferred ?? expected;
  }
  if (typeof raw !== 'string' || !KIND_SET.has(raw)) {
    issues.push(issue('kind', 'E_KIND', `kind 必须是 ${[...KIND_SET].join(' / ')} 之一`));
    return expected;
  }
  if (raw !== expected) {
    issues.push(
      issue('kind', 'E_KIND', `kind 必须为 "${expected}"（缺省时按路径推断为 ${expected}）`),
    );
    return expected;
  }
  return expected;
}

/** 由清单路径推断 kind；无法识别时返回 null。 */
export function inferKindFromPath(filePath: string): ManifestKind | null {
  const p = filePath.replace(/\\/g, '/');
  if (/\/skins\/[^/]+\/skin\.json$/i.test(p)) return 'skin';
  if (/\/pack\.json$/i.test(p)) return 'pack';
  if (/\/env\.json$/i.test(p)) return 'env';
  if (/\/extension\.json$/i.test(p)) return 'extension';
  if (/\/plugin\.json$/i.test(p)) return 'plugin';
  return null;
}
