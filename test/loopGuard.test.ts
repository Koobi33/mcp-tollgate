import { describe, it, expect } from 'vitest';
import { loopGuardMiddleware } from '../src/mw/loopGuard.js';
import { makeCtx } from './helpers/ctx.js';
import { text } from './helpers/fakeServer.js';

const ok = async () => text('ok');

describe('loopGuardMiddleware', () => {
  it('refuses the call that reaches the repeat threshold', async () => {
    const mw = loopGuardMiddleware({ repeatThreshold: 3, maxCallsPerSession: 50 });
    const call = () => makeCtx({ name: 'web__search', args: { q: 'x' } });
    expect((await mw(call(), ok)).isError).toBeFalsy();
    expect((await mw(call(), ok)).isError).toBeFalsy();
    const ctx3 = call();
    const res = await mw(ctx3, ok);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/same call 3 times in a row/);
    expect(ctx3.meta).toMatchObject({ outcome: 'refused', reason: 'loop' });
  });

  it('resets the streak after a different call', async () => {
    const mw = loopGuardMiddleware({ repeatThreshold: 3, maxCallsPerSession: 50 });
    const a = () => makeCtx({ name: 'web__search', args: { q: 'x' } });
    const b = () => makeCtx({ name: 'web__search', args: { q: 'y' } });
    for (const ctx of [a(), a(), b(), a(), a()]) expect((await mw(ctx, ok)).isError).toBeFalsy();
  });

  it('refuses calls beyond the per-session limit', async () => {
    const mw = loopGuardMiddleware({ repeatThreshold: 3, maxCallsPerSession: 50 });
    for (let i = 0; i < 50; i++) expect((await mw(makeCtx({ args: { i } }), ok)).isError).toBeFalsy();
    const ctx = makeCtx({ args: { i: 50 } });
    const res = await mw(ctx, ok);
    expect(res.isError).toBe(true);
    expect(ctx.meta).toMatchObject({ outcome: 'refused', reason: 'limit' });
  });

  it('keeps sessions independent', async () => {
    const mw = loopGuardMiddleware({ repeatThreshold: 2, maxCallsPerSession: 50 });
    expect((await mw(makeCtx({ sessionId: 's1' }), ok)).isError).toBeFalsy();
    expect((await mw(makeCtx({ sessionId: 's2' }), ok)).isError).toBeFalsy();
  });
});

describe('review fixes: loop guard', () => {
  it('forgets a closed session', async () => {
    const mw = loopGuardMiddleware({ repeatThreshold: 2, maxCallsPerSession: 50 });
    await mw(makeCtx({ args: {} }), ok);
    mw.forget('s1');
    expect((await mw(makeCtx({ args: {} }), ok)).isError).toBeFalsy();
  });
});
