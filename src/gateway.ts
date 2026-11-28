import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { policyFor, type GatewayConfig } from './config.js';
import { compose, META_KEY, type Middleware } from './middleware.js';
import { errorResult, type UpstreamManager } from './upstreams.js';
import type { ManifestGuard } from './manifest.js';

export function createGateway(cfg: GatewayConfig, upstreams: UpstreamManager, middlewares: Middleware[], opts: { guard?: ManifestGuard } = {}): Server {
  const server = new Server({ name: 'mcp-tollgate', version: '0.1.0' }, { capabilities: { tools: { listChanged: false } } });
  const processSession = randomUUID();
  const run = compose(middlewares, (ctx) => upstreams.callTool(ctx.tool.name, ctx.args, ctx.signal));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await upstreams.listTools()).filter((t) => opts.guard?.allows(t) ?? true).map(({ upstream: _u, originalName: _o, ...tool }) => tool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req, extra): Promise<CallToolResult> => {
    const tool = await upstreams.getTool(req.params.name);
    if (!tool) return errorResult(`unknown tool: ${req.params.name}`);
    const meta: Record<string, unknown> = {};
    const result = await run({
      sessionId: extra.sessionId ?? processSession,
      tool,
      args: (req.params.arguments ?? {}) as Record<string, unknown>,
      policy: policyFor(cfg, tool.name),
      server,
      meta,
      signal: extra.signal,
      requestId: extra.requestId,
    });
    return Object.keys(meta).length ? { ...result, _meta: { ...result._meta, [META_KEY]: meta } } : result;
  });

  return server;
}
