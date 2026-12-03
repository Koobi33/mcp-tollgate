import { describe, it, expect } from 'vitest';
import { meterMiddleware } from '../src/mw/meter.js';
import { makeCtx } from './helpers/ctx.js';
import { text } from './helpers/fakeServer.js';

const ok = async () => text('ok');

describe('meterMiddleware', () => {
  it('reports call count, the session limit and elapsed time in meta', async () => {
    let now = 1_000;
    const mw = meterMiddleware({ mode: 'meta', maxCallsPerSession: 50, now: () => now });
    await mw(makeCtx(), ok);
    now += 65_000;
    const ctx = makeCtx();
    const res = await mw(ctx, ok);
    expect(ctx.meta.meter).toEqual({ calls: 2, maxCalls: 50, elapsedMs: 65_000 });
    expect(res.content).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('in text mode appends one line the model can read, and states facts only', async () => {
    let now = 0;
    const mw = meterMiddleware({ mode: 'text', maxCallsPerSession: 50, now: () => now });
    await mw(makeCtx(), ok);
    now = 185_000;
    const res = await mw(makeCtx(), ok);
    expect(res.content).toHaveLength(2);
    expect(res.content[1]).toEqual({ type: 'text', text: '[mcp-tollgate] meter: call 2 of 50 in this session, 3m 05s since the first call' });
  });

  it('counts refused calls too, so the numbers match the loop guard', async () => {
    const mw = meterMiddleware({ mode: 'meta', maxCallsPerSession: 5, now: () => 0 });
    await mw(makeCtx(), async () => ({ isError: true, content: [{ type: 'text', text: 'refused' }] }));
    const ctx = makeCtx();
    await mw(ctx, ok);
    expect(ctx.meta.meter).toMatchObject({ calls: 2 });
  });

  it('keeps sessions apart and forgets closed ones', async () => {
    const mw = meterMiddleware({ mode: 'meta', maxCallsPerSession: 50, now: () => 0 });
    await mw(makeCtx({ sessionId: 'a' }), ok);
    const b = makeCtx({ sessionId: 'b' });
    await mw(b, ok);
    expect(b.meta.meter).toMatchObject({ calls: 1 });
    mw.forget('a');
    const a = makeCtx({ sessionId: 'a' });
    await mw(a, ok);
    expect(a.meta.meter).toMatchObject({ calls: 1 });
  });
});
