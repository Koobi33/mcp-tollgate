import { SpanStatusCode, type Tracer } from '@opentelemetry/api';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Middleware } from '../middleware.js';
import { errorResult } from '../upstreams.js';

const MAX_ARGS = 4096;

export function traceMiddleware(tracer: Tracer): Middleware {
  return (ctx, next) =>
    tracer.startActiveSpan(`execute_tool ${ctx.tool.name}`, async (span) => {
      const args = JSON.stringify(ctx.args);
      span.setAttributes({
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': ctx.tool.name,
        'mcp_tollgate.upstream': ctx.tool.upstream,
        'mcp_tollgate.session_id': ctx.sessionId,
        'mcp_tollgate.args': args.length > MAX_ARGS ? args.slice(0, MAX_ARGS - 1) + '…' : args,
      });
      let result: CallToolResult;
      try {
        result = await next();
      } catch (e) {
        span.recordException(e as Error);
        result = errorResult(`gateway error: ${(e as Error).message}`);
      }
      const outcome = (ctx.meta.outcome as string | undefined) ?? (result.isError ? 'error' : 'ok');
      span.setAttribute('mcp_tollgate.outcome', outcome);
      if (result.isError) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
      return result;
    });
}
