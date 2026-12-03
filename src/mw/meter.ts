import type { SessionMiddleware } from '../middleware.js';

export type MeterMode = 'meta' | 'text';
export type Meter = { calls: number; maxCalls: number; elapsedMs: number };

/**
 * Tells the agent where it stands: calls made in this session, the session limit, time since the first call.
 * It reports state only and never says what to do; the agent decides. Placed outside the recorder, so
 * recordings and replays see the upstream result without the meter.
 */
export function meterMiddleware(opts: { mode: MeterMode; maxCallsPerSession: number; now?: () => number }): SessionMiddleware {
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, { calls: number; started: number }>();

  const mw = async (ctx: Parameters<SessionMiddleware>[0], next: Parameters<SessionMiddleware>[1]) => {
    let s = sessions.get(ctx.sessionId);
    if (!s) sessions.set(ctx.sessionId, (s = { calls: 0, started: now() }));
    s.calls++;
    const meter: Meter = { calls: s.calls, maxCalls: opts.maxCallsPerSession, elapsedMs: now() - s.started };
    const result = await next();
    ctx.meta.meter = meter;
    if (opts.mode === 'meta') return result;
    return { ...result, content: [...(result.content ?? []), { type: 'text' as const, text: `[mcp-tollgate] meter: ${formatMeter(meter)}` }] };
  };
  return Object.assign(mw, { forget: (id: string) => void sessions.delete(id) });
}

export function formatMeter(m: Meter): string {
  const sec = Math.floor(m.elapsedMs / 1000);
  const time = sec >= 60 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s` : `${sec}s`;
  return `call ${m.calls} of ${m.maxCalls} in this session, ${time} since the first call`;
}
