import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';

describe('examples/agent demo (scripted model)', () => {
  beforeAll(() => { execSync('pnpm build', { stdio: 'ignore' }); }, 60_000);

  it('sends the invoice email once through the gateway', () => {
    const out = execFileSync(process.execPath, ['examples/agent/demo.ts'], { encoding: 'utf8' });
    expect(out).toMatch(/mail__send_email\s+duplicate/);
    expect(out).toContain('emails actually sent: 1');
  }, 30_000);

  it('sends it twice without the gateway', () => {
    const out = execFileSync(process.execPath, ['examples/agent/demo.ts', '--no-gateway'], { encoding: 'utf8' });
    expect(out).toContain('emails actually sent: 2');
  }, 30_000);
});
