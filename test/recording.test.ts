import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileSink, readRecords, recordMiddleware, type CallRecord } from '../src/recording.js';
import { refuse } from '../src/middleware.js';
import { makeCtx } from './helpers/ctx.js';
import { text } from './helpers/fakeServer.js';

describe('recordMiddleware', () => {
  it('records the call, its outcome and the result', async () => {
    const out: CallRecord[] = [];
    const mw = recordMiddleware((r) => out.push(r), () => 1000);
    await mw(makeCtx({ name: 'mail__list', args: { n: 1 }, sessionId: 's9' }), async () => text('hello'));
    expect(out).toEqual([{
      v: 1, ts: new Date(1000).toISOString(), sessionId: 's9', tool: 'mail__list', args: { n: 1 },
      outcome: 'ok', durationMs: 0, result: { isError: false, content: [{ type: 'text', text: 'hello' }] },
    }]);
  });

  it('records refusals by later middlewares with their reason', async () => {
    const out: CallRecord[] = [];
    const ctx = makeCtx();
    await recordMiddleware((r) => out.push(r))(ctx, async () => {
      ctx.meta.outcome = 'refused';
      ctx.meta.reason = 'loop';
      return refuse('stop');
    });
    expect(out[0]).toMatchObject({ outcome: 'refused', reason: 'loop', result: { isError: true } });
  });

  it('truncates very long text so recordings stay small', async () => {
    const out: CallRecord[] = [];
    await recordMiddleware((r) => out.push(r))(makeCtx(), async () => text('x'.repeat(100_000)));
    const t = (out[0].result.content[0] as { text: string }).text;
    expect(t.length).toBeLessThan(20_000);
    expect(t.endsWith('…[truncated]')).toBe(true);
  });

  it('never breaks the call when the sink throws', async () => {
    const res = await recordMiddleware(() => { throw new Error('disk full'); }, undefined, () => {})(makeCtx(), async () => text('ok'));
    expect(res.isError).toBeFalsy();
  });
});

describe('fileSink and readRecords', () => {
  it('writes JSONL into the directory and reads it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tollgate-rec-'));
    const sink = fileSink(dir);
    const mw = recordMiddleware(sink.write);
    await mw(makeCtx({ name: 'a__b' }), async () => text('1'));
    await mw(makeCtx({ name: 'a__c' }), async () => text('2'));
    expect(readdirSync(dir)).toHaveLength(1);
    expect((await readRecords(sink.path)).map((r) => r.tool)).toEqual(['a__b', 'a__c']);
  });

  it('names the bad line in a broken recording', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'tollgate-rec-')), 'x.jsonl');
    writeFileSync(path, '{"v":1}\nnot json\n');
    await expect(readRecords(path)).rejects.toThrow(/line 1|line 2/);
  });
});
