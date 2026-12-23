import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zipSync } from 'fflate';
import { inspectDirectory } from './inspect.ts';

/** 把已通过静态校验的插件目录打成 .petplugin（zip），供分享或重新安装。 */
export function packPlugin(dirInput: string, outInput: string): { id: string; files: number; out: string } {
  const inspected = inspectDirectory(dirInput);
  const out = resolve(outInput);
  const entries: Record<string, Uint8Array> = {};
  for (const rel of inspected.files) {
    entries[rel] = new Uint8Array(readFileSync(join(inspected.root, rel)));
  }
  writeFileSync(out, zipSync(entries));
  return { id: inspected.manifest.id, files: inspected.files.length, out };
}
