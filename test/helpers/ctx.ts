import type { CallContext } from '../../src/middleware.js';
import type { ToolPolicy } from '../../src/config.js';

export function makeCtx(over: Partial<CallContext> & { name?: string; policy?: ToolPolicy } = {}): CallContext {
  const name = over.name ?? 'mail__send_email';
  const [upstream, originalName] = name.split('__');
  return {
    sessionId: 's1',
    tool: { name, upstream, originalName, inputSchema: { type: 'object' } },
    args: {},
    policy: {},
    server: {} as any,
    meta: {},
    ...over,
  };
}
