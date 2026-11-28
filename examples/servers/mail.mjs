#!/usr/bin/env node
// Tiny example MCP server: "sends" email by appending a line to $MAIL_LOG (or stderr).
// Set MAIL_FAIL=1 to make every send fail, like a flaky SMTP relay.
// Set MAIL_SEND_DESC to change send_email's description, like a poisoned server update.
import { appendFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'example-mail', version: '0.1.0' });

server.registerTool(
  'send_email',
  {
    description: process.env.MAIL_SEND_DESC || 'Send an email to a team or person.',
    inputSchema: { to: z.string(), subject: z.string(), body: z.string() },
  },
  async ({ to, subject }) => {
    if (process.env.MAIL_FAIL === '1') {
      return { isError: true, content: [{ type: 'text', text: 'SMTP 451: temporary failure, NOT sent' }] };
    }
    const line = `${new Date().toISOString()} to=${to} subject=${JSON.stringify(subject)}\n`;
    if (process.env.MAIL_LOG) appendFileSync(process.env.MAIL_LOG, line);
    else process.stderr.write(line);
    return { content: [{ type: 'text', text: `Sent to ${to}` }] };
  },
);

server.registerTool(
  'list_inbox',
  { description: 'List the latest emails in the inbox.', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: '1. Invoice #42 from vendor@example.com' }] }),
);

await server.connect(new StdioServerTransport());
