import { describe, it, expect } from 'vitest';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { SpanStatusCode } from '@opentelemetry/api';
import { traceMiddleware } from '../src/mw/trace.js';
import { makeCtx } from './helpers/ctx.js';
import { text } from './helpers/fakeServer.js';

function setup() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  return { exporter, mw: traceMiddleware(provider.getTracer('test')) };
}

describe('traceMiddleware', () => {
  it('records one span per call with tool attributes', async () => {
    const { exporter, mw } = setup();
    await mw(makeCtx({ args: { to: 'x' } }), async () => text('ok'));
    const [span] = exporter.getFinishedSpans();
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(span.name).toBe('execute_tool mail__send_email');
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'mail__send_email',
      'mcp_tollgate.upstream': 'mail',
      'mcp_tollgate.session_id': 's1',
      'mcp_tollgate.args': '{"to":"x"}',
      'mcp_tollgate.outcome': 'ok',
    });
  });

  it('marks upstream errors', async () => {
    const { exporter, mw } = setup();
    await mw(makeCtx(), async () => ({ isError: true, content: [] }));
    const [span] = exporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes['mcp_tollgate.outcome']).toBe('error');
  });

  it('uses the outcome set by later middlewares', async () => {
    const { exporter, mw } = setup();
    const ctx = makeCtx();
    await mw(ctx, async () => { ctx.meta.outcome = 'duplicate'; return text('cached'); });
    expect(exporter.getFinishedSpans()[0].attributes['mcp_tollgate.outcome']).toBe('duplicate');
  });

  it('truncates large arguments to 4096 chars', async () => {
    const { exporter, mw } = setup();
    await mw(makeCtx({ args: { body: 'x'.repeat(10_000) } }), async () => text('ok'));
    expect(String(exporter.getFinishedSpans()[0].attributes['mcp_tollgate.args']).length).toBeLessThanOrEqual(4096);
  });

  it('records a thrown error and rethrows nothing to the agent', async () => {
    const { exporter, mw } = setup();
    const res = await mw(makeCtx(), async () => { throw new Error('crash'); });
    expect(res.isError).toBe(true);
    expect(exporter.getFinishedSpans()[0].status.code).toBe(SpanStatusCode.ERROR);
  });
});
