# mcp-tollgate

An open MCP gateway that sits between your agent and its tools and makes tool calls safe to retry and easy to audit.

Other MCP gateways handle access, auth and routing. mcp-tollgate focuses on what goes wrong at runtime:

- **No duplicate side effects.** A tool marked `sideEffect: true` runs once per identical call within a window, and at most N real attempts per session, even when the agent retries with slightly different arguments.
- **Loop stop.** The same call repeated 3 times in a row is refused with a message telling the model to stop and report.
- **Human approval.** Tools marked `approval: true` ask the user through MCP elicitation before running. Clients that can't ask get a refusal, never a silent pass-through.
- **Traces for every call.** OpenTelemetry spans (GenAI conventions) you can send to Langfuse or any OTLP backend, with the outcome: `ok`, `error`, `duplicate` or `refused`.

Every refusal is a normal tool result with `isError: true` and a readable reason, so the model can react to it.

## Quickstart (5 minutes)

Requires Node 22+.

```bash
git clone https://github.com/Koobi33/mcp-tollgate && cd mcp-tollgate
corepack enable && pnpm install && pnpm build
node dist/cli.js --config examples/gateway.yaml   # stdio; Ctrl+C to stop
```

The example proxies a tiny mail server (`examples/servers/mail.mjs`) and marks `mail__send_email` as a side effect.

### Use it from your agent

Point your MCP client at the gateway instead of the servers behind it. Claude Desktop / Cursor style config:

```json
{
  "mcpServers": {
    "tollgate": {
      "command": "node",
      "args": ["/abs/path/mcp-tollgate/dist/cli.js", "--config", "/abs/path/mcp-tollgate/examples/gateway.yaml"],
      "cwd": "/abs/path/mcp-tollgate"
    }
  }
}
```

Claude Code: `claude mcp add tollgate -- node /abs/path/mcp-tollgate/dist/cli.js --config /abs/path/mcp-tollgate/examples/gateway.yaml`

Over HTTP instead: `node dist/cli.js --config examples/gateway.yaml --http 8080` and connect to `http://localhost:8080/mcp`. It binds to 127.0.0.1 and rejects foreign `Host` headers; there is no auth yet, so only use `--host 0.0.0.0` on a trusted network.

Ask the agent to send the same email twice: the second call comes back with `_meta["mcp-tollgate"].outcome = "duplicate"` and nothing is sent.

### See traces in Langfuse

Follow [examples/langfuse](examples/langfuse/README.md), then uncomment `tracing` in `gateway.yaml`.

## Config

```yaml
upstreams:              # stdio or http MCP servers; tools appear as <name>__<tool>
  # stdio: relative paths resolve against the config file; the server gets a minimal env
  # (PATH, HOME, …) plus `env` (with ${VAR} interpolation). Set inheritEnv: true to pass everything.
  - { name: mail, transport: stdio, command: node, args: [servers/mail.mjs], env: { MAIL_LOG: "${MAIL_LOG}" } }
  - { name: crm, transport: http, url: https://crm.example.com/mcp, headers: { Authorization: "Bearer …" } }
policies:               # exact names or globs on the tool part, exact wins; unknown keys are rejected,
                        # and a policy that matches no tool is reported at startup
  mail__send_email: { sideEffect: true, maxAttemptsPerSession: 2 }
  crm__delete_*:    { approval: true }
limits:
  maxCallsPerSession: 50
  loopRepeatThreshold: 3
  idempotencyWindowMs: 600000
tracing:
  otlpEndpoint: http://localhost:3000/api/public/otel/v1/traces
```

## Development

```bash
pnpm test        # vitest: unit + e2e over stdio and HTTP
pnpm typecheck
```

Roadmap: tool manifest lockfile (catch tools that change overnight), trimming tool descriptions, turning failed traces into regression tests for promptfoo, a demo agent on the Vercel AI SDK.

## License

MIT
