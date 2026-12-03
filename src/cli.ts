#!/usr/bin/env node
import { createServer, type IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig, unmatchedPolicies, type GatewayConfig } from './config.js';
import { createGateway } from './gateway.js';
import { UpstreamManager } from './upstreams.js';
import { initTracing } from './tracing.js';
import { traceMiddleware } from './mw/trace.js';
import { loopGuardMiddleware } from './mw/loopGuard.js';
import { approvalMiddleware } from './mw/approval.js';
import { idempotencyMiddleware } from './mw/idempotency.js';
import { manifestMiddleware } from './mw/manifest.js';
import { meterMiddleware } from './mw/meter.js';
import { footprint, formatFootprint } from './footprint.js';
import { buildLock, diffLock, ManifestGuard, readLock, writeLock } from './manifest.js';
import { compose, type Middleware, type SessionMiddleware } from './middleware.js';
import { fileSink, readRecords, recordMiddleware } from './recording.js';
import { replay } from './replay.js';
import { policyChain } from './chain.js';
import { toPromptfoo } from './promptfoo.js';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const err = (m: string) => process.stderr.write(`[mcp-tollgate] ${m}\n`);
const SESSION_IDLE_MS = 30 * 60_000;

export function buildMiddlewares(cfg: GatewayConfig, tracer: ReturnType<typeof initTracing>['tracer'], guard?: ManifestGuard, record?: Middleware) {
  const loop = loopGuardMiddleware({ repeatThreshold: cfg.limits.loopRepeatThreshold, maxCallsPerSession: cfg.limits.maxCallsPerSession });
  const idem = idempotencyMiddleware({ windowMs: cfg.limits.idempotencyWindowMs });
  const meter = cfg.meter === 'off' ? undefined : meterMiddleware({ mode: cfg.meter, maxCallsPerSession: cfg.limits.maxCallsPerSession });
  const stateful: SessionMiddleware[] = [loop, idem, ...(meter ? [meter] : [])];
  // The meter sits outside the recorder, so recordings and replays never contain it.
  const chain: Middleware[] = [traceMiddleware(tracer), ...(meter ? [meter] : []), ...(record ? [record] : []), ...(guard ? [manifestMiddleware(guard)] : []), loop, approvalMiddleware(), idem];
  return { chain, forget: (id: string) => stateful.forEach((m) => m.forget(id)) };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      config: { type: 'string', short: 'c' },
      http: { type: 'string' },
      host: { type: 'string', default: '127.0.0.1' },
      'include-side-effects': { type: 'boolean', default: false },
      out: { type: 'string', short: 'o' },
    },
    allowPositionals: true,
  });
  const [command, ...files] = positionals;
  const known = command === undefined || command === 'lock' || command === 'footprint' || ((command === 'replay' || command === 'export-promptfoo') && files.length > 0);
  if (!values.config || !known) {
    err([
      'usage: mcp-tollgate --config <gateway.yaml> [--http <port> [--host 127.0.0.1]]',
      '       mcp-tollgate lock --config <gateway.yaml>',
      '       mcp-tollgate footprint --config <gateway.yaml>',
      '       mcp-tollgate replay <recording.jsonl>... --config <gateway.yaml> [--include-side-effects]',
      '       mcp-tollgate export-promptfoo <recording.jsonl> --config <gateway.yaml> [--out promptfooconfig.yaml] [--include-side-effects]',
    ].join('\n'));
    process.exit(2);
  }
  let cfg: GatewayConfig;
  try {
    cfg = await loadConfig(values.config);
  } catch (e) {
    err((e as Error).message);
    process.exit(1);
  }

  if (command === 'export-promptfoo') {
    const out = values.out ?? 'promptfooconfig.yaml';
    const yaml = toPromptfoo(await readRecords(files[0]), {
      cfg,
      cfgPath: resolve(values.config),
      providerPath: join(dirname(fileURLToPath(import.meta.url)), 'promptfoo-provider.js'),
      source: files[0],
      includeSideEffects: values['include-side-effects'],
    });
    await writeFile(out, yaml);
    err(`wrote ${out}; run: npx promptfoo eval -c ${out}`);
    process.exit(0);
  }

  const upstreams = new UpstreamManager(cfg.upstreams);
  await upstreams.start();
  const tools = await upstreams.listTools();

  if (command === 'footprint') {
    process.stdout.write(formatFootprint(footprint(tools, 10)) + '\n');
    await upstreams.close();
    process.exit(0);
  }

  if (command === 'lock') {
    if (!cfg.manifest) {
      err('add "manifest: { lockfile: tollgate.lock.json }" to the config first');
      await upstreams.close();
      process.exit(2);
    }
    const old = await readLock(cfg.manifest.lockfile).catch(() => undefined);
    const d = old ? diffLock(old, tools) : undefined;
    await writeLock(cfg.manifest.lockfile, buildLock(tools));
    err(`wrote ${tools.length} tools to ${cfg.manifest.lockfile}` + (d ? ` (added ${d.added.length}, removed ${d.removed.length}, changed ${d.changed.length})` : ''));
    await upstreams.close();
    process.exit(0);
  }

  if (command === 'replay') {
    let failed = 0;
    for (const file of files) {
      const records = await readRecords(file);
      const run = compose(policyChain(cfg), (ctx) => upstreams.callTool(ctx.tool.name, ctx.args, ctx.signal));
      const report = await replay(records, { cfg, upstreams, run, includeSideEffects: values['include-side-effects'] });
      for (const f of report.failed) {
        err(`FAIL ${file}#${f.index + 1} ${f.tool}\n  expected: ${JSON.stringify(f.expected)}\n  actual:   ${JSON.stringify(f.actual)}`);
      }
      err(`${file}: ${report.passed} passed, ${report.failed.length} failed, ${report.skipped.length} skipped`);
      failed += report.failed.length;
    }
    await upstreams.close();
    process.exit(failed ? 1 : 0);
  }

  const tracing = initTracing(cfg.tracing);
  const fp = footprint(tools);
  err(`${fp.tools} tools, ~${fp.total} tokens of tool definitions in every request (${fp.upstreams.map((u) => `${u.name} ~${u.tokens}`).join(', ')}); details: mcp-tollgate footprint`);
  for (const k of unmatchedPolicies(cfg, tools.map((t) => t.name))) err(`WARNING: policy "${k}" matches no tool, so it protects nothing. Tool names look like "<upstream>__<tool>".`);
  let guard: ManifestGuard | undefined;
  if (cfg.manifest) {
    const lock = await readLock(cfg.manifest.lockfile);
    if (!lock) err(`WARNING: no lockfile at ${cfg.manifest.lockfile}; tool changes are not checked. Run "mcp-tollgate lock --config ${values.config}".`);
    guard = new ManifestGuard(lock, cfg.manifest.onDrift, err);
    if (lock) {
      const d = diffLock(lock, tools);
      if (d.removed.length) err(`note: ${d.removed.length} locked tool(s) are gone: ${d.removed.join(', ')}`);
      for (const t of tools) guard.allows(t); // log drift at startup, not only on first use
    }
  }
  let record: Middleware | undefined;
  if (cfg.recording) {
    const sink = fileSink(cfg.recording.dir);
    record = recordMiddleware(sink.write);
    err(`recording tool calls to ${sink.path}`);
  }
  const mws = buildMiddlewares(cfg, tracing.tracer, guard, record);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await upstreams.close();
    await tracing.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (!values.http) {
    const server = createGateway(cfg, upstreams, mws.chain, { guard });
    server.onclose = () => void shutdown();
    // The SDK's stdio transport doesn't notice EOF; exit when the client goes away.
    process.stdin.on('end', () => void shutdown());
    process.stdin.on('close', () => void shutdown());
    await server.connect(new StdioServerTransport());
    return;
  }

  const sessions = new Map<string, { t: StreamableHTTPServerTransport; seen: number }>();
  const port = Number(values.http);
  const host = values.host!;
  const allowedHosts = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, ...(host === '127.0.0.1' ? [] : [`${host}:${port}`])];
  setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.seen > SESSION_IDLE_MS) void s.t.close();
  }, 60_000).unref();
  createServer(async (req, res) => {
    try {
      if (!req.url?.startsWith('/mcp')) {
        res.writeHead(404).end();
        return;
      }
      const sid = req.headers['mcp-session-id'] as string | undefined;
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      const existing = sid ? sessions.get(sid) : undefined;
      if (existing) existing.seen = Date.now();
      let transport = existing?.t;
      if (!transport && req.method === 'POST' && isInitializeRequest(body)) {
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: (id) => void sessions.set(id, { t, seen: Date.now() }),
          enableDnsRebindingProtection: true,
          allowedHosts,
        });
        t.onclose = () => {
          if (!t.sessionId) return;
          sessions.delete(t.sessionId);
          mws.forget(t.sessionId);
        };
        await createGateway(cfg, upstreams, mws.chain, { guard }).connect(t);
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
  }).listen(port, host, () => err(`listening on http://${host === '127.0.0.1' ? 'localhost' : host}:${port}/mcp`));
}

main().catch((e) => {
  err((e as Error).stack ?? String(e));
  process.exit(1);
});
