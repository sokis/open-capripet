import { issue, type Issue } from './errors.ts';
import { MAX_FRAME_DURATION_MS, MAX_STATE_FRAMES } from './types.ts';

/**
 * 校验可选的 frameDurationsMs（逐帧停留毫秒）。
 * - 缺省（undefined）合法；
 * - 必须是**非空**数字数组，每项为有限正数且不超过 MAX_FRAME_DURATION_MS；
 * - 给定 frameCount 时长度必须等于该状态帧数。
 *
 * 纯函数、零 I/O；pack.json / manifest v2 / 单图集三处共用同一套规则。
 */
export function validateFrameDurations(
  raw: unknown,
  path: string,
  issues: Issue[],
  opts: { frameCount?: number } = {},
): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    issues.push(issue(path, 'E_TYPE', 'frameDurationsMs 必须是数字数组'));
    return;
  }
  if (raw.length === 0) {
    issues.push(issue(path, 'E_COUNT', 'frameDurationsMs 不能为空数组'));
    return;
  }
  if (raw.length > MAX_STATE_FRAMES) {
    issues.push(issue(path, 'E_COUNT', `frameDurationsMs 不得超过 ${MAX_STATE_FRAMES} 项`));
  }
  if (opts.frameCount !== undefined && raw.length !== opts.frameCount) {
    issues.push(issue(path, 'E_COUNT', `frameDurationsMs 长度必须等于帧数 ${opts.frameCount}`));
  }
  for (const [i, value] of raw.entries()) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      issues.push(issue(`${path}[${i}]`, 'E_NUMBER', '每项必须是有限正数（毫秒）'));
    } else if (value > MAX_FRAME_DURATION_MS) {
      issues.push(issue(`${path}[${i}]`, 'E_NUMBER', `单帧时长不得超过 ${MAX_FRAME_DURATION_MS}ms`));
    }
  }
}
