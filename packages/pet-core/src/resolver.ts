import { matchesEnv, sortEnvs, type EnvContext, type EnvManifest } from '@xpet/pet-spec';

export class EnvResolver {
  private readonly activeSince = new Map<string, number>();
  private readonly defaultMinActiveMs: number;

  constructor(opts: { minActiveMs?: number } = {}) {
    this.defaultMinActiveMs = opts.minActiveMs ?? 120000;
  }

  resolve(envs: EnvManifest[], ctx: EnvContext): EnvManifest[] {
    const now = ctx.now.getTime();
    const ids = new Set(envs.map((e) => e.id));
    for (const id of [...this.activeSince.keys()]) {
      if (!ids.has(id)) this.activeSince.delete(id);
    }

    const active: EnvManifest[] = [];
    for (const env of envs) {
      if (matchesEnv(env, ctx)) {
        this.activeSince.set(env.id, now);
        active.push(env);
        continue;
      }
      const since = this.activeSince.get(env.id);
      if (since !== undefined) {
        const hold = env.minActiveMs ?? this.defaultMinActiveMs;
        if (now - since < hold) active.push(env);
        else this.activeSince.delete(env.id);
      }
    }

    return sortEnvs(active);
  }

  reset(): void {
    this.activeSince.clear();
  }
}
