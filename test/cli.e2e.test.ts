import { describe, it, expect, beforeAll } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn } from 'node:child_process';

describe('mcp-tollgate CLI (stdio)', () => {
  beforeAll(() => { execSync('pnpm build', { stdio: 'ignore' }); }, 60_000);

  it('proxies the example mail server and blocks a duplicate send', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'tollgate-')), 'mail.log');
    const client = new Client({ name: 'e2e', version: '0' });
    await client.connect(new StdioClientTransport({
      command: 'node',
      args: ['dist/cli.js', '--config', 'examples/gateway.yaml'],
      env: { ...process.env as Record<string, string>, MAIL_LOG: log },
      stderr: 'ignore',
    }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('mail__send_email');

    const args = { to: 'payments', subject: 'Invoice', body: 'Please pay' };
    const first = await client.callTool({ name: 'mail__send_email', arguments: args });
    const second = await client.callTool({ name: 'mail__send_email', arguments: args });
    expect(first.isError).toBeFalsy();
    expect(second._meta?.['mcp-tollgate']).toMatchObject({ outcome: 'duplicate' });
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1);
    await client.close();
  });

  it('exits non-zero with the field path on invalid config', () => {
    let out = '';
    try {
      execSync('node dist/cli.js --config test/fixtures/bad.yaml', { stdio: 'pipe' });
    } catch (e: any) {
      out = String(e.stderr);
      expect(e.status).not.toBe(0);
    }
    expect(out).toMatch(/upstreams\.0\.name/);
  });

  it('serves Streamable HTTP with --http', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'tollgate-')), 'mail.log');
    const proc = spawn('node', ['dist/cli.js', '--config', 'examples/gateway.yaml', '--http', '38917'], {
      env: { ...process.env, MAIL_LOG: log }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    await new Promise<void>((resolve) => proc.stderr!.on('data', (d) => String(d).includes('listening') && resolve()));
    try {
      const client = new Client({ name: 'e2e-http', version: '0' });
      await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost:38917/mcp')));
      const args = { to: 'payments', subject: 'Hi', body: 'x' };
      await client.callTool({ name: 'mail__send_email', arguments: args });
      const dup = await client.callTool({ name: 'mail__send_email', arguments: args });
      expect(dup._meta?.['mcp-tollgate']).toMatchObject({ outcome: 'duplicate' });
      await client.close();
    } finally {
      proc.kill();
    }
  });
});
