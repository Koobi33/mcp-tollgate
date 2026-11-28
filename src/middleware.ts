import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolPolicy } from './config.js';
import type { NamespacedTool } from './upstreams.js';

export const META_KEY = 'mcp-tollgate';

export type CallContext = {
  sessionId: string;
  tool: NamespacedTool;
  args: Record<string, unknown>;
  policy: ToolPolicy;
  server: Server;
  /** Middlewares write here; copied to result._meta['mcp-tollgate']. */
  meta: Record<string, unknown>;
  signal?: AbortSignal;
  /** JSON-RPC id of the tools/call request; server-to-client requests made during the call must reference it. */
  requestId?: string | number;
};

export type Next = () => Promise<CallToolResult>;
export type Middleware = (ctx: CallContext, next: Next) => Promise<CallToolResult>;
/** A middleware that keeps per-session state and must be told when a session ends. */
export type SessionMiddleware = Middleware & { forget(sessionId: string): void };

export function compose(
  mws: Middleware[],
  terminal: (ctx: CallContext) => Promise<CallToolResult>,
): (ctx: CallContext) => Promise<CallToolResult> {
  return (ctx) => {
    const dispatch = (i: number): Promise<CallToolResult> =>
      i < mws.length ? mws[i](ctx, () => dispatch(i + 1)) : terminal(ctx);
    return dispatch(0);
  };
}

/** A refusal the model can read and react to. */
export function refuse(reason: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `[mcp-tollgate] ${reason}` }] };
}
