import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { callKey } from '../canonical.js';
import { refuse, type SessionMiddleware } from '../middleware.js';
import { isUnknownOutcome } from '../upstreams.js';
import { DEFAULT_MAX_ATTEMPTS } from '../config.js';

type Entry = { at: number; result: Promise<CallToolResult> };
type SessionState = { calls: Map<string, Entry>; attempts: Map<string, number> };

export function idempotencyMiddleware(opts: { windowMs: number; now?: () => number }): SessionMiddleware {
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, SessionState>();
  const state = (id: string) => {
    let s = sessions.get(id);
    if (!s) sessions.set(id, (s = { calls: new Map(), attempts: new Map() }));
    return s;
  };

  const mw = async (ctx: Parameters<SessionMiddleware>[0], next: Parameters<SessionMiddleware>[1]) => {
    if (!ctx.policy.sideEffect) return next();
    const s = state(ctx.sessionId);
    for (const [k, e] of s.calls) if (now() - e.at > opts.windowMs) s.calls.delete(k);
    const key = callKey(ctx.tool.name, ctx.args);
    const prev = s.calls.get(key);
    if (prev && now() - prev.at <= opts.windowMs) {
      ctx.meta.outcome = 'duplicate';
      ctx.meta.duplicateOf = new Date(prev.at).toISOString();
      return prev.result;
    }

    const max = ctx.policy.maxAttemptsPerSession ?? DEFAULT_MAX_ATTEMPTS;
    const attempts = s.attempts.get(ctx.tool.name) ?? 0;
    if (attempts >= max) {
      ctx.meta.outcome = 'refused';
      ctx.meta.reason = 'max_attempts';
      return refuse(
        `${ctx.tool.name} was already attempted ${attempts} times this session. ` +
          'Do not try again with different arguments; tell the user what happened.',
      );
    }
    s.attempts.set(ctx.tool.name, attempts + 1);

    const entry: Entry = { at: now(), result: next() };
    s.calls.set(key, entry);
    const result = await entry.result.catch((e) => {
      s.calls.delete(key);
      throw e;
    });
    if (result.isError && isUnknownOutcome(result)) {
      // The side effect may have happened: keep the entry so a retry can't run it again.
      ctx.meta.outcomeUnknown = true;
    } else if (result.isError && s.calls.get(key) === entry) {
      s.calls.delete(key);
    }
    return result;
  };
  return Object.assign(mw, { forget: (id: string) => void sessions.delete(id) });
}
