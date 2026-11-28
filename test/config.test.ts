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

import { loadConfig, unmatchedPolicies } from '../src/config.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

describe('review fixes: config', () => {
  it('rejects unknown keys such as a misspelled policy flag', () => {
    expect(() => parseConfig({ ...base, policies: { mail__x: { aproval: true } } })).toThrow(/aproval|Unrecognized/);
    expect(() => parseConfig({ ...base, polices: {} })).toThrow(/polices|Unrecognized/);
  });

  it('rejects duplicate upstream names', () => {
    expect(() => parseConfig({ upstreams: [base.upstreams[0], base.upstreams[0]] })).toThrow(/duplicate/i);
  });

  it('lists policy keys that match no tool', () => {
    const cfg = parseConfig({ ...base, policies: { send_email: { sideEffect: true }, 'mail__*': { approval: true } } });
    expect(unmatchedPolicies(cfg, ['mail__send_email'])).toEqual(['send_email']);
  });

  it('defaults a stdio upstream cwd to the config file directory', async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'sub');
    const cfg = await loadConfig(join(dir, 'gw.yaml'));
    expect(cfg.upstreams[0]).toMatchObject({ cwd: dir });
  });
});

describe('manifest config', () => {
  it('defaults onDrift to block and resolves the lockfile next to the config', async () => {
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'tollgate-cfg-'));
    writeFileSync(join(dir, 'gw.yaml'), 'upstreams:\n  - { name: mail, transport: stdio, command: node }\nmanifest:\n  lockfile: tollgate.lock.json\n');
    const cfg = await loadConfig(join(dir, 'gw.yaml'));
    expect(cfg.manifest).toEqual({ lockfile: join(dir, 'tollgate.lock.json'), onDrift: 'block' });
  });

  it('rejects an unknown onDrift mode', () => {
    expect(() => parseConfig({ ...base, manifest: { lockfile: 'x.json', onDrift: 'ignore' } })).toThrow(/onDrift/);
  });
});
