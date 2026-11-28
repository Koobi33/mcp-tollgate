import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { UpstreamConfig } from './config.js';

export const SEP = '__';

export type NamespacedTool = Tool & { upstream: string; originalName: string };

export function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

const unknown = new WeakSet<CallToolResult>();

/** Marks an error whose side effect may or may not have happened (timeout, lost connection). */
export function unknownOutcome(r: CallToolResult): CallToolResult {
  unknown.add(r);
  return r;
}
export function isUnknownOutcome(r: CallToolResult): boolean {
  return unknown.has(r);
}

/** Minimal safe environment plus the upstream's own env (with ${VAR} interpolation); the full env only with inheritEnv. */
export function upstreamEnv(c: Extract<UpstreamConfig, { transport: 'stdio' }>): Record<string, string> {
  const base = c.inheritEnv ? (Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>) : getDefaultEnvironment();
  const own = Object.fromEntries(
    Object.entries(c.env ?? {}).map(([k, v]) => [k, v.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? '')]),
  );
  return { ...base, ...own };
}

export async function connectUpstream(c: UpstreamConfig): Promise<Client> {
  const client = new Client({ name: 'mcp-tollgate', version: '0.1.0' });
  const transport =
    c.transport === 'stdio'
      ? new StdioClientTransport({ command: c.command, args: c.args ?? [], env: upstreamEnv(c), cwd: c.cwd, stderr: 'inherit' })
      : new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers: c.headers } });
  await client.connect(transport);
  return client;
}

export class UpstreamManager {
  private clients = new Map<string, Client>();
  private known = new Map<string, NamespacedTool>();

  constructor(
    private readonly configs: UpstreamConfig[],
    private readonly connect: (c: UpstreamConfig) => Promise<Client> = connectUpstream,
    private readonly log: (msg: string) => void = (m) => process.stderr.write(m + '\n'),
  ) {}

  async start(): Promise<void> {
    await Promise.all(
      this.configs.map(async (c) => {
        try {
          this.clients.set(c.name, await this.connect(c));
        } catch (e) {
          this.log(`[mcp-tollgate] upstream "${c.name}" failed to start: ${(e as Error).message}`);
        }
      }),
    );
  }

  async listTools(): Promise<NamespacedTool[]> {
    const lists = await Promise.all(
      [...this.clients].map(async ([name, client]) => {
        try {
          const { tools } = await client.listTools();
          return tools.map((t) => ({ ...t, name: `${name}${SEP}${t.name}`, upstream: name, originalName: t.name }));
        } catch (e) {
          this.log(`[mcp-tollgate] listTools failed for "${name}": ${(e as Error).message}`);
          return [];
        }
      }),
    );
    const all = lists.flat();
    this.known = new Map(all.map((t) => [t.name, t]));
    return all;
  }

  async getTool(namespaced: string): Promise<NamespacedTool | undefined> {
    if (!this.known.has(namespaced)) await this.listTools();
    return this.known.get(namespaced);
  }

  async callTool(namespaced: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
    const tool = await this.getTool(namespaced);
    const client = tool && this.clients.get(tool.upstream);
    if (!tool || !client) return errorResult(`unknown tool: ${namespaced}`);
    try {
      return (await client.callTool({ name: tool.originalName, arguments: args }, undefined, { signal })) as CallToolResult;
    } catch (e) {
      return unknownOutcome(errorResult(`upstream error: ${(e as Error).message}`));
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.close().catch(() => {})));
    this.clients.clear();
  }
}
