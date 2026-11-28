import { describe, it, expect } from 'vitest';
import { replay } from '../src/replay.js';
import { compose } from '../src/middleware.js';
import { idempotencyMiddleware } from '../src/mw/idempotency.js';
import { parseConfig } from '../src/config.js';
import { UpstreamManager } from '../src/upstreams.js';
import type { CallRecord } from '../src/recording.js';
import { fakeServer, text } from './helpers/fakeServer.js';

const cfg = parseConfig({
  upstreams: [{ name: 'crm', transport: 'stdio', command: 'x' }],
  policies: { crm__send: { sideEffect: true }, crm__delete: { approval: true } },
});

const rec = (tool: string, out: string, extra: Partial<CallRecord> = {}): CallRecord => ({
  v: 1, ts: '2026-11-28T00:00:00.000Z', sessionId: 's1', tool, args: {}, outcome: 'ok', durationMs: 1,
  result: { isError: false, content: [{ type: 'text', text: out }] }, ...extra,
});

async function setup(lookup = (id: number) => `customer ${id}`) {
  const sent: string[] = [];
  const ups = new UpstreamManager(cfg.upstreams, async () => fakeServer('crm', [
    { name: 'lookup', handler: (a) => text(lookup(a.id)) },
    { name: 'send', handler: (a) => { sent.push(a.to); return text('sent'); } },
    { name: 'delete', handler: () => text('deleted') },
  ]));
  await ups.start();
  const run = compose([idempotencyMiddleware({ windowMs: 60_000 })], (ctx) => ups.callTool(ctx.tool.name, ctx.args));
  return { ups, run, sent };
}

describe('replay', () => {
  it('passes when the tools still answer the same way', async () => {
    const { ups, run } = await setup();
    const report = await replay([rec('crm__lookup', 'customer 7', { args: { id: 7 } })], { cfg, upstreams: ups, run });
    expect(report).toMatchObject({ passed: 1, failed: [], skipped: [] });
  });

  it('fails with expected and actual when a tool answers differently', async () => {
    const { ups, run } = await setup((id) => `client #${id}`);
    const report = await replay([rec('crm__lookup', 'customer 7', { args: { id: 7 } })], { cfg, upstreams: ups, run });
    expect(report.passed).toBe(0);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]).toMatchObject({ index: 0, tool: 'crm__lookup' });
    expect(JSON.stringify(report.failed[0].actual)).toContain('client #7');
  });

  it('skips side-effect and approval tools unless asked, and never calls them', async () => {
    const { ups, run, sent } = await setup();
    const report = await replay([rec('crm__send', 'sent', { args: { to: 'x' } }), rec('crm__delete', 'deleted')], { cfg, upstreams: ups, run });
    expect(report.skipped.map((s) => s.tool)).toEqual(['crm__send', 'crm__delete']);
    expect(sent).toEqual([]);
  });

  it('replays side effects per recorded session, so a recorded duplicate is a duplicate again', async () => {
    const { ups, run, sent } = await setup();
    const records = [
      rec('crm__send', 'sent', { args: { to: 'x' } }),
      rec('crm__send', 'sent', { args: { to: 'x' }, outcome: 'duplicate' }),
    ];
    const report = await replay(records, { cfg, upstreams: ups, run, includeSideEffects: true });
    expect(report).toMatchObject({ passed: 2, failed: [] });
    expect(sent).toEqual(['x']);
  });

  it('reports a tool that no longer exists as a failure', async () => {
    const { ups, run } = await setup();
    const report = await replay([rec('crm__renamed', 'x')], { cfg, upstreams: ups, run });
    expect(report.failed[0]).toMatchObject({ tool: 'crm__renamed' });
  });
});
