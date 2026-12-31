# ACP server

Install the `pi-tachikoma` package in Pi 1.8.0 or newer (tested with 1.12.0), then configure the editor to launch:

```json
{ "command": "pi", "args": ["--mode", "rpc", "--acp"] }
```

Use an absolute path if the editor cannot find Pi. Replace old `tachikoma-acp` or direct Node bundle commands with this invocation. The plugin starts the bundled service; users do not need a separate executable or build step. If another extension emits Pi RPC data before the ACP handshake, disable that extension for this invocation.

## Configuration

- `PI_ACP_PI_COMMAND`: Pi executable override; defaults to `pi` (`pi.cmd` on Windows).
- `PI_CODING_AGENT_DIR`: Pi agent directory for settings, models, prompts, sessions, and ACP state (`acp/session-map.json`); defaults to `~/.pi/agent`.
- `PI_ACP_ENABLE_EMBEDDED_CONTEXT=true`: advertise embedded-context prompt support.
- `PI_ACP_KEEPALIVE_MS=0`: disable periodic session keepalives.
- `PI_ACP_VERSION_TIMEOUT_MS`: MCP version-probe timeout in milliseconds (default `15000`; invalid values use the default).
- `PI_ACP_MCP_STRICT=1` (or `true`): fail session startup when client MCP injection cannot be verified, instead of warning and skipping those servers.

Each live ACP session gets its own `pi --mode rpc` process. Pi credentials and extensions remain managed by Pi. ACP subprocesses do not inherit Herdr terminal markers or the parent process's MCP descriptor. The server does not provide interactive login over stdio; use Pi in a terminal to configure credentials.

## Client-provided MCP servers

Both ACP versions support stdio, HTTP and MCP-over-ACP. To provide a server over the existing ACP connection, handle `mcp/message` on the client and include its declaration in the session setup request:

```json
{ "mcpServers": [{ "type": "acp", "name": "editor", "serverId": "editor-1" }] }
```

Use a unique Pi server name (letters, digits, underscores or hyphens) and the client's opaque server ID. The SDK's authenticated loopback bridge connects Pi's native MCP client using MCP `2026-07-28`. The provider must support `server/discover`, not the legacy `initialize` handshake. Before the setup response is written, only discovery and `tools/list` are forwarded, without a session ID. Later calls include the active session ID. Pi does not send the tool-call ID over HTTP, so the bridge omits it.

Repeat the original declarations when resuming a live session. Closing the session or losing its Pi process revokes that binding. Cold resume, v1 load and fork use only the supplied declarations and receive fresh endpoints. The temporary endpoint and authorization header are not saved in the session map or passed to subagents. Ordinary stdio and HTTP entries keep their native protocol negotiation.

## Protocol and behavior

The package pins `@agentclientprotocol/sdk` 2.15.0. v1 remains available for existing clients; v2 is the SDK's experimental draft adapter. v2 supports session lifecycle, model/thinking options, status and titles, replay from the start, request cancellation, and streamed tool/terminal updates. Pi does not implement ACP archive, rewind, per-tool cancellation, or additional workspace roots; these are not advertised.

Built-in Agent calls forward child messages, thoughts, and completed tool results with scoped metadata on both adapters. On v2 the child is also declared through the native `subagent_update` upsert, Agent tool cards reference it with a `session` content item, and its final state is mirrored as a child `state` snapshot; completion updates the original parent tool card. Updates follow persisted JSONL message boundaries, not individual model tokens. Session/load and replay-from-start include child history and declarations. On v2 each replayed child gets its own `replay_complete`. Clients can query known children with `session/status` and `session/options`, and send `session/cancel` while the child advertises `capabilities.cancel`. Cancelling a parent also stops the foreground children it is waiting for, not independent background work. Clients cannot prompt or load children as standalone sessions. Child transcripts are restricted to the owning session’s subagent and workflow directories.

Session history hides Tachikoma subagent/workflow/worktree-clone sessions. Deleting a parent removes its ACP-owned session artifacts but does not delete the Git worktree or working files. Close other Pi instances using a session before deletion; cross-process locking is not provided.

See the [migration design and verification record](acp-server-design.md) for protocol details and current limitations.

## Lonewolf prompt enhancement

With `tachikoma.lonewolf.promptEnhancement` enabled (experimental, default on), the first task on a new chain is **one ACP prompt but two Pi runs**. The first assistant response is an intermediate draft. ACP keeps the original prompt, cancellation and queue open until the execution run settles or the submission fails. When cumulative model counters are available, prompt usage includes both runs; context occupancy is reported separately.

Raw RPC clients must track live `entry_appended` custom checkpoints of type `pi-tachikoma:lonewolf-state`. Match the initial user `message_end` timestamp to `enhancement.u1Timestamp`, then track the session ID, chain ID/index and `enhancement.u1` entry ID. Ignore replayed checkpoints. During `enhancing` / `submitting` the first `agent_settled` is **not** success. Wait for `executing` with a distinct `u2` and its settlement. Handle `cancelled`, `submission_unconfirmed`, handoff and process exit separately; do not count settlements. The 30-second confirmation deadline does not limit execution time. An unmodified `RpcClient.promptAndWait()` can return early.

An automatic handoff emits `pi-tachikoma:lonewolf-deferred` before the intermediate settlement. Keep the prompt open for the next run. The ACP ID is stable, but `/lonewolf next` replaces the Pi session. Verify a changed Pi session ID with `get_state` on the same RPC process before accepting continuation checkpoints.

Use ACP cancellation when possible. A raw `abort` alone can miss the idle gap. ACP also sends the internal RPC command `/lonewolf cancel-submission <chainId> <chainIndex> <u1>` to revoke the matching pending delivery. A command acknowledgement alone is not proof of cancellation; check the terminal checkpoint or run outcome.

## Verification

```sh
npm run typecheck
npm run test:acp
npm run build:acp-assets
```

The real-Pi loopback integration is opt-in:

```sh
PI_ACP_TEST_REAL_PI=1 node --experimental-strip-types --test tests/acp/loopback-session.test.mts
```

It uses a local loopback model and isolated home directory; no external provider call is required.
