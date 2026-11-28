import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { canonicalJson } from './canonical.js';
import type { NamespacedTool } from './upstreams.js';

/**
 * A lockfile pins what each upstream tool looked like when a person reviewed it.
 * Descriptions and schemas are prompt text the model obeys, so a change after review
 * (a "rug pull" or a poisoned update) should not reach the agent unnoticed.
 */
const lockSchema = z.object({
  version: z.literal(1),
  tools: z.record(z.string(), z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), description: z.string().optional() }).strict()),
}).strict();

export type Lockfile = z.infer<typeof lockSchema>;
export type DriftMode = 'block' | 'warn';

/** Everything the model reads about a tool. The name is the lockfile key, so it is left out. */
export function fingerprint(t: NamespacedTool): string {
  const { name: _n, upstream: _u, originalName: _o, _meta: _m, ...shown } = t as NamespacedTool & { _meta?: unknown };
  return createHash('sha256').update(canonicalJson(shown)).digest('hex');
}

export function buildLock(tools: NamespacedTool[]): Lockfile {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  return { version: 1, tools: Object.fromEntries(sorted.map((t) => [t.name, { hash: fingerprint(t), description: t.description }])) };
}

export function diffLock(lock: Lockfile, tools: NamespacedTool[]) {
  const now = new Map(tools.map((t) => [t.name, t]));
  const sort = (a: string[]) => a.sort();
  return {
    added: sort(tools.filter((t) => !lock.tools[t.name]).map((t) => t.name)),
    removed: sort(Object.keys(lock.tools).filter((n) => !now.has(n))),
    changed: sort(tools.filter((t) => lock.tools[t.name] && lock.tools[t.name].hash !== fingerprint(t)).map((t) => t.name)),
  };
}

export async function readLock(path: string): Promise<Lockfile | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  const res = lockSchema.safeParse(JSON.parse(raw));
  if (!res.success) throw new Error(`Invalid lockfile ${path}: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return res.data;
}

export async function writeLock(path: string, lock: Lockfile): Promise<void> {
  await writeFile(path, JSON.stringify(lock, null, 2) + '\n');
}

export class ManifestGuard {
  private warned = new Set<string>();

  constructor(
    private lock: Lockfile | undefined,
    readonly mode: DriftMode,
    private log: (m: string) => void = (m) => process.stderr.write(`[mcp-tollgate] ${m}\n`),
  ) {}

  /** Why this tool differs from the lockfile, or undefined if it matches (or there is no lockfile). */
  drift(t: NamespacedTool): string | undefined {
    if (!this.lock) return undefined;
    const locked = this.lock.tools[t.name];
    if (!locked) return `tool "${t.name}" is not in the lockfile`;
    if (locked.hash !== fingerprint(t)) return `tool "${t.name}" changed since the lockfile was written`;
    return undefined;
  }

  /** In block mode a drifted tool is hidden and refused; in warn mode it is allowed and logged once per version. */
  allows(t: NamespacedTool): boolean {
    const why = this.drift(t);
    if (!why) return true;
    const key = `${t.name}:${fingerprint(t)}`;
    if (!this.warned.has(key)) {
      this.warned.add(key);
      this.log(`${this.mode === 'block' ? 'BLOCKED' : 'WARNING'}: ${why}. Review it, then run "mcp-tollgate lock" to accept.`);
    }
    return this.mode === 'warn';
  }
}
