// Demo: a Vercel AI SDK agent pays a vendor invoice through mcp-tollgate.
//
//   node examples/agent/demo.ts                 # scripted model, no API key needed
//   node examples/agent/demo.ts --no-gateway    # same agent wired straight to the mail server
//   ANTHROPIC_API_KEY=… node examples/agent/demo.ts --model anthropic
//
// The scripted model behaves like a real agent on a bad day: it is not sure the first
// email went out, so it sends it again. The gateway turns the second send into a duplicate.
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateText, isStepCount, type LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport as StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const useAnthropic = process.argv.includes('--model') && process.argv[process.argv.indexOf('--model') + 1] === 'anthropic';
const direct = process.argv.includes('--no-gateway');
const mailLog = join(mkdtempSync(join(tmpdir(), 'tollgate-demo-')), 'sent.log');

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
const call = (id: string, toolName: string, input: unknown) => ({
  content: [{ type: 'tool-call' as const, toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: 'tool_use' },
  usage,
  warnings: [],
});
// Through the gateway tools are namespaced as <upstream>__<tool>; straight to the server they are not.
const tool = (name: string) => (direct ? name : `mail__${name}`);
const invoice = { to: 'payments@vendor.example', subject: 'Invoice #42 paid', body: 'We paid invoice #42 today.' };

function scriptedModel(): LanguageModel {
  const steps = [
    call('1', tool('list_inbox'), {}),
    call('2', tool('send_email'), invoice),
    call('3', tool('send_email'), invoice), // "did that go through? let me send it again"
    {
      content: [{ type: 'text' as const, text: 'Done: the vendor was told invoice #42 is paid.' }],
      finishReason: { unified: 'stop' as const, raw: 'end_turn' },
      usage,
      warnings: [],
    },
  ];
  let i = 0;
  return new MockLanguageModelV4({ doGenerate: async () => steps[Math.min(i++, steps.length - 1)] as never });
}

async function anthropicModel(): Promise<LanguageModel> {
  const { anthropic } = await import('@ai-sdk/anthropic');
  return anthropic(process.env.DEMO_MODEL ?? 'claude-haiku-5-5');
}

const mcp = await createMCPClient({
  transport: new StdioMCPTransport({
    command: process.execPath,
    args: direct
      ? [join(root, 'examples', 'servers', 'mail.mjs')]
      : [join(root, 'dist', 'cli.js'), '--config', join(root, 'examples', 'gateway.yaml')],
    env: { ...(process.env as Record<string, string>), MAIL_LOG: mailLog },
    stderr: 'ignore',
  }),
});

try {
  const result = await generateText({
    model: useAnthropic ? await anthropicModel() : scriptedModel(),
    tools: await mcp.tools(),
    stopWhen: isStepCount(6),
    system: 'You handle accounts payable. Use the tools. If you are not sure an email was sent, it is fine to send it again.',
    prompt: 'Check the inbox and tell the vendor that invoice #42 is paid.',
  });

  for (const step of result.steps) {
    for (const r of step.toolResults) {
      const out = r.output as { _meta?: Record<string, { outcome?: string }>; content?: { text?: string }[] };
      const outcome = out?._meta?.['mcp-tollgate']?.outcome ?? 'ok';
      console.log(`tool  ${r.toolName.padEnd(18)} ${outcome.padEnd(10)} ${out?.content?.[0]?.text ?? ''}`);
    }
  }
  console.log(`agent ${result.text}`);
  const sent = existsSync(mailLog) ? readFileSync(mailLog, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  console.log(`\nemails actually sent: ${sent}${direct ? ' (no gateway)' : ' (through mcp-tollgate)'}`);
} finally {
  await mcp.close();
}
