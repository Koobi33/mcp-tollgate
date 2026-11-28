# MCP Reliability Gateway — Stages 1–2 (core + reliability) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A runnable open-source MCP gateway that proxies several MCP servers behind one endpoint, traces every tool call to OpenTelemetry/Langfuse, and blocks duplicate side effects, loops, and unapproved risky actions.

**Architecture:** The gateway is one MCP server (facing the agent) plus one MCP client per upstream server. `tools/list` aggregates upstream tools under namespaced names; `tools/call` runs through an ordered middleware chain (trace → loop guard → approval → idempotency → upstream). Policies per tool come from a YAML config.

**Tech Stack:** Node 22, TypeScript 5 (strict, ESM), pnpm, vitest, `@modelcontextprotocol/sdk`, `zod`, `yaml`, `@opentelemetry/api` + `@opentelemetry/sdk-trace-base` + `@opentelemetry/exporter-trace-otlp-http`.

**Spec:** https://claude.ai/artifact/BLSNnLsFF6nG1NNsncayTd ("MCP-шлюз с упором на надёжность: описание проекта"). This plan covers table rows of stages 1 and 2 only. Stages 3 (manifest lockfile, description trimming), 4 (trace → promptfoo tests, partial replay) and 5 (demo agent) get their own plans.

Working name `mcp-gateway` (repo dir and npm package `mcp-gateway`) is a placeholder until the project name is chosen.

## Global Constraints

- TypeScript and Node; no Python in this plan.
- Transports to agent: stdio and Streamable HTTP. Transports to upstreams: stdio and Streamable HTTP.
- Fail closed: if a policy cannot be enforced (e.g. approval needed but the client has no elicitation), the call is refused with an `isError` result, never passed through.
- The gateway never changes tool arguments or upstream results except to add `_meta["mcp-gateway"]`.
- "Runs in 5 minutes from the README" is an acceptance criterion (spec: failure condition).
- Every refusal is an MCP tool result with `isError: true` and a human-readable `text` content explaining why, so the model can react.

## Review Focus

1. Two upstreams expose a tool with the same name → both stay callable under distinct namespaced names (test in Task 2).
2. Same side-effect call with arguments in a different key order → treated as a duplicate (canonical JSON; test in Task 5).
3. Two identical side-effect calls in flight at the same time → upstream is called once, both callers get the same result (test in Task 5).
4. Upstream process dies or throws mid-call → caller gets an `isError` result, gateway keeps serving other upstreams, span is marked error (tests in Tasks 3 and 4).
5. Client without elicitation capability calls an `approval: true` tool → refused, not executed (test in Task 7).

---

### Task 1: Scaffold and config

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/config.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type UpstreamConfig =
    | { name: string; transport: 'stdio'; command: string; args?: string[]; env?: Record<string,string> }
    | { name: string; transport: 'http'; url: string; headers?: Record<string,string> };
  type ToolPolicy = { sideEffect?: boolean; approval?: boolean; maxAttemptsPerSession?: number };
  type GatewayConfig = {
    upstreams: UpstreamConfig[];
    policies: Record<string, ToolPolicy>;          // key: namespaced tool name, glob '*' allowed in the tool part
    limits: { maxCallsPerSession: number; loopRepeatThreshold: number; idempotencyWindowMs: number };
    tracing?: { otlpEndpoint: string; headers?: Record<string,string> };
  };
  function loadConfig(path: string): Promise<GatewayConfig>;
  function parseConfig(raw: unknown): GatewayConfig;   // throws ZodError with field path
  function policyFor(cfg: GatewayConfig, toolName: string): ToolPolicy;
  ```
- Defaults: `maxCallsPerSession: 50`, `loopRepeatThreshold: 3`, `idempotencyWindowMs: 600000`, `maxAttemptsPerSession: 2` for side-effect tools.

- [ ] **Step 1: Write failing tests** `parseConfig` applies the defaults above; rejects upstream names containing `__` (reserved separator) with a message naming the field; `policyFor(cfg, 'mail__send_email')` matches key `mail__*` and an exact key wins over a glob.
- [ ] **Step 2: Run** `pnpm vitest run test/config.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** with zod schemas; YAML via `yaml`.
- [ ] **Step 4: Run** → PASS. Also `pnpm tsc --noEmit` → no errors.
- [ ] **Step 5: Commit** `feat: config schema and loader`

### Task 2: Upstream manager

**Files:**
- Create: `src/upstreams.ts`, `test/helpers/fakeServer.ts`
- Test: `test/upstreams.test.ts`

**Interfaces:**
- Consumes: `UpstreamConfig` (Task 1).
- Produces:
  ```ts
  const SEP = '__';
  type NamespacedTool = Tool & { upstream: string; originalName: string };   // Tool from SDK types; name = `${upstream}${SEP}${originalName}`
  class UpstreamManager {
    constructor(configs: UpstreamConfig[], connect?: (c: UpstreamConfig) => Promise<Client>);  // injectable for tests
    start(): Promise<void>;                       // connects all; one failing upstream is logged and skipped, others start
    listTools(): Promise<NamespacedTool[]>;
    callTool(namespaced: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult>;
    close(): Promise<void>;
  }
  // test helper
  function fakeServer(name: string, tools: Array<{ name: string; handler: (args: any) => Promise<CallToolResult> | CallToolResult }>): Promise<Client>; // via InMemoryTransport.createLinkedPair()
  ```

- [ ] **Step 1: Write failing tests:** two fake upstreams `a` and `b`, both with tool `search` → `listTools()` names are `a__search` and `b__search`; `callTool('b__search', {q:'x'})` reaches b's handler with `{q:'x'}`; unknown name → `isError` result "unknown tool"; an upstream whose connect rejects does not stop the other from listing.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** using SDK `Client`, `StdioClientTransport`, `StreamableHTTPClientTransport`. Upstream exceptions become `isError` results with the error message.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: upstream manager with namespacing`

### Task 3: Gateway server and middleware chain

**Files:**
- Create: `src/middleware.ts`, `src/gateway.ts`
- Test: `test/gateway.test.ts`

**Interfaces:**
- Consumes: `UpstreamManager`, `GatewayConfig`, `policyFor`.
- Produces:
  ```ts
  type CallContext = {
    sessionId: string; tool: NamespacedTool; args: Record<string, unknown>;
    policy: ToolPolicy; server: Server;          // SDK low-level Server, for elicitation in Task 7
    meta: Record<string, unknown>;               // middlewares write here; copied to result._meta['mcp-gateway']
    signal?: AbortSignal;
  };
  type Next = () => Promise<CallToolResult>;
  type Middleware = (ctx: CallContext, next: Next) => Promise<CallToolResult>;
  function compose(mws: Middleware[], terminal: (ctx: CallContext) => Promise<CallToolResult>): (ctx: CallContext) => Promise<CallToolResult>;
  function refuse(reason: string, meta?: Record<string, unknown>): CallToolResult;   // isError + text, used by all guards
  function createGateway(cfg: GatewayConfig, upstreams: UpstreamManager, middlewares: Middleware[]): Server;
  ```
- Session id: the transport's `sessionId` when present (HTTP), else one id per process (stdio).

- [ ] **Step 1: Write failing tests:** `compose` runs middlewares in array order and a middleware returning without `next()` short-circuits; through an in-memory client, `tools/list` returns the namespaced tools with original descriptions and schemas; `tools/call` of a tool whose upstream handler throws returns `isError` and a following call to another upstream still succeeds; `ctx.meta` values appear in `result._meta['mcp-gateway']`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** with SDK `Server` + `ListToolsRequestSchema` / `CallToolRequestSchema` handlers. Advertise `tools.listChanged: false` for now.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: gateway server with middleware chain`

### Task 4: Tracing middleware

**Files:**
- Create: `src/mw/trace.ts`, `src/tracing.ts`
- Test: `test/trace.test.ts`

**Interfaces:**
- Produces:
  ```ts
  function initTracing(cfg: GatewayConfig['tracing']): { tracer: Tracer; shutdown(): Promise<void> };  // OTLP HTTP exporter; no-op tracer when cfg absent
  function traceMiddleware(tracer: Tracer): Middleware;
  ```
- Span name `execute_tool {namespaced}`; attributes: `gen_ai.operation.name='execute_tool'`, `gen_ai.tool.name` (namespaced), `mcp_gateway.upstream`, `mcp_gateway.session_id`, `mcp_gateway.args` (JSON, truncated to 4 KB), `mcp_gateway.outcome` ∈ `ok | error | refused | duplicate`; status ERROR when `isError`. Outcome is read from `ctx.meta.outcome` set by later middlewares, default from `isError`.

- [ ] **Step 1: Write failing tests** with `InMemorySpanExporter`: one span per call with the attributes above; upstream error → status ERROR and outcome `error`; 10 KB args are truncated to ≤ 4096 chars.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: OpenTelemetry tracing of tool calls`

### Task 5: Idempotency (duplicate side effects)

**Files:**
- Create: `src/mw/idempotency.ts`, `src/canonical.ts`
- Test: `test/idempotency.test.ts`

**Interfaces:**
- Produces:
  ```ts
  function canonicalJson(v: unknown): string;          // sorted keys, recursive
  function callKey(tool: string, args: unknown): string; // sha256 hex of `${tool}\n${canonicalJson(args)}`
  function idempotencyMiddleware(opts: { windowMs: number; now?: () => number }): Middleware;
  ```
- Applies only when `ctx.policy.sideEffect`. Per session: a successful result for the same key within `windowMs` is returned again without calling upstream, with `meta.outcome='duplicate'` and `meta.duplicateOf=<ISO time of first call>`. An in-flight call with the same key is awaited, not repeated. Failed results are not cached. Separately counts attempts per tool per session (any args); beyond `policy.maxAttemptsPerSession` → `refuse("…already attempted N times this session…")` with `meta.outcome='refused'`. (From the replay experiment: after a failure the agent retried 3–5 times with different recipients.)

- [ ] **Step 1: Write failing tests:** same call twice → upstream handler called once, second result has `_meta['mcp-gateway'].outcome === 'duplicate'`; `{to:'a',body:'b'}` vs `{body:'b',to:'a'}` → duplicate; after `windowMs` passes (fake `now`) → called again; two concurrent identical calls → handler called once; failing handler → second identical call reaches upstream; third differently-addressed attempt on a tool with `maxAttemptsPerSession: 2` → refused; non-side-effect tool → never deduplicated.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** with a per-session `Map<key, {at, promise|result}>`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: block duplicate side-effect calls`

### Task 6: Loop guard and session limits

**Files:**
- Create: `src/mw/loopGuard.ts`
- Test: `test/loopGuard.test.ts`

**Interfaces:**
- Consumes: `callKey` (Task 5), `refuse` (Task 3).
- Produces: `function loopGuardMiddleware(opts: { repeatThreshold: number; maxCallsPerSession: number }): Middleware;`
- Refuses when the same `callKey` occurs `repeatThreshold` times in a row in a session (the refused call is the one that reaches the threshold), or when the session's total calls would exceed `maxCallsPerSession`. Refusal text tells the model to stop repeating and report to the user. `meta.outcome='refused'`, `meta.reason='loop'|'limit'`.

- [ ] **Step 1: Write failing tests:** with threshold 3, calls 1–2 of the same key pass, call 3 refused; an interleaved different call resets the streak; call 51 with limit 50 refused; sessions are independent.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: loop guard and per-session call limit`

### Task 7: Human approval via elicitation

**Files:**
- Create: `src/mw/approval.ts`
- Test: `test/approval.test.ts`

**Interfaces:**
- Produces: `function approvalMiddleware(): Middleware;`
- When `ctx.policy.approval`: if the client did not declare the `elicitation` capability → `refuse("…requires human approval, but this client cannot ask for it…")`. Otherwise `ctx.server.elicitInput({ message, requestedSchema: { type:'object', properties: { approve: { type:'boolean' } }, required:['approve'] } })` where `message` names the tool and shows the arguments as JSON. Proceed only on `action === 'accept' && content.approve === true`; decline, cancel, error or timeout → refuse, `meta.outcome='refused'`, `meta.reason='not_approved'`.

- [ ] **Step 1: Write failing tests** with an in-memory client that declares elicitation and answers via `setRequestHandler(ElicitRequestSchema, …)`: accept+approve → upstream called; decline → refused, upstream not called; client without elicitation capability → refused, upstream not called.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: human approval for risky tools via elicitation`

### Task 8: CLI, transports, quickstart

**Files:**
- Create: `src/cli.ts` (bin `mcp-gateway`), `examples/gateway.yaml`, `examples/servers/mail.ts` (tiny stdio MCP server with `send_email` that logs and fails when `MAIL_FAIL=1`), `examples/langfuse/docker-compose.yml`, `README.md`
- Test: `test/cli.e2e.test.ts`

**Interfaces:**
- Consumes: everything above. Middleware order fixed: `[trace, loopGuard, approval, idempotency]`.
- CLI: `mcp-gateway --config <path> [--http <port>]`; default stdio. `--http` serves Streamable HTTP at `/mcp`. Exits non-zero with the zod error path on invalid config.

- [ ] **Step 1: Write failing e2e test:** spawn `node dist/cli.js --config examples/gateway.yaml` over stdio with the SDK client; list tools includes `mail__send_email`; calling it twice with the same args → second result `outcome: 'duplicate'` and the example server logged one send.
- [ ] **Step 2: Run** `pnpm build && pnpm vitest run test/cli.e2e.test.ts` → FAIL.
- [ ] **Step 3: Implement** CLI and example; README quickstart: install, run with Claude Desktop/Cursor/Claude Code config snippet, see traces in local Langfuse via docker compose.
- [ ] **Step 4: Run** → PASS; then follow README from a clean clone and time it (≤ 5 minutes to first deduplicated call).
- [ ] **Step 5: Commit** `feat: CLI, example config and quickstart`
