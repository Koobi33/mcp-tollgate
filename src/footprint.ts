import type { NamespacedTool } from './upstreams.js';

/** Rough token count: about 4 characters per token for JSON and English. Good enough to compare servers. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export type Footprint = {
  total: number;
  tools: number;
  upstreams: { name: string; tools: number; tokens: number }[];
  heaviest: { name: string; tokens: number }[];
};

/** What the tool definitions cost the agent in context on every request, before it does anything. */
export function footprint(tools: NamespacedTool[], top = 5): Footprint {
  const per = tools.map(({ upstream, originalName: _o, ...sent }) => ({ upstream, name: sent.name, tokens: estimateTokens(JSON.stringify(sent)) }));
  const byUpstream = new Map<string, { name: string; tools: number; tokens: number }>();
  for (const t of per) {
    const u = byUpstream.get(t.upstream) ?? { name: t.upstream, tools: 0, tokens: 0 };
    u.tools++;
    u.tokens += t.tokens;
    byUpstream.set(t.upstream, u);
  }
  return {
    total: per.reduce((n, t) => n + t.tokens, 0),
    tools: per.length,
    upstreams: [...byUpstream.values()].sort((a, b) => b.tokens - a.tokens),
    heaviest: [...per].sort((a, b) => b.tokens - a.tokens).slice(0, top).map(({ name, tokens }) => ({ name, tokens })),
  };
}

export function formatFootprint(fp: Footprint): string {
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
  const w = Math.max(...fp.upstreams.map((u) => u.name.length), 4);
  return [
    `tools/list: ${fp.tools} tools, ~${k(fp.total)} tokens in every request (estimate: 4 chars per token)`,
    ...fp.upstreams.map((u) => `  ${u.name.padEnd(w)}  ${u.tools} tools  ~${k(u.tokens)} tokens`),
    'heaviest tools:',
    ...fp.heaviest.map((t) => `  ${t.name}  ~${k(t.tokens)}`),
  ].join('\n');
}
