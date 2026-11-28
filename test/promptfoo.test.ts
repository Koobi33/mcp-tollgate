import { describe, it, expect, afterAll } from 'vitest';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseConfig } from '../src/config.js';
import { toPromptfoo } from '../src/promptfoo.js';
import TollgateProvider from '../src/promptfoo-provider.js';
import type { CallRecord } from '../src/recording.js';

const rec = (tool: string, text: string, extra: Partial<CallRecord> = {}): CallRecord => ({
  v: 1, ts: '2026-11-28T00:00:00.000Z', sessionId: 's1', tool, args: {}, outcome: 'ok', durationMs: 1,
  result: { isError: false, content: [{ type: 'text', text }] }, ...extra,
});

const cfgPath = join(process.cwd(), 'examples/gateway.yaml');
const cfg = parseConfig({
  upstreams: [{ name: 'mail', transport: 'stdio', command: 'node' }],
  policies: { mail__send_email: { sideEffect: true }, mail__delete: { approval: true } },
});
const records = [
  rec('mail__list_inbox', '1. Invoice #42 from vendor@example.com'),
  rec('mail__send_email', 'Sent to a', { args: { to: 'a', subject: 's', body: 'b' } }),
  rec('mail__delete', 'deleted'),
];
const evalAssert = (value: string, output: string) => new Function('output', `return (${value});`)(output);

describe('toPromptfoo', () => {
  const doc = parse(toPromptfoo(records, { cfg, cfgPath, providerPath: '/x/provider.js', source: 'rec.jsonl' }));

  it('writes one test per replayable call and runs them in order', () => {
    expect(doc.tests).toHaveLength(1);
    expect(doc.tests[0].description).toBe('#1 mail__list_inbox');
    expect(doc.evaluateOptions).toEqual({ maxConcurrency: 1 });
    expect(doc.providers[0]).toEqual({ id: 'file:///x/provider.js', config: { config: cfgPath } });
  });

  it('includes side-effect calls only when asked, never approval calls', () => {
    const all = parse(toPromptfoo(records, { cfg, cfgPath, providerPath: '/x/provider.js', source: 'r', includeSideEffects: true }));
    expect(all.tests.map((t: { description: string }) => t.description)).toEqual(['#1 mail__list_inbox', '#2 mail__send_email']);
  });

  it('asserts both the outcome and the text', () => {
    const value = doc.tests[0].assert[0].value as string;
    expect(evalAssert(value, JSON.stringify({ outcome: 'ok', isError: false, text: '1. Invoice #42 from vendor@example.com' }))).toBe(true);
    expect(evalAssert(value, JSON.stringify({ outcome: 'ok', isError: false, text: 'something else' }))).toBe(false);
    expect(evalAssert(value, JSON.stringify({ outcome: 'refused', isError: true, text: '1. Invoice #42 from vendor@example.com' }))).toBe(false);
  });
});

describe('promptfoo provider', () => {
  const provider = new TollgateProvider({ config: { config: cfgPath } });
  afterAll(() => provider.close());

  it('runs a recorded call through the gateway policies against the real upstream', async () => {
    const res = await provider.callApi(JSON.stringify({ tool: 'mail__list_inbox', args: {}, session: 's1' }));
    expect(JSON.parse(res.output!)).toEqual({ outcome: 'ok', isError: false, text: '1. Invoice #42 from vendor@example.com' });
    expect(provider.id()).toBe('mcp-tollgate');
  });

  it('keeps sessions, so a repeated side effect is a duplicate', async () => {
    const call = JSON.stringify({ tool: 'mail__send_email', args: { to: 'p', subject: 's', body: 'b' }, session: 'dup' });
    await provider.callApi(call);
    expect(JSON.parse((await provider.callApi(call)).output!).outcome).toBe('duplicate');
  });

  it('returns an error for a prompt that is not a recorded call', async () => {
    expect((await provider.callApi('hello')).error).toMatch(/JSON/);
  });
});
