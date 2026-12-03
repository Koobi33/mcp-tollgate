import { describe, it, expect } from 'vitest';
import { footprint, formatFootprint } from '../src/footprint.js';
import type { NamespacedTool } from '../src/upstreams.js';

const tool = (upstream: string, name: string, description: string): NamespacedTool => ({
  name: `${upstream}__${name}`, upstream, originalName: name, description, inputSchema: { type: 'object' },
});

describe('footprint', () => {
  it('estimates tokens per upstream from what tools/list sends, heaviest first', () => {
    const tools = [tool('mail', 'send', 'x'.repeat(40)), tool('gh', 'search', 'y'.repeat(4000)), tool('gh', 'get', 'z')];
    const fp = footprint(tools);
    expect(fp.upstreams.map((u) => u.name)).toEqual(['gh', 'mail']);
    expect(fp.upstreams[0].tools).toBe(2);
    expect(fp.total).toBe(fp.upstreams[0].tokens + fp.upstreams[1].tokens);
    expect(fp.heaviest[0].name).toBe('gh__search');
    expect(fp.heaviest[0].tokens).toBeGreaterThan(1000);
  });

  it('does not count gateway-internal fields', () => {
    const fp = footprint([tool('mail', 'send', '')]);
    const sent = JSON.stringify({ name: 'mail__send', description: '', inputSchema: { type: 'object' } });
    expect(fp.total).toBe(Math.ceil(sent.length / 4));
  });

  it('formats a short report', () => {
    const out = formatFootprint(footprint([tool('mail', 'send', 'x'.repeat(400))]));
    expect(out).toMatch(/^tools\/list: 1 tools, ~\d+ tokens/);
    expect(out).toMatch(/mail\s+1 tools\s+~\d+ tokens/);
  });
});
