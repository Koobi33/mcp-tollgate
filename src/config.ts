import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const upstreamName = z
  .string()
  .min(1)
  .refine((n) => !n.includes('__'), { message: 'upstream name must not contain "__" (reserved separator)' });

const upstreamSchema = z.discriminatedUnion('transport', [
  z.object({
    name: upstreamName,
    transport: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    inheritEnv: z.boolean().optional(),
    cwd: z.string().optional(),
  }).strict(),
  z.object({
    name: upstreamName,
    transport: z.literal('http'),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
  }).strict(),
]);

const policySchema = z.object({
  sideEffect: z.boolean().optional(),
  approval: z.boolean().optional(),
  maxAttemptsPerSession: z.number().int().positive().optional(),
}).strict();

const configSchema = z.object({
  upstreams: z
    .array(upstreamSchema)
    .min(1)
    .refine((u) => new Set(u.map((x) => x.name)).size === u.length, { message: 'duplicate upstream name' }),
  policies: z.record(z.string(), policySchema).default({}),
  limits: z
    .object({
      maxCallsPerSession: z.number().int().positive().default(50),
      loopRepeatThreshold: z.number().int().min(2).default(3),
      idempotencyWindowMs: z.number().int().positive().default(600000),
    })
    .strict()
    .default({ maxCallsPerSession: 50, loopRepeatThreshold: 3, idempotencyWindowMs: 600000 }),
  tracing: z
    .object({ otlpEndpoint: z.string().url(), headers: z.record(z.string(), z.string()).optional() })
    .strict()
    .optional(),
  recording: z.object({ dir: z.string().min(1) }).strict().optional(),
  meter: z.enum(['off', 'meta', 'text']).default('off'),
  manifest: z
    .object({ lockfile: z.string().min(1), onDrift: z.enum(['block', 'warn']).default('block') })
    .strict()
    .optional(),
}).strict();

export type UpstreamConfig = z.infer<typeof upstreamSchema>;
export type ToolPolicy = z.infer<typeof policySchema>;
export type GatewayConfig = z.infer<typeof configSchema>;

export const DEFAULT_MAX_ATTEMPTS = 2;

export function parseConfig(raw: unknown): GatewayConfig {
  const res = configSchema.safeParse(raw);
  if (!res.success) {
    const msg = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid config: ${msg}`);
  }
  return res.data;
}

/** Loads a YAML config; relative stdio upstream cwd values resolve against the config file's directory (default: that directory). */
export async function loadConfig(path: string): Promise<GatewayConfig> {
  const cfg = parseConfig(parseYaml(await readFile(path, 'utf8')));
  const base = dirname(resolve(path));
  for (const u of cfg.upstreams) if (u.transport === 'stdio') u.cwd = resolve(base, u.cwd ?? '.');
  if (cfg.manifest) cfg.manifest.lockfile = resolve(base, cfg.manifest.lockfile);
  if (cfg.recording) cfg.recording.dir = resolve(base, cfg.recording.dir);
  return cfg;
}

/** Policy keys that match none of the given tool names: a typo here silently disables protection. */
export function unmatchedPolicies(cfg: GatewayConfig, toolNames: string[]): string[] {
  return Object.keys(cfg.policies).filter((k) => !toolNames.some((n) => (k.includes('*') ? globMatch(k, n) : k === n)));
}

function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(name);
}

export function policyFor(cfg: GatewayConfig, toolName: string): ToolPolicy {
  let policy: ToolPolicy | undefined = cfg.policies[toolName];
  if (!policy) {
    const key = Object.keys(cfg.policies).find((k) => k.includes('*') && globMatch(k, toolName));
    policy = key ? cfg.policies[key] : undefined;
  }
  if (!policy) return {};
  if (policy.sideEffect && policy.maxAttemptsPerSession === undefined) {
    return { ...policy, maxAttemptsPerSession: DEFAULT_MAX_ATTEMPTS };
  }
  return { ...policy };
}
