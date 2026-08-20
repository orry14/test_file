# MCP probe — what the installed Agent SDK actually supports

Step 2 of the Collab build: a disposable technical spike answering one question —
**can our exact Claude Agent SDK version invoke a local MCP server from Workbench?**

**Answer: yes, proven end to end.** Everything below was measured against the
installed package, not documentation or memory.

- Probe: `apps/desktop/app/electron/mcp-probe.cjs` — **DELETED in Step 8**, having served
  its purpose. This document is kept as the empirical record of how the installed SDK
  behaves; the measurements below are still the basis for the production MCP design.
- Wiring: `apps/desktop/app/electron/workbench.cjs`, one spread, inert unless `ROPETEAM_MCP_PROBE=1`
- Date: 18 Aug 2026

---

## A. Installed SDK version

`@anthropic-ai/claude-agent-sdk` **0.3.223**, resolved to:

```
node_modules/.pnpm/@anthropic-ai+claude-agent-sdk@0.3.223_@anthropic-ai+sdk@0.116.0_zod@3.25.76__@modelcon_65adc01331a8e235f66e4f836fc36f2b/node_modules/@anthropic-ai/claude-agent-sdk
```

`main: sdk.mjs`, `types: sdk.d.ts` (320 KB of declarations — the authority used here).

Runtime exports relevant to MCP, confirmed by loading the module:

```
createSdkMcpServer, query, tool
```

Peer dependencies declared:

```json
"peerDependencies": {
  "@anthropic-ai/sdk": ">=0.93.0",
  "@modelcontextprotocol/sdk": "^1.29.0",
  "zod": "^4.0.0"
}
```

---

## B. Exact `mcpServers` option shape

`sdk.d.ts:1708`:

```ts
mcpServers?: Record<string, McpServerConfig>;
```

`sdk.d.ts:1068`:

```ts
export declare type McpServerConfig =
  | McpStdioServerConfig
  | McpSSEServerConfig
  | McpHttpServerConfig
  | McpSdkServerConfigWithInstance;
```

**Multiple servers are supported** — it is a keyed record. The key becomes the
server name, and tools are namespaced `mcp__<serverKey>__<toolName>`
(observed: `mcp__ropeteam-probe__probe_context`).

### The zod finding — corrects the investigation

The Collab investigation (§2) said the MCP SDK is "already present in the
desktop dependency tree… building the server adds no new third-party
dependency." **That is wrong under pnpm's strict layout.** Measured:

```
require.resolve('zod')                      from apps/desktop/app → MODULE_NOT_FOUND
require.resolve('@modelcontextprotocol/sdk') from apps/desktop/app → MODULE_NOT_FOUND
```

Both exist as *siblings of the SDK* inside its own virtual store directory, so
the SDK resolves them fine — but `apps/desktop/app` cannot. And they are needed:

```
sdk.tool('probe_context', 'desc', { message: { type: 'string' } }, handler)   // returns a definition
sdk.createSdkMcpServer({ tools: [thatDefinition] })
  → Error: inputSchema must be a Zod schema or raw shape, received an unrecognized object
```

So `type: 'sdk'` requires a real Zod schema, and **production must add `zod` as a
direct dependency of `apps/desktop/app`.** The probe borrows the SDK's own
resolution scope via `createRequire` — acceptable for a spike, not for production.

Note the range mismatch: the peer asks `zod: ^4.0.0`, the lockfile resolves
`zod@3.25.76`. **3.25.76 works** — `createSdkMcpServer` accepted its raw shape and
produced correct JSON Schema. Pin deliberately rather than inheriting this by
accident.

---

## C. Transports supported

All four, verbatim from `sdk.d.ts`:

```ts
McpStdioServerConfig = { type?: 'stdio'; command: string; args?: string[];
                         env?: Record<string,string>; timeout?: number; alwaysLoad?: boolean }

McpSSEServerConfig   = { type: 'sse';  url: string; headers?: Record<string,string>;
                         tools?: McpServerToolPolicy[]; timeout?: number; alwaysLoad?: boolean }

McpHttpServerConfig  = { type: 'http'; url: string; headers?: Record<string,string>;
                         tools?: McpServerToolPolicy[]; timeout?: number; alwaysLoad?: boolean }

McpSdkServerConfig   = { type: 'sdk';  name: string }      // + { instance: McpServer }
```

`type: 'stdio'` is the default when `type` is omitted.

**`type: 'sdk'` is the one that matters for Workbench**: the server runs
*in the same process*, with no child, no port, and no stdio pipe.

---

## D. Minimal working configuration

```js
const sdk = require('@anthropic-ai/claude-agent-sdk');
const { z } = require('zod');                       // must be a real dependency

const probeTool = sdk.tool(
  'probe_context',
  'Echoes a message back.',
  { message: z.string() },                          // zod RAW SHAPE, not z.object({...})
  async (args) => ({
    content: [{ type: 'text', text: JSON.stringify({ ok: true, message: args.message }) }],
  }),
);

sdk.query({
  prompt: input(),
  options: {
    cwd,
    mcpServers: {
      'ropeteam-probe': sdk.createSdkMcpServer({
        name: 'ropeteam-probe', version: '0.0.1', tools: [probeTool],
      }),
    },
  },
});
```

The handler must return a `CallToolResult` — `{ content: [{ type: 'text', text }] }`.
There is no structured-output channel; **everything crosses as text**, so the
Context Hub's payloads will be JSON strings inside `content[].text`.

### Tool discovery is deferred by default

Measured, same prompt, twice:

| Config | Tools Claude called |
|---|---|
| default | `["ToolSearch", "mcp__ropeteam-probe__probe_context"]` |
| `alwaysLoad: true` | `["mcp__ropeteam-probe__probe_context"]` |

By default MCP tools sit behind tool search and cost an extra round trip.
`alwaysLoad: true` (per-tool via `tool(..., { alwaysLoad: true })`, or per-server
on `createSdkMcpServer`) puts them in the turn-1 prompt. The declarations warn
this "blocks startup until the server is connected (capped at the standard 5s
connect timeout)" — a real trade for an in-process server that connects instantly,
worth taking for the handful of core context tools.

---

## E. Process lifecycle

**For `type: 'sdk'` there is no process.** The server is an object in the
Electron main process; the SDK connects to it over an in-memory transport.
Nothing to spawn, supervise, restart, or shut down. Workbench manages no
lifecycle at all.

**For `type: 'stdio'` the SDK spawns and owns the child.** We never call
`spawn` ourselves; the SDK starts it from `command`/`args` and tears it down
with the query.

Server status is reported in the `system/init` message:

```
[init] mcp_servers=[{"name":"ropeteam-probe","status":"connected"}]
[init] mcp_servers=[{"name":"broken","status":"failed"}]
```

That field is the observable signal a production Workbench should surface.

---

## F. Error behavior

Measured across five failure modes. **The headline: nothing fails the run.**

| Failure | `sdk.query()` | Result | What Claude sees |
|---|---|---|---|
| Command does not exist | does **not** throw | `ok=true`, ~3.7s | server `status: "failed"`, tools absent |
| Process starts then exits(1) | does **not** throw | `ok=true`, ~3.4s | server `status: "failed"` |
| Process starts, never speaks | does **not** throw | `ok=true`, **~30.7s** | server `status: "failed"` after a connect timeout |
| Tool handler throws | does **not** throw | `ok=true` | `isError=true`, exact message: `probe: deliberate tool failure` |
| Claude never calls the tool | n/a | `ok=true` | nothing |

Two consequences worth carrying into production:

1. **A broken MCP server degrades silently.** The session continues without the
   tools and the member is never told. Workbench must read `mcp_servers` from
   `init` and surface a failed server itself.
2. **A hanging server costs ~30 seconds** of first-turn latency. An in-process
   server cannot hang this way, which is another argument for `type: 'sdk'`.

**No automatic restart was observed** — a server that failed stayed failed for
the run.

### Input validation happens before the handler

Driving the server directly through an in-memory MCP client:

```
tools/list -> inputSchema: {"type":"object","properties":{"message":{"type":"string"}},
                            "required":["message"],"additionalProperties":false,
                            "$schema":"http://json-schema.org/draft-07/schema#"}

valid       -> isError=false
wrong type  -> isError=true   MCP error -32602: Input validation error … expected "string", received "number"
missing arg -> isError=true   MCP error -32602: … received "undefined"
unknown tool-> isError=true   MCP error -32602: Tool no_such_tool not found
handler ran 1 time — invalid input never reached it
```

Zod generates JSON Schema draft-07 with `additionalProperties: false`, and the
MCP layer rejects bad arguments **before** the handler runs. That is a real
safety property for the Context Hub, though it is a *shape* check only — it is
not an authorization boundary, and the server must still re-derive identity.

Note: attempting to force malformed input *through Claude* did not work — asked
to send the number `42`, Claude sent `"42"` and the call succeeded. Client-side
coercion means the validation path is only reliably reachable by a hostile
client, which is exactly the threat model the production server must assume.

---

## G. Environment behavior

`env?: Record<string, string>` exists **only on `McpStdioServerConfig`** — it is
what gets handed to the spawned child. `type: 'sdk'` has no `env` field because
there is no child: the server simply shares the parent's `process.env`.

`options.env` (passed to `sdk.query()`) is the environment of the **Claude CLI**
child, and Workbench already sets it to `claudeCli.childEnv()`, which deletes
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and every
provider-routing variable. Verified again during this probe — `childEnv()` is
unmodified and returns none of those three.

---

## H. What Workbench needs for production

1. **Add `zod` to `apps/desktop/app` dependencies.** Non-negotiable for
   `type: 'sdk'`. Decide 3 vs 4 deliberately; 3.25.76 is proven to work.
2. **Use `type: 'sdk'`, not stdio, for Workbench.** No process to supervise, no
   30s hang risk, no credential crossing a process boundary, and direct access
   to the serialized signed-request queue from Step 1.
3. **Set `alwaysLoad: true`** on the core context tools to drop the `ToolSearch`
   round trip.
4. **Surface `mcp_servers` status** from the `init` message — a failed server is
   currently invisible to the member.
5. **Return JSON as text** in `content[].text`; there is no structured channel.
6. **Keep the registration a spread**, as the probe does, so a disabled or
   unavailable server yields no `mcpServers` key at all.
7. Terminal Claude still needs a **separate stdio bridge** — `type: 'sdk'` only
   serves in-process SDK callers, not `claude` run from a shell.

---

## I. Step 2.5 — MCP tool concurrency (measured)

The open question from §I: *does the SDK dispatch MCP tool calls in parallel?*
It matters because Step 1 serializes every device-signed request through a
per-device FIFO, and parallel MCP calls would queue behind each other.

**Answer: the MCP transport is fully concurrent. The model, in this
configuration, never gave it more than one call at a time.** Those are two
separate facts and the distinction is the whole finding.

### Method

Three identical tools (`probe_a` / `probe_b` / `probe_c`), each recording
`enter`/`exit` against a monotonic clock (`performance.now`) and sleeping 500ms,
sharing an in-flight counter. Offsets below are ms from the first handler entry.

### Result 1 — through Claude: strictly one at a time

Five trials (deferred and `alwaysLoad`, escalating prompts up to "emit all three
tool calls in ONE message"). Every trial was identical in shape:

```
probe_a:    0 →  501
probe_b:  510 → 1012      maxInFlight = 1
probe_c: 1019 → 1521      total ~9.4–12.5s
```

Non-overlapping, ~10ms apart — the signature of serialization. And the batching
record shows why: Claude emitted **one `tool_use` block per assistant message**
every time.

```
batches: [["mcp__ropeteam-probe__probe_a"],
          ["mcp__ropeteam-probe__probe_b"],
          ["mcp__ropeteam-probe__probe_c"]]
```

This is model behaviour, not a transport property. A control run against
*built-in* tools ("read three files in parallel") produced the same shape —
`[["Bash"],["Bash"],["Bash"]]` — so nothing in this configuration batched at all.

### Result 2 — the transport itself: fully concurrent

Driving the same SDK MCP server directly over an in-memory MCP client, three
`callTool` requests issued at once:

```
probe_a: 0 → 501
probe_b: 0 → 504     maxInFlight = 3
probe_c: 0 → 504     wall = 505ms  (not 1500ms)
```

All three entered at offset 0 and the whole batch cost one delay, not three.
**The MCP layer does not serialize anything.** If the model ever emits multiple
`tool_use` blocks in one message, the SDK will dispatch them concurrently.

### What this means for the Step 1 FIFO

**Keep it, unchanged.** The reasoning is not "concurrency was observed" — it
wasn't, through the model. It is that the only thing preventing concurrency is a
model-behaviour detail that is outside our control and can change with a model
version, a prompt, or an SDK update. The transport underneath is proven
concurrent, so the FIFO is the thing standing between a future batched turn and
a burst of 409s.

Current cost of the FIFO is therefore **zero**: with one MCP call in flight at a
time, requests never queue. If batching does start happening, the FIFO converts
what would be 409 errors into added latency — the correct failure direction.

### Consequences for the Context Client (Step 3)

- **Do not parallelize reads inside a single tool handler.** With a per-device
  FIFO, `Promise.all` over three signed requests yields no speed-up and only
  makes head-of-line blocking worse. Fetch sequentially, or better:
- **Batch server-side instead.** One `project_context` call that returns PRD +
  counts + freshness in a single signed request beats three round trips. This is
  an argument for coarser, well-shaped tools over many fine-grained ones —
  which is how §4 of the investigation already specifies them.
- **Latency budget:** each MCP tool call already costs a model round trip
  (~3s observed per call). One signed HTTP request (~100–400ms) inside it is
  noise. Optimising the transport would be optimising the wrong layer.

**No additional transport design is required.** The Step 1 FIFO is sufficient
and correctly placed.

### Re-running this measurement

```
ROPETEAM_MCP_PROBE=1 node /tmp/conc-run.cjs "<prompt>" [always]
```

Worth repeating whenever the pinned model or the SDK version changes, since
Result 1 is the half that can drift.

---

## J. What remains UNKNOWN

- **Whether an in-process `type: 'sdk'` server survives `query.interrupt()`** and
  Workbench's stop path cleanly. Not exercised — the probe's runs all ran to completion.
- **Behavior across a `resume`d session.** Whether `mcpServers` must be
  re-supplied on resume, and whether tool schemas are re-sent, is untested.
- **`McpServerToolPolicy`** (the `tools?:` field on sse/http configs) — not
  present on stdio or sdk configs, and its semantics were not investigated.
- ~~**Concurrency.**~~ RESOLVED in §I: the transport is concurrent; the
  model serialized in all five trials. FIFO stays.
- **Whether a failed server is retried on a later turn** within the same session.
- The exact connect timeout for a hanging stdio server (~30s observed, not the
  documented 5s; the 5s figure is stated only for the `alwaysLoad` path).

---

## The probe has been deleted (Step 8)

`mcp-probe.cjs` and its `workbench.cjs` hooks were removed once the production MCP
implementation (`mcp-context.cjs`) had replaced everything the probe was proving.
No references to it remain in application code.

What replaced it: `type: 'sdk'` in-process registration, `alwaysLoad: true` on every
tool, `mcpServers` status surfaced through the Workbench `init` event, and a
disabled-state marker server for orgs without Collab.
