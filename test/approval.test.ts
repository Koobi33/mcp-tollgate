import { describe, it, expect } from 'vitest';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { approvalMiddleware } from '../src/mw/approval.js';
import { createGateway } from '../src/gateway.js';
import { UpstreamManager } from '../src/upstreams.js';
import { parseConfig } from '../src/config.js';
import { fakeServer, text } from './helpers/fakeServer.js';
import { connectTo } from './helpers/gatewayClient.js';

const cfg = parseConfig({
  upstreams: [{ name: 'bank', transport: 'stdio', command: 'x' }],
  policies: { bank__transfer: { approval: true } },
});

async function setup(answer?: 'approve' | 'reject' | 'decline') {
  let calls = 0;
  const ups = new UpstreamManager(cfg.upstreams, async (c) =>
    fakeServer(c.name, [{ name: 'transfer', handler: () => { calls++; return text('done'); } }]),
  );
  await ups.start();
  const server = createGateway(cfg, ups, [approvalMiddleware()]);
  const prompts: string[] = [];
  const client = await connectTo(server, answer ? { elicitation: {} } : {});
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      prompts.push(String(req.params.message));
      if (answer === 'decline') return { action: 'decline' };
      return { action: 'accept', content: { approve: answer === 'approve' } };
    });
  }
  return { client, ups, prompts, calls: () => calls };
}

describe('approvalMiddleware', () => {
  it('runs the tool after the user approves', async () => {
    const t = await setup('approve');
    const res = await t.client.callTool({ name: 'bank__transfer', arguments: { amount: 10 } });
    expect(res.isError).toBeFalsy();
    expect(t.calls()).toBe(1);
    expect(t.prompts[0]).toContain('bank__transfer');
    expect(t.prompts[0]).toContain('"amount": 10');
    await t.ups.close();
  });

  it('refuses when the user declines', async () => {
    const t = await setup('decline');
    const res = await t.client.callTool({ name: 'bank__transfer', arguments: {} });
    expect(res.isError).toBe(true);
    expect(res._meta?.['mcp-tollgate']).toMatchObject({ outcome: 'refused', reason: 'not_approved' });
    expect(t.calls()).toBe(0);
    await t.ups.close();
  });

  it('refuses when the user accepts the form but leaves approve false', async () => {
    const t = await setup('reject');
    const res = await t.client.callTool({ name: 'bank__transfer', arguments: {} });
    expect(res.isError).toBe(true);
    expect(t.calls()).toBe(0);
    await t.ups.close();
  });

  it('refuses when the client cannot ask the user', async () => {
    const t = await setup();
    const res = await t.client.callTool({ name: 'bank__transfer', arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/cannot ask/);
    expect(t.calls()).toBe(0);
    await t.ups.close();
  });
});
