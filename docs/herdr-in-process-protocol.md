# Herdr In-Process Agent & Workflow Protocol (`tachikoma.*`, v1)

`pi-tachikoma` runs all subagents, forks, teammates, and workflows **in-process** inside the parent Pi process—avoiding the CPU/memory/startup overhead of spawning independent Node/Pi child terminals.

When the root Pi session runs inside any Herdr Core terminal (`HC_TERMINAL_ID` is set, on Windows, macOS, or Linux), `pi-tachikoma` automatically activates a bidirectional Herdr Core bridge (`src/agents/herdr/*`) using the independent `tachikoma.*` label namespace on the parent Pi terminal.

---

## 1. Transport Layer

- **Primary (zero subprocesses):** Direct JSON-RPC 2.0 over `HC_TERMINAL_SOCKET || HC_SOCKET` (Windows named pipe or Unix domain socket):
  - **RPC connection:** sends `hello` (`{ generation: 1, framed: false }`), then uses `terminal.get` and `terminal.label` (`{ terminal, labels: Record<string, string> }`).
  - **Subscription connection:** separate plain-mode connection sending `hello` (`{ generation: 1, framed: false }`) followed by `events.subscribe` (`{ terminal: HC_TERMINAL_ID }`). Receives initial terminal snapshot, real-time `event(type: "labels")` updates, and `missed` snapshots, with bounded backoff reconnect.
- **Fallback:** If the socket endpoint is unavailable, reads/writes fall back to `hc get <id> --json` and `hc label <id> k=v ...` (mapping `HC_SOCKET` from `HC_TERMINAL_SOCKET || HC_SOCKET`).
- **Throttling & Coalescing:**
  - Structural/lifecycle changes (node created/removed, `state` or `stage` changed, `ack` written) flush within ~30 ms.
  - High-frequency metric/activity updates (`act`, `tools`, `tokens`, `done`) coalesce and throttle to ~600 ms.

---

## 2. Label Schema (All on `HC_TERMINAL_ID`)

Removing a label writes an empty string (`""`).

### 2.1 `tachikoma.meta` (Pi → Mod)

Published while the root Pi session is active; removed on non-reload `session_shutdown`.

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "pid": 12345,
  "at": 1733000000000,
  "caps": ["open", "stop", "interrupt", "message", "dismiss", "workflow"]
}
```

### 2.2 `tachikoma.node.<id>` (Pi → Mod)

#### Agent Node (`subagent` | `fork` | `teammate`)
Key: `tachikoma.node.<agentId>`

- Present for non-terminal `subagent` and `fork` (`starting`, `running`, `interrupted`).
- Present for `teammate` across `starting`, `running`, `idle`, and `interrupted`, until stopped/removed.
- Nested subagents carry `"parent": "<parentAgentId>"`.

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "kind": "subagent",
  "id": "a1b2c3d4",
  "name": "researcher",
  "role": "Explore",
  "desc": "Inspect auth middleware",
  "state": "running",
  "parent": "e5f60718",
  "at": 1733000000000,
  "idleAt": 1733000042000,
  "act": "read src/auth.ts",
  "tools": 5,
  "tokens": 4200,
  "file": "/abs/path/to/transcript.jsonl",
  "wt": "worktree-branch"
}
```

#### Workflow Node (`workflow`)
Key: `tachikoma.node.wf-<runId>`

Present while `state` is `"running"`, `"paused"`, or `"stopping"`.

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "kind": "workflow",
  "id": "wf-<runId>",
  "runId": "<runId>",
  "name": "audit",
  "state": "running",
  "stage": "analyze",
  "done": 4,
  "total": 12,
  "running": 3,
  "at": 1733000000000,
  "tokens": 18400,
  "dir": "/abs/path/to/workflow-dir"
}
```

#### Running Workflow Agent Node (`workflow-agent`)
Key: `tachikoma.node.wfa-<runId>-<index>`

Present only while `agent.state === "running"`, nested under its workflow via `"parent": "wf-<runId>"`.

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "kind": "workflow-agent",
  "id": "wfa-<runId>-2",
  "runId": "<runId>",
  "index": 2,
  "parent": "wf-<runId>",
  "name": "audit-auth",
  "role": "Explore",
  "stage": "analyze",
  "state": "running",
  "at": 1733000010000,
  "act": "grep session",
  "tools": 2,
  "tokens": 1500,
  "file": "/abs/path/to/agent-transcript.jsonl",
  "wt": "worktree-branch"
}
```

### 2.3 `tachikoma.cmd.<reqId>` (Mod → Pi)

A Herdr mod issues a command via `hc(["label", terminalAddress, "tachikoma.cmd.<reqId>=<json>"])`.

- `<reqId>` must match `/^[A-Za-z0-9_-]{1,64}$/`.
- `s` **must** equal `tachikoma.meta.s` (prevents stale commands from running on a different session).

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "action": "open | stop | interrupt | message | dismiss | workflow.pause | workflow.resume | workflow.stop | workflow.skip | workflow.retry",
  "target": { "kind": "agent", "id": "a1b2c3d4" },
  "text": "Optional message text (required for action='message', max 16384 chars)",
  "at": 1733000050000
}
```

Workflow targets use `{ "kind": "workflow", "runId": "<runId>", "agentIndex": 2 }` (`agentIndex` is optional for `open`, required for `workflow.skip` and `workflow.retry`).

### 2.4 `tachikoma.ack.<reqId>` (Pi → Mod)

Upon receiving a valid `tachikoma.cmd.<reqId>`:
1. `pi-tachikoma` immediately deletes `tachikoma.cmd.<reqId>` (`""`).
2. Executes the action in-process (for `open`, smoothly closes any currently open suite modal and opens the requested transcript or workflow inspector immediately).
3. Writes `tachikoma.ack.<reqId>` and auto-expires it after 15 seconds (keeping at most 16 recent acks):

```json
{
  "v": 1,
  "s": "<pi-session-id>",
  "ok": true,
  "message": "Opened agent transcript",
  "at": 1733000050012
}
```

On error, `"ok": false` with `"error": "<reason>"`.

---

## 3. Session Lifecycle & Parent State Aggregation

- **`session_start`:** Reconciles existing `tachikoma.*` labels on `HC_TERMINAL_ID`, removing stale entries from crashed/prior sessions while keeping live nodes that survived `/reload`.
- **`/reload` (`session_shutdown` with `reason === "reload"`):** Keeps active labels on the terminal to avoid sidebar flicker until the reloaded extension re-binds.
- **Session quit/switch (`reason !== "reload"`):** Removes all owned `tachikoma.*` labels before disconnecting (bounded 2 s flush timeout).
- **Parent Herdr `working`/`idle` aggregation (`src/activity/register.ts`):** The parent Pi terminal stays `working` in Herdr whenever the root turn is active **or** any in-process `subagent`, `fork`, running `teammate` (`starting`/`running`, excluding `idle`), or running `workflow` is active. It transitions to `idle` only when both root and active background work settle.

---

## 4. Reference Herdr Mod

See [herdr-mod/tachikoma-agents/](../herdr-mod/tachikoma-agents/README.md) for a standalone lightweight MIT Herdr mod whose `protocol.js` and `client.js` can be used standalone or imported directly into a custom Paddock sidebar mod.
