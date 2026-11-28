import { callKey } from '../canonical.js';
import { refuse, type SessionMiddleware } from '../middleware.js';

type SessionState = { total: number; lastKey?: string; streak: number };

export function loopGuardMiddleware(opts: { repeatThreshold: number; maxCallsPerSession: number }): SessionMiddleware {
  const sessions = new Map<string, SessionState>();

  const mw = async (ctx: Parameters<SessionMiddleware>[0], next: Parameters<SessionMiddleware>[1]) => {
    let s = sessions.get(ctx.sessionId);
    if (!s) sessions.set(ctx.sessionId, (s = { total: 0, streak: 0 }));

    if (s.total >= opts.maxCallsPerSession) {
      ctx.meta.outcome = 'refused';
      ctx.meta.reason = 'limit';
      return refuse(`this session reached the limit of ${opts.maxCallsPerSession} tool calls. Stop and report to the user.`);
    }

    const key = callKey(ctx.tool.name, ctx.args);
    s.streak = s.lastKey === key ? s.streak + 1 : 1;
    s.lastKey = key;
    s.total++;

    if (s.streak >= opts.repeatThreshold) {
      ctx.meta.outcome = 'refused';
      ctx.meta.reason = 'loop';
      return refuse(
        `you made the same call ${s.streak} times in a row (${ctx.tool.name}). ` +
          'Repeating it will not help: stop and report to the user what is blocking you.',
      );
    }
    return next();
  };
  return Object.assign(mw, { forget: (id: string) => void sessions.delete(id) });
}
