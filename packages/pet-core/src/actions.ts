import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PackSpecError,
  issue,
  validateActions,
  type ActionSpec,
  type ActionsFile,
} from '@xpet/pet-spec';

const MAX_BYTES = 128 * 1024;
const EMPTY: ActionsFile = { specVersion: 1, actions: [] };

/** 读取并校验包级 actions.json；缺失时返回空目录（旧包保持可用）。 */
export function loadActions(root: string): ActionsFile {
  const file = join(root, 'actions.json');
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return { ...EMPTY, actions: [] };
  }
  if (size > MAX_BYTES) {
    throw new PackSpecError([issue('actions.json', 'E_ACT_SIZE', `actions.json 超过 ${MAX_BYTES} 字节`)]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new PackSpecError([
      issue('actions.json', 'E_ACT_JSON', `无法解析：${(error as Error).message}`),
    ]);
  }
  const result = validateActions(parsed);
  if (!result.ok) throw new PackSpecError(result.issues);
  return result.value ?? EMPTY;
}

/** 目录查询：未知 id 返回 null，调用方必须拒绝，不能回退到任意状态。 */
export function findAction(actions: ActionSpec[], id: string): ActionSpec | null {
  return actions.find((a) => a.id === id) ?? null;
}
