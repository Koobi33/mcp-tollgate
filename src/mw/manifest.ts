import { refuse, type Middleware } from '../middleware.js';
import type { ManifestGuard } from '../manifest.js';

/** Refuses calls to tools that drifted from the lockfile (block mode). */
export function manifestMiddleware(guard: ManifestGuard): Middleware {
  return async (ctx, next) => {
    if (guard.allows(ctx.tool)) return next();
    ctx.meta.outcome = 'refused';
    ctx.meta.reason = 'manifest_drift';
    return refuse(`${guard.drift(ctx.tool)}; a person has to review the new version before it can run.`);
  };
}
