import { describe, it, expect } from 'vitest';
import { UpstreamManager } from '../src/upstreams.js';
import type { UpstreamConfig } from '../src/config.js';
import { fakeServer, text } from './helpers/fakeServer.js';

const cfg = (name: string): UpstreamConfig => ({ name, transport: 'stdio', command: 'unused' });

describe('UpstreamManager', () => {
  it('namespaces tools that share a name across upstreams', async () => {
    const m = new UpstreamManager([cfg('a'), cfg('b')], async (c) =>
      fakeServer(c.name, [{ name: 'search', handler: () => text(`from ${c.name}`) }]),
    );
    await m.start();
    const names = (await m.listTools()).map((t) => t.name).sort();
    expect(names).toEqual(['a__search', 'b__search']);
    const tool = (await m.listTools()).find((t) => t.name === 'b__search')!;
    expect(tool.upstream).toBe('b');
    expect(tool.originalName).toBe('search');
    await m.close();
  });

  it('routes a call to the right upstream with the original arguments', async () => {
    const seen: unknown[] = [];
    const m = new UpstreamManager([cfg('a'), cfg('b')], async (c) =>
      fakeServer(c.name, [{ name: 'search', handler: (args) => { seen.push([c.name, args]); return text('ok'); } }]),
    );
    await m.start();
    const res = await m.callTool('b__search', { q: 'x' });
    expect(res.isError).toBeFalsy();
    expect(seen).toEqual([['b', { q: 'x' }]]);
    await m.close();
  });

  it('returns an error result for an unknown tool', async () => {
    const m = new UpstreamManager([cfg('a')], async (c) => fakeServer(c.name, []));
    await m.start();
    const res = await m.callTool('a__nope', {});
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/unknown tool/);
    await m.close();
  });

  it('keeps serving other upstreams when one fails to connect', async () => {
    const m = new UpstreamManager([cfg('bad'), cfg('good')], async (c) => {
      if (c.name === 'bad') throw new Error('spawn failed');
      return fakeServer(c.name, [{ name: 'ping', handler: () => text('pong') }]);
    });
    await m.start();
    expect((await m.listTools()).map((t) => t.name)).toEqual(['good__ping']);
    await m.close();
  });

  it('turns an upstream exception into an error result', async () => {
    const m = new UpstreamManager([cfg('a')], async (c) =>
      fakeServer(c.name, [{ name: 'boom', handler: () => { throw new Error('kaput'); } }]),
    );
    await m.start();
    const res = await m.callTool('a__boom', {});
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/kaput/);
    await m.close();
  });
});

import { upstreamEnv } from '../src/upstreams.js';

describe('review fixes: upstream env', () => {
  it('does not pass the whole gateway environment by default', () => {
    process.env.TOLLGATE_SECRET_TEST = 'shh';
    const env = upstreamEnv({ name: 'a', transport: 'stdio', command: 'x', env: { A: '1', B: '${TOLLGATE_SECRET_TEST}' } });
    expect(env.TOLLGATE_SECRET_TEST).toBeUndefined();
    expect(env.A).toBe('1');
    expect(env.B).toBe('shh');
    expect(env.PATH).toBeDefined();
  });

  it('inherits the full environment only when inheritEnv is set', () => {
    process.env.TOLLGATE_SECRET_TEST = 'shh';
    const env = upstreamEnv({ name: 'a', transport: 'stdio', command: 'x', inheritEnv: true });
    expect(env.TOLLGATE_SECRET_TEST).toBe('shh');
  });
});
