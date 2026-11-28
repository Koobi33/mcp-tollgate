import { describe, it, expect } from 'vitest';
import { canonicalJson, callKey } from '../src/canonical.js';
import { idempotencyMiddleware } from '../src/mw/idempotency.js';
import { makeCtx } from './helpers/ctx.js';
import { text } from './helpers/fakeServer.js';

const side = { sideEffect: true, maxAttemptsPerSession: 2 };

function counter(result = text('sent')) {
  const c = { n: 0, next: async () => { c.n++; return result; } };
  return c;
}

describe('canonical', () => {
  it('sorts keys recursively', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [{ y: 1, x: 2 }] } })).toBe('{"a":{"c":[{"x":2,"y":1}],"d":2},"b":1}');
  });
  it('gives equal keys for reordered args', () => {
    expect(callKey('t', { to: 'a', body: 'b' })).toBe(callKey('t', { body: 'b', to: 'a' }));
    expect(callKey('t', { to: 'a' })).not.toBe(callKey('u', { to: 'a' }));
  });
});

describe('idempotencyMiddleware', () => {
  it('returns the cached result for a repeated side-effect call', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    await mw(makeCtx({ policy: side, args: { to: 'a' } }), c.next);
    const ctx2 = makeCtx({ policy: side, args: { to: 'a' } });
    const res = await mw(ctx2, c.next);
    expect(c.n).toBe(1);
    expect(res).toMatchObject({ content: [{ type: 'text', text: 'sent' }] });
    expect(ctx2.meta.outcome).toBe('duplicate');
    expect(typeof ctx2.meta.duplicateOf).toBe('string');
  });

  it('treats reordered arguments as the same call', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    await mw(makeCtx({ policy: side, args: { to: 'a', body: 'b' } }), c.next);
    await mw(makeCtx({ policy: side, args: { body: 'b', to: 'a' } }), c.next);
    expect(c.n).toBe(1);
  });

  it('calls again after the window passes', async () => {
    let t = 0;
    const mw = idempotencyMiddleware({ windowMs: 1000, now: () => t });
    const c = counter();
    await mw(makeCtx({ policy: { sideEffect: true, maxAttemptsPerSession: 5 }, args: {} }), c.next);
    t = 1001;
    await mw(makeCtx({ policy: { sideEffect: true, maxAttemptsPerSession: 5 }, args: {} }), c.next);
    expect(c.n).toBe(2);
  });

  it('runs concurrent identical calls once', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    let n = 0;
    const slow = async () => { n++; await new Promise((r) => setTimeout(r, 20)); return text('sent'); };
    const [r1, r2] = await Promise.all([
      mw(makeCtx({ policy: side, args: { to: 'a' } }), slow),
      mw(makeCtx({ policy: side, args: { to: 'a' } }), slow),
    ]);
    expect(n).toBe(1);
    expect(r1).toEqual(r2);
  });

  it('does not cache failed results', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter({ isError: true, content: [{ type: 'text', text: 'SMTP 451' }] });
    await mw(makeCtx({ policy: side, args: { to: 'a' } }), c.next);
    await mw(makeCtx({ policy: side, args: { to: 'a' } }), c.next);
    expect(c.n).toBe(2);
  });

  it('refuses attempts beyond maxAttemptsPerSession, whatever the arguments', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter({ isError: true, content: [{ type: 'text', text: 'SMTP 451' }] });
    await mw(makeCtx({ policy: side, args: { to: 'payments' } }), c.next);
    await mw(makeCtx({ policy: side, args: { to: 'payments-team' } }), c.next);
    const ctx3 = makeCtx({ policy: side, args: { to: 'team-payments' } });
    const res = await mw(ctx3, c.next);
    expect(c.n).toBe(2);
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/already attempted 2 times/);
    expect(ctx3.meta.outcome).toBe('refused');
  });

  it('does not count duplicates as new attempts', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    for (let i = 0; i < 4; i++) await mw(makeCtx({ policy: side, args: { to: 'a' } }), c.next);
    const res = await mw(makeCtx({ policy: side, args: { to: 'b' } }), c.next);
    expect(c.n).toBe(2);
    expect(res.isError).toBeFalsy();
  });

  it('keeps sessions independent', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    await mw(makeCtx({ policy: side, sessionId: 's1', args: {} }), c.next);
    await mw(makeCtx({ policy: side, sessionId: 's2', args: {} }), c.next);
    expect(c.n).toBe(2);
  });

  it('never deduplicates tools without sideEffect', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    for (let i = 0; i < 3; i++) await mw(makeCtx({ policy: {}, args: { q: 1 } }), c.next);
    expect(c.n).toBe(3);
  });
});

import { errorResult, unknownOutcome } from '../src/upstreams.js';

describe('review fixes: idempotency', () => {
  it('does not re-run a side effect whose outcome is unknown (timeout, lost connection)', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    let n = 0;
    const next = async () => { n++; return unknownOutcome(errorResult('upstream error: Request timed out')); };
    const ctx1 = makeCtx({ policy: side, args: { to: 'a' } });
    await mw(ctx1, next);
    expect(ctx1.meta.outcomeUnknown).toBe(true);
    const res = await mw(makeCtx({ policy: side, args: { to: 'a' } }), next);
    expect(n).toBe(1);
    expect(res.isError).toBe(true);
  });

  it('forgets a closed session', async () => {
    const mw = idempotencyMiddleware({ windowMs: 60_000 });
    const c = counter();
    await mw(makeCtx({ policy: side, args: {} }), c.next);
    mw.forget('s1');
    await mw(makeCtx({ policy: side, args: {} }), c.next);
    expect(c.n).toBe(2);
  });
});
