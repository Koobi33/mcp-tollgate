import { describe, it, expect } from 'vitest';
import { compose, refuse, type Middleware, type CallContext } from '../src/middleware.js';
import { createGateway } from '../src/gateway.js';
import { UpstreamManager } from '../src/upstreams.js';
import { parseConfig } from '../src/config.js';
import { fakeServer, text } from './helpers/fakeServer.js';
import { connectTo } from './helpers/gatewayClient.js';

const cfg = parseConfig({
  upstreams: [
    { name: 'a', transport: 'stdio', command: 'x' },
    { name: 'b', transport: 'stdio', command: 'x' },
  ],
});

async function setup(mws: Middleware[] = []) {
  const ups = new UpstreamManager(cfg.upstreams, async (c) =>
    fakeServer(c.name, [
      { name: 'echo', description: `echo on ${c.name}`, handler: (args) => text(`${c.name}:${JSON.stringify(args)}`) },
      { name: 'boom', handler: () => { throw new Error('kaput'); } },
    ]),
  );
  await ups.start();
  const client = await connectTo(createGateway(cfg, ups, mws));
  return { client, ups };
}

describe('compose', () => {
  it('runs middlewares in order and lets one short-circuit', async () => {
    const order: string[] = [];
    const mk = (n: string, stop = false): Middleware => async (_ctx, next) => {
      order.push(n);
      return stop ? refuse(`stopped by ${n}`) : next();
    };
    const run = compose([mk('1'), mk('2', true), mk('3')], async () => { order.push('terminal'); return text('t'); });
    const res = await run({} as CallContext);
    expect(order).toEqual(['1', '2']);
    expect(res.isError).toBe(true);
  });
});

describe('gateway', () => {
  it('lists namespaced tools with original descriptions', async () => {
    const { client, ups } = await setup();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['a__boom', 'a__echo', 'b__boom', 'b__echo']);
    expect(tools.find((t) => t.name === 'b__echo')!.description).toBe('echo on b');
    await ups.close();
  });

  it('keeps serving after an upstream throws', async () => {
    const { client, ups } = await setup();
    const bad = await client.callTool({ name: 'a__boom', arguments: {} });
    expect(bad.isError).toBe(true);
    const ok = await client.callTool({ name: 'b__echo', arguments: { x: 1 } });
    expect(ok.isError).toBeFalsy();
    expect(JSON.stringify(ok.content)).toContain('b:{\\"x\\":1}');
    await ups.close();
  });

  it('copies ctx.meta into result._meta["mcp-tollgate"]', async () => {
    const tag: Middleware = async (ctx, next) => { ctx.meta.outcome = 'ok'; ctx.meta.seenPolicy = ctx.policy; return next(); };
    const { client, ups } = await setup([tag]);
    const res = await client.callTool({ name: 'a__echo', arguments: {} });
    expect(res._meta?.['mcp-tollgate']).toEqual({ outcome: 'ok', seenPolicy: {} });
    await ups.close();
  });

  it('gives each call a session id', async () => {
    let sid: string | undefined;
    const spy: Middleware = async (ctx, next) => { sid = ctx.sessionId; return next(); };
    const { client, ups } = await setup([spy]);
    await client.callTool({ name: 'a__echo', arguments: {} });
    expect(typeof sid).toBe('string');
    expect(sid!.length).toBeGreaterThan(0);
    await ups.close();
  });
});
