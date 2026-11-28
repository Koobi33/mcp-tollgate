import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { canonicalJson } from './canonical.js';
import { policyFor, type GatewayConfig } from './config.js';
import type { CallContext } from './middleware.js';
import { normalizeResult, type CallRecord } from './recording.js';
import type { UpstreamManager } from './upstreams.js';

export type ReplayReport = {
  passed: number;
  failed: { index: number; tool: string; expected: unknown; actual: unknown }[];
  skipped: { index: number; tool: string; why: string }[];
};

/** A server stand-in for replays: no client is attached, so nothing can be asked of a user. */
const noClient = { getClientCapabilities: () => ({}) } as unknown as Server;

/**
 * Runs recorded calls again through the gateway chain and compares outcome and result.
 * Calls keep their recorded session (prefixed), so dedupe and loop limits replay as they happened.
 * Side-effect tools are skipped unless includeSideEffects; approval tools are always skipped.
 */
export async function replay(
  records: CallRecord[],
  opts: { cfg: GatewayConfig; upstreams: UpstreamManager; run: (ctx: CallContext) => Promise<CallToolResult>; includeSideEffects?: boolean },
): Promise<ReplayReport> {
  const report: ReplayReport = { passed: 0, failed: [], skipped: [] };
  for (const [index, r] of records.entries()) {
    const policy = policyFor(opts.cfg, r.tool);
    if (policy.approval) {
      report.skipped.push({ index, tool: r.tool, why: 'needs human approval' });
      continue;
    }
    if (policy.sideEffect && !opts.includeSideEffects) {
      report.skipped.push({ index, tool: r.tool, why: 'side effect (use --include-side-effects)' });
      continue;
    }
    const expected = { outcome: r.outcome, result: r.result };
    const tool = await opts.upstreams.getTool(r.tool);
    if (!tool) {
      report.failed.push({ index, tool: r.tool, expected, actual: { outcome: 'missing', result: 'tool no longer exists' } });
      continue;
    }
    const meta: Record<string, unknown> = {};
    const res = await opts.run({ sessionId: `replay:${r.sessionId}`, tool, args: r.args, policy, server: noClient, meta });
    const actual = { outcome: (meta.outcome as string | undefined) ?? (res.isError ? 'error' : 'ok'), result: normalizeResult(res) };
    if (canonicalJson(actual) === canonicalJson(expected)) report.passed++;
    else report.failed.push({ index, tool: r.tool, expected, actual });
  }
  return report;
}
