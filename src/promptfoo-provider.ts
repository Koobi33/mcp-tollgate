import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { policyChain } from './chain.js';
import { loadConfig, policyFor, type GatewayConfig } from './config.js';
import { compose, type CallContext } from './middleware.js';
import { resultText } from './promptfoo.js';
import { UpstreamManager } from './upstreams.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

type State = { cfg: GatewayConfig; upstreams: UpstreamManager; run: (ctx: CallContext) => Promise<CallToolResult> };

const noClient = { getClientCapabilities: () => ({}) } as unknown as Server;

/**
 * promptfoo custom provider. The prompt is a recorded call as JSON ({tool, args, session});
 * the output is JSON {outcome, isError, text} after the gateway's policies and the real upstream.
 */
export default class TollgateProvider {
  private state?: Promise<State>;

  constructor(private options: { id?: string; config?: { config?: string } } = {}) {}

  id(): string {
    return this.options.id ?? 'mcp-tollgate';
  }

  private init(): Promise<State> {
    this.state ??= (async () => {
      const path = this.options.config?.config;
      if (!path) throw new Error('mcp-tollgate provider needs config.config: the path to gateway.yaml');
      const cfg = await loadConfig(path);
      const upstreams = new UpstreamManager(cfg.upstreams);
      await upstreams.start();
      return { cfg, upstreams, run: compose(policyChain(cfg), (ctx) => upstreams.callTool(ctx.tool.name, ctx.args, ctx.signal)) };
    })();
    return this.state;
  }

  async callApi(prompt: string): Promise<{ output?: string; error?: string }> {
    let call: { tool: string; args?: Record<string, unknown>; session?: string };
    try {
      call = JSON.parse(prompt);
    } catch {
      return { error: 'prompt must be a recorded call as JSON: {"tool": "...", "args": {...}, "session": "..."}' };
    }
    try {
      const { cfg, upstreams, run } = await this.init();
      const tool = await upstreams.getTool(call.tool);
      if (!tool) return { output: JSON.stringify({ outcome: 'missing', isError: true, text: `unknown tool: ${call.tool}` }) };
      const meta: Record<string, unknown> = {};
      const res = await run({ sessionId: `eval:${call.session ?? 'default'}`, tool, args: call.args ?? {}, policy: policyFor(cfg, tool.name), server: noClient, meta });
      const outcome = (meta.outcome as string | undefined) ?? (res.isError ? 'error' : 'ok');
      return { output: JSON.stringify({ outcome, isError: res.isError === true, text: resultText(res.content ?? []) }) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  async close(): Promise<void> {
    if (this.state) await (await this.state).upstreams.close();
  }
}
