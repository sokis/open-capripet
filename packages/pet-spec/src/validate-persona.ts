import { issue, type Issue } from './errors.ts';
import { isObject, isSafeRelativePath } from './guards.ts';
import type { PersonaSpec } from './types.ts';

const LANG = /^[a-z]{2}$/;

export function validatePersonaMeta(raw: unknown): Issue[] {
  if (!isObject(raw)) return [issue('persona', 'E_PERSONA', '必须是对象')];
  const issues: Issue[] = [];
  for (const key of ['name', 'language'] as const) {
    if (typeof raw[key] !== 'string' || !raw[key]) {
      issues.push(issue(`persona.${key}`, 'E_PERSONA', '必须是非空字符串'));
    }
  }
  if (typeof raw.language === 'string' && !LANG.test(raw.language)) {
    issues.push(issue('persona.language', 'E_PERSONA', '必须是两位小写语言码'));
  }
  if (typeof raw.dir !== 'string' || raw.dir === '.' || !isSafeRelativePath(raw.dir)) {
    // E_PATH 是路径安全错误族，与 validate-skin / validate-manifest 一致
    issues.push(issue('persona.dir', 'E_PATH', '必须是包内相对路径'));
  }
  if (raw.address !== undefined && (typeof raw.address !== 'string' || !raw.address.trim())) {
    issues.push(issue('persona.address', 'E_PERSONA', '必须是非空字符串'));
  }
  if (raw.languages !== undefined) {
    if (!Array.isArray(raw.languages) || raw.languages.length === 0) {
      issues.push(issue('persona.languages', 'E_PERSONA', '必须是非空数组'));
    } else {
      const langs = raw.languages;
      if (langs.some((l) => typeof l !== 'string' || !LANG.test(l))) {
        issues.push(issue('persona.languages', 'E_PERSONA', '每项必须是两位小写语言码'));
      }
      if (new Set(langs).size !== langs.length) {
        issues.push(issue('persona.languages', 'E_PERSONA', '不能重复'));
      }
      if (typeof raw.language === 'string' && !langs.includes(raw.language)) {
        issues.push(issue('persona.languages', 'E_PERSONA', '必须包含默认 language'));
      }
    }
  }
  return issues;
}

export function personaFileName(state: string, language: string, defaultLanguage: string): string {
  return language === defaultLanguage ? `${state}.txt` : `${state}_${language}.txt`;
}

// 前置：persona 已通过 validatePersonaMeta（dir 路径安全、languages 合法非空）。
export function validatePersonaFiles(
  persona: PersonaSpec,
  states: string[],
  files: string[],
): Issue[] {
  const langs = persona.languages ?? [persona.language];
  const present = new Set(files);
  const issues: Issue[] = [];
  for (const lang of langs) {
    for (const state of states) {
      const rel = `${persona.dir}/${personaFileName(state, lang, persona.language)}`;
      if (!present.has(rel)) {
        issues.push(issue(rel, 'E_PERSONA_MISSING', `缺少 ${lang} 语言的状态 ${state} 台词`));
      }
    }
  }
  return issues;
}
