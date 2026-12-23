import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PackSpecError,
  issue,
  validateEnv,
  validateEnvAgainstPack,
  type EnvManifest,
  type Issue,
  type PackManifest,
} from '@xpet/pet-spec';

const MAX_ENV_BYTES = 1024 * 1024;

export interface LoadedEnv {
  env: EnvManifest;
  dir: string;
}

export interface EnvLoadResult {
  envs: LoadedEnv[];
  issues: Issue[];
}

const prefixIssues = (issues: Issue[], prefix: string): Issue[] =>
  issues.map((i) => ({ ...i, path: `${prefix}/${i.path}`.replace(/\/$/, '') }));

export function loadEnvsFrom(roots: string[], pack: PackManifest): EnvLoadResult {
  const envs: LoadedEnv[] = [];
  const issues: Issue[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    let names: string[];
    try {
      names = readdirSync(root).sort();
    } catch (error) {
      issues.push(issue(root, 'E_IO', `无法读取情境目录：${(error as Error).message}`));
      continue;
    }
    for (const name of names) {
      const dir = join(root, name);
      const file = join(dir, 'env.json');
      if (!existsSync(file)) continue;
      const rel = `${name}/env.json`;
      try {
        const st = statSync(file);
        if (st.size > MAX_ENV_BYTES) {
          issues.push(issue(rel, 'E_FILE_SIZE', 'env.json 超过 1MB'));
          continue;
        }
        const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
        const result = validateEnv(raw, { path: file });
        if (!result.ok) {
          issues.push(...prefixIssues(result.issues, name));
          continue;
        }
        if (result.value.id !== name) {
          issues.push(issue(rel, 'E_ENV_ID', `id 必须等于目录名 ${name}`));
          continue;
        }
        const cross = validateEnvAgainstPack(result.value, pack);
        if (cross.length) {
          issues.push(...prefixIssues(cross, name));
          continue;
        }
        if (seen.has(result.value.id)) {
          issues.push(issue(rel, 'E_ENV_DUP', '情境 id 重复，保留先加载者'));
          continue;
        }
        seen.add(result.value.id);
        envs.push({ env: result.value, dir });
      } catch (error) {
        if (error instanceof PackSpecError) {
          issues.push(...prefixIssues(error.issues, name));
        } else {
          issues.push(issue(rel, 'E_JSON', `env.json 无法解析：${(error as Error).message}`));
        }
      }
    }
  }

  return { envs, issues };
}

export function filterEnvs(
  envs: EnvManifest[],
  opts: { disabled?: string[]; manualEnv?: string | null } = {},
): EnvManifest[] {
  const disabled = new Set(opts.disabled ?? []);
  const list = envs.filter((env) => !disabled.has(env.id));
  return opts.manualEnv ? list.filter((env) => env.id === opts.manualEnv) : list;
}
