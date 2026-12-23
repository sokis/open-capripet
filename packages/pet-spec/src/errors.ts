export interface Issue {
  path: string;
  code: string;
  message: string;
}

export type Validation<T> =
  | { ok: true; value: T }
  | { ok: false; issues: Issue[] };

export const issue = (path: string, code: string, message: string): Issue => ({
  path,
  code,
  message,
});

export class PackSpecError extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super(issues.map((i) => `${i.path || '<root>'}: ${i.message}`).join('\n'));
    this.name = 'PackSpecError';
    this.issues = issues;
  }
}
