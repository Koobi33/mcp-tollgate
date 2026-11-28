import { appendFileSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Middleware } from './middleware.js';

/** One tool call as the gateway saw it. Recordings are JSONL: one CallRecord per line. */
export type CallRecord = {
  v: 1;
  ts: string;
  sessionId: string;
  tool: string;
  args: Record<string, unknown>;
  outcome: string;
  reason?: string;
  durationMs: number;
  result: { isError: boolean; content: CallToolResult['content'] };
};

const MAX_TEXT = 16_384;
const TRUNC = '…[truncated]';

/** The comparable part of a result: error flag plus content, with long text cut. */
export function normalizeResult(r: CallToolResult): CallRecord['result'] {
  return {
    isError: r.isError === true,
    content: (r.content ?? []).map((c) =>
      c.type === 'text' && c.text.length > MAX_TEXT ? { ...c, text: c.text.slice(0, MAX_TEXT) + TRUNC } : c,
    ),
  };
}

export function recordMiddleware(
  sink: (r: CallRecord) => void,
  now: () => number = Date.now,
  log: (m: string) => void = (m) => process.stderr.write(`[mcp-tollgate] ${m}\n`),
): Middleware {
  return async (ctx, next) => {
    const start = now();
    const result = await next();
    const r: CallRecord = {
      v: 1,
      ts: new Date(start).toISOString(),
      sessionId: ctx.sessionId,
      tool: ctx.tool.name,
      args: ctx.args,
      outcome: (ctx.meta.outcome as string | undefined) ?? (result.isError ? 'error' : 'ok'),
      ...(ctx.meta.reason ? { reason: String(ctx.meta.reason) } : {}),
      durationMs: now() - start,
      result: normalizeResult(result),
    };
    try {
      sink(r);
    } catch (e) {
      log(`recording failed: ${(e as Error).message}`);
    }
    return result;
  };
}

/** Appends to <dir>/<timestamp>-<pid>.jsonl; synchronous so a crash loses at most the call in flight. */
export function fileSink(dir: string): { path: string; write: (r: CallRecord) => void } {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.jsonl`);
  return { path, write: (r) => appendFileSync(path, JSON.stringify(r) + '\n') };
}

export async function readRecords(path: string): Promise<CallRecord[]> {
  const lines = (await readFile(path, 'utf8')).split('\n');
  const out: CallRecord[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let r: CallRecord;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Error(`${path}: line ${i + 1} is not JSON`);
    }
    if (r.v !== 1 || typeof r.tool !== 'string' || !r.result) throw new Error(`${path}: line ${i + 1} is not a mcp-tollgate call record`);
    out.push(r);
  });
  return out;
}
