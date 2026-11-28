import type { GatewayConfig } from './config.js';
import type { ManifestGuard } from './manifest.js';
import type { Middleware } from './middleware.js';
import { manifestMiddleware } from './mw/manifest.js';
import { loopGuardMiddleware } from './mw/loopGuard.js';
import { approvalMiddleware } from './mw/approval.js';
import { idempotencyMiddleware } from './mw/idempotency.js';

/** The policy part of the chain: what decides whether a call runs. Replays and evals use this alone. */
export function policyChain(cfg: GatewayConfig, guard?: ManifestGuard): Middleware[] {
  const loop = loopGuardMiddleware({ repeatThreshold: cfg.limits.loopRepeatThreshold, maxCallsPerSession: cfg.limits.maxCallsPerSession });
  const idem = idempotencyMiddleware({ windowMs: cfg.limits.idempotencyWindowMs });
  return [...(guard ? [manifestMiddleware(guard)] : []), loop, approvalMiddleware(), idem];
}
