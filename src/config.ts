import { readFile } from 'node:fs/promises';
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
  }),
  z.object({
    name: upstreamName,
    transport: z.literal('http'),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);

const policySchema = z.object({
  sideEffect: z.boolean().optional(),
  approval: z.boolean().optional(),
  maxAttemptsPerSession: z.number().int().positive().optional(),
});

const configSchema = z.object({
  upstreams: z.array(upstreamSchema).min(1),
  policies: z.record(z.string(), policySchema).default({}),
  limits: z
    .object({
      maxCallsPerSession: z.number().int().positive().default(50),
      loopRepeatThreshold: z.number().int().min(2).default(3),
      idempotencyWindowMs: z.number().int().positive().default(600000),
    })
    .default({ maxCallsPerSession: 50, loopRepeatThreshold: 3, idempotencyWindowMs: 600000 }),
  tracing: z
    .object({ otlpEndpoint: z.string().url(), headers: z.record(z.string(), z.string()).optional() })
    .optional(),
});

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

export async function loadConfig(path: string): Promise<GatewayConfig> {
  return parseConfig(parseYaml(await readFile(path, 'utf8')));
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
