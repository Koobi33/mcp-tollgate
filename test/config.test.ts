import { describe, it, expect } from 'vitest';
import { parseConfig, policyFor } from '../src/config.js';

const base = { upstreams: [{ name: 'mail', transport: 'stdio', command: 'node' }] };

describe('parseConfig', () => {
  it('applies default limits', () => {
    const cfg = parseConfig(base);
    expect(cfg.limits).toEqual({ maxCallsPerSession: 50, loopRepeatThreshold: 3, idempotencyWindowMs: 600000 });
    expect(cfg.policies).toEqual({});
  });

  it('rejects upstream names containing the reserved separator', () => {
    expect(() => parseConfig({ upstreams: [{ name: 'my__mail', transport: 'stdio', command: 'node' }] }))
      .toThrow(/upstreams\.0\.name/);
  });

  it('rejects an http upstream without url', () => {
    expect(() => parseConfig({ upstreams: [{ name: 'x', transport: 'http' }] })).toThrow(/url/);
  });
});

describe('policyFor', () => {
  const cfg = parseConfig({
    ...base,
    policies: { 'mail__*': { approval: true }, 'mail__send_email': { sideEffect: true } },
  });

  it('matches a glob on the tool part', () => {
    expect(policyFor(cfg, 'mail__list_inbox')).toMatchObject({ approval: true });
  });

  it('prefers an exact key over a glob', () => {
    expect(policyFor(cfg, 'mail__send_email')).toMatchObject({ sideEffect: true });
    expect(policyFor(cfg, 'mail__send_email').approval).toBeUndefined();
  });

  it('defaults maxAttemptsPerSession to 2 for side-effect tools', () => {
    expect(policyFor(cfg, 'mail__send_email').maxAttemptsPerSession).toBe(2);
  });

  it('returns an empty policy for unknown tools', () => {
    expect(policyFor(cfg, 'other__x')).toEqual({});
  });
});
