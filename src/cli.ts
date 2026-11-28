#!/usr/bin/env node
import { createServer, type IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig, type GatewayConfig } from './config.js';
import { createGateway } from './gateway.js';
import { UpstreamManager } from './upstreams.js';
import { initTracing } from './tracing.js';
import { traceMiddleware } from './mw/trace.js';
import { loopGuardMiddleware } from './mw/loopGuard.js';
import { approvalMiddleware } from './mw/approval.js';
import { idempotencyMiddleware } from './mw/idempotency.js';
import type { Middleware } from './middleware.js';

const err = (m: string) => process.stderr.write(`[mcp-tollgate] ${m}\n`);

export function buildMiddlewares(cfg: GatewayConfig, tracer: ReturnType<typeof initTracing>['tracer']): Middleware[] {
  return [
    traceMiddleware(tracer),
    loopGuardMiddleware({ repeatThreshold: cfg.limits.loopRepeatThreshold, maxCallsPerSession: cfg.limits.maxCallsPerSession }),
    approvalMiddleware(),
    idempotencyMiddleware({ windowMs: cfg.limits.idempotencyWindowMs }),
  ];
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string', short: 'c' }, http: { type: 'string' } } });
  if (!values.config) {
    err('usage: mcp-tollgate --config <gateway.yaml> [--http <port>]');
    process.exit(2);
  }
  let cfg: GatewayConfig;
  try {
    cfg = await loadConfig(values.config);
  } catch (e) {
    err((e as Error).message);
    process.exit(1);
  }

  const tracing = initTracing(cfg.tracing);
  const upstreams = new UpstreamManager(cfg.upstreams);
  await upstreams.start();
  const mws = buildMiddlewares(cfg, tracing.tracer);

  const shutdown = async () => {
    await upstreams.close();
    await tracing.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (!values.http) {
    const server = createGateway(cfg, upstreams, mws);
    server.onclose = () => void shutdown();
    await server.connect(new StdioServerTransport());
    return;
  }

  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const port = Number(values.http);
  createServer(async (req, res) => {
    try {
      if (!req.url?.startsWith('/mcp')) {
        res.writeHead(404).end();
        return;
      }
      const sid = req.headers['mcp-session-id'] as string | undefined;
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      let transport = sid ? sessions.get(sid) : undefined;
      if (!transport && req.method === 'POST' && isInitializeRequest(body)) {
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (id) => void sessions.set(id, t),
        });
        t.onclose = () => t.sessionId && sessions.delete(t.sessionId);
        await createGateway(cfg, upstreams, mws).connect(t);
        transport = t;
      }
      if (!transport) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(
          JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'No valid session' }, id: null }),
        );
        return;
      }
      await transport.handleRequest(req, res, body);
    } catch (e) {
      err(`http error: ${(e as Error).message}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  }).listen(port, () => err(`listening on http://localhost:${port}/mcp`));
}

main().catch((e) => {
  err((e as Error).stack ?? String(e));
  process.exit(1);
});
