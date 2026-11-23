# Verified agent backend contracts

The Windows branch runs inside `pi-cockpit` (formerly `pi-context-meter`). It was exercised with installed Pi **1.6.0**, Node **24.16.0** (libuv 1.52.1), and Herdr Core **0.1.22**. Other branches retain `pi-herdr-agents@3.12.1` / `@nubl/maestro@0.1.2` and `@tintinweb/pi-subagents@0.26.2`.

## Environment routing

| Environment | Backend | Launch tool |
| --- | --- | --- |
| Windows, `HC_TERMINAL_ID` plus `HC_TERMINAL_SOCKET` or fallback `HC_SOCKET` | Built-in Core | `core_subagent` |
| Native Core on another platform, or legacy `HERDR_ENV=1` | Pi Herdr Agents | `subagent` |
| Other contexts | pi-subagents | `Agent` |

`HC_TERMINAL_SOCKET` takes priority over a stale `HC_SOCKET` for CLI calls. `HERDR_ENV` also controls footer visibility, but setting it to `0` does not remove a native Core binding. Selection refreshes at session startup or `/reload`; changing the actual Core binding while children are tracked requires a Pi restart.

`src/agents/routing/legacy-routing.ts` (entry: `extensions/agents.ts`) removes unselected package tools from the declared loadout and blocks their `tool_call` events, including nested/deferred calls. Ownership comes from Pi source metadata or the nearest package manifest, not generic tool names. Hidden or deliberately inactive direct tools remain unavailable; deferred exposure remains subject to the package's own loading policy. There is no automatic backend fallback.

External manual slash commands and existing agents keep their package ownership. Tool selection does not unregister those commands or adopt their children.

The rename to `pi-cockpit` preserves the original session entry types, environment markers, Core ownership labels, editor patch symbol and in-memory reload keys. Package provenance accepts both the current and former package names, including the optional Herdr compatibility entry. Old backup and evidence directories retain their recorded paths.

## Startup compatibility

Pi 1.6.0's real CLI exits **1** if the original `pi-herdr-agents@3.12.1` factory executes inside Windows Core. An SDK session can still expose other tools after collecting this load error; that does not establish a usable CLI startup. Routing registered tools cannot suppress an error that occurs while factories load.

Pi 1.6.0 has no single-extension CLI exclusion switch. `--no-extensions` disables all automatically loaded extensions, so it does not preserve the ordinary resource set by itself. The shipped, optional `compat/herdr` entry resolves this through Pi's documented package-resource configuration:

1. Change only the existing Herdr package entry to `{ "source": "npm:pi-herdr-agents", "extensions": [] }`. Its skills and other resource settings remain intact.
2. Append `~/.pi/agent/extensions/pi-cockpit/compat/herdr` to the existing top-level `extensions` array, creating that array if absent.

The entry skips the original factory only when the platform is Windows and the native Core marker pair is present. Every other environment invokes the original factory from Pi's user-managed npm installation, using its own manifest entry and original asset/child paths. The compatibility manifest identifies its registered tools as the external Herdr backend. It neither installs a package nor changes its source. Alternate git/local package layouts are not resolved by this optional entry.

The [JSON Patch record](windows-core-activation.patch.json) describes the change already applied to this machine after user authorization. Its original input had the Herdr package at index 4 and no extensions array; both before/after hashes and the settings backup are recorded in the README. Preserve existing arrays when configuring other installations. An independent offline CLI check using the actual global resources confirmed clean startup, one load of each cockpit/compatibility entry, preserved package extensions/skills, and the unchanged default model/thinking level without sending model prompts. The active session remains unchanged; start a new Pi or run `/reload` to load the configuration. No Core service restart is required.

## Built-in Windows Core

### Process and transport

The design references the CLI transport in [`pi-herdr-subagents@0.4.0`, commit `530f3b8`](https://github.com/0xRichardH/pi-herdr-subagents/blob/530f3b8fcfe49a3d6ddce61e3a4b5fbdd213fbaf/pi-extension/subagents/herdr-core.ts). That package was inspected without installation or execution and is not a dependency. Its Bash startup and Pi 1.3.x dependencies were not adopted.

`src/agents/backends/herdr/launch.ts` resolves the running Node executable and installed Pi manifest's `bin.pi`. The launch shape is:

```text
hc run --json --bg --no-notify --parent <caller-terminal> --outlive-parent --cwd <directory>
  --name <resource> --label pi_context_meter_owner=<launch-id>
  -- <absolute-node> --single-threaded --experimental-strip-types
     <absolute-child/main.ts> <absolute-launch.json>
```

Arguments are passed as an array without a shell. Core may use a Windows named pipe. Spaces, absolute paths and Chinese characters are preserved. `backends/herdr/child/main.ts` receives caller bootstrap data, prepares Pi's in-memory CLI arguments, and imports the installed Pi CLI **inside the Core-owned Node process**. There is no separate wrapper process whose exit could conceal the actual child's exit.

### Tools and lifecycle

| Surface | Contract |
| --- | --- |
| `core_subagent` | Acquire one asynchronous owned terminal; return identity/status, not task completion |
| `core_subagent_interrupt` | Send Escape; leave the process/session open and publish no completion |
| `core_subagent_cancel` | Request termination of the matching owned terminal; report confirmed exit separately |
| `core_subagent_resume` | Open a saved child session only after confirmed exit and compatible current policy |
| `core_subagents_list` | Inspect visible named agents and locally tracked runs when requested |
| Child `core_subagent_done` | Record an explicit summary, publish after the Pi run settles, then exit |
| Child `core_caller_ping` | Return a help request and exit; the parent can resume with guidance |

Default children close after a settled final assistant response. `interactive: true` keeps an idle child open, without automatically adding a GUI panel. The Core `parent` keeps children in Herdr's native Agents tree; `herdr.space` and `herdr.tab` labels are intentionally not inherited. The optional [cloned sidebar/header integration](herdr-panel-navigation.md) switches a selected child into its existing or ancestor panel through `terminal.show`, fills the terminal workspace on every selection and restores the parent without creating tabs, splits or terminating children. Completion/help tools execute sequentially. An error or truncated response in the same run overrides a pending explicit completion. An aborted turn remains interrupted, without a task result.

The host requires a matching launch ID and terminal ownership label for inspection and control. A completed/help artifact also requires an owned terminal's **exit code 0**. A nonzero or unknown code downgrades it to failure. Native assertions are never accepted as success. Diagnostics are redacted and bounded; parent summaries are capped at 16 KB with the full result artifact path supplied on truncation.

Missing terminals are failures without invented exit confirmation. Their reservations remain, so disappearance does not permit a second writer. Dispatch/acknowledgement errors remain uncertain acquisitions; they are inspected under the original identity and never automatically retried. Cancellation requested before acquisition is sent only after that exact owned child appears.

Atomic `${sessionFile}.core.lock` reservations prevent overlapping resume writers. Sidecars bind sessions to their originating Pi parent and Core endpoint. Resume preserves the stored model/tools/trust limits, checks current parent policy, and refuses live or unconfirmed prior processes. Launch admission reserves capacity before asynchronous preparation and allows at most eight unfinished launches per parent.

Monitor state survives parent `/reload`, including cached outcomes, cleanup and delivery flags. Results automatically wake the parent and are delivered once during the retained process lifetime. Quitting stops monitoring and closes unused bootstrap channels without killing children or treating quit as proof of exit. A full parent-process restart does not automatically reconnect those monitors; in-memory delivery state is not a durable job service.

### Models, credentials and trust

Launches require an exact authenticated `provider/model-id`. Explicit model choices and named-agent defaults must belong to the parent's scoped models when a scope exists. Resume also checks the current scope. No model retry or fallback is implemented. Global named agents and trusted project `.pi/agents/*.md` are available; `disable-model-invocation: true` roles are refused.

Tools are bounded by the parent's active set after delegation-package tools are excluded. Children receive their two lifecycle controls in addition. A blanket child `tool_call` gate also blocks nested/deferred tools outside that stored set; `--tools` alone is insufficient in Pi 1.6.0. Project trust is inherited only for the same canonical working directory, and resume cannot elevate stored trust. Pi trust and tool policy are **not an operating-system sandbox**: trusted extensions and permitted shell/code tools run with normal user permissions.

`backends/herdr/credential-bootstrap.ts` provides a one-use, launch-ID-bound local channel with a 90-second lifetime and a 15-second child read timeout. Invalid nonces do not consume it; successful reads cannot be replayed. Caller environment is filtered to exclude parent/Core/Herdr ownership markers. Child startup also clears stale agent/session markers inherited from the Core service while preserving the new Core terminal binding.

Environment credentials come from the caller rather than relying on Core's startup environment. When Pi reports a runtime-only key, the host resolves it and optional HTTP headers through `ModelRegistry.getApiKeyAndHeaders`. Secrets do not enter Core's OS launch arguments, launch/task/result artifacts or persisted authentication files. The child adds `--api-key` **only to Pi's in-memory parser input after bootstrap** so Pi's native runtime override wins over existing stored credentials. The process command line created by Core remains credential-free. Leading `!` and `$` in these already-resolved keys stay literal.

Resolved HTTP headers are applied as literal request values through `before_provider_headers`; `null` removes a header. They remain bound to the delegated model and survive child `/reload` in memory. The temporary bootstrap auth environment marker is deleted after reading. Parent `before_provider_headers` mutations are not themselves resolved-auth data and are not copied automatically.

Provider/model definitions must be discoverable through the child's normal Pi resources. This implementation does not serialize arbitrary in-memory SDK provider definitions. OAuth account flows, provider-specific auth endpoint/environment overrides and every third-party provider have not received end-to-end system validation; the verified auth paths are caller environment, SDK runtime API keys and literal parent CLI `--api-key` with resolved literal/nullable headers.

### Node Windows shutdown workaround

The real workload exposed:

```text
Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c, line 94
```

The failing exit was `0xC0000409` (signed `-1073740791`). A standalone redirect-loop HTTP server, caught `fetch` rejection and `process.exit(0)` reproduced the assertion **100/100** times without Pi or Core. The same fixture with `--single-threaded` exited cleanly **100/100** times. The mechanism matches [Node #61999](https://github.com/nodejs/node/pull/61999), which guards the V8 delayed-task scheduler after shutdown starts; see also [Node #56645](https://github.com/nodejs/node/issues/56645).

Built-in children therefore receive `--single-threaded` before Node startup. It disables V8 background tasks in that child, while asynchronous I/O and separate concurrent children remain available. The parent, global `NODE_OPTIONS`, installed Node version and `process.exit` behavior are unchanged. This is a workaround, not proof that the underlying Node bug is fixed. Performance impact has not been benchmarked.

A real-child stress check completed **50/50** owned clean exits with the flag. Earlier two-process and stdin-based variants did not establish a fix and are not shipped. Exit evidence remains mandatory.

### Validation

The default suite currently passes **108/108** Node test-runner cases, plus the two standalone HUD/border regression scripts. Added coverage checks sidebar-only status, current-panel replacement, non-bubbling child selection and integrated command aliases. It uses the real Pi SDK and real Node children, with deterministic local providers and a replaced external Core CLI boundary in host tests. It exercises routing, scope/tool policy, ownership refusal, uncertain acquisition, cancellation, exclusive resume, reload, settled completion and credential precedence.

The opt-in lifecycle check runs against a disposable Core instance and the real installed Pi CLI. Each full pass checks ten unique SDK-parent outcomes plus one CLI-parent outcome, automatic wakeup, actual concurrent children, interrupt/cancel/resume, live/concurrent resume refusal, reload, truncated/error completion, explicit done/help, caller-only and runtime auth, stored-auth precedence, literal/nullable HTTP headers, credential-free artifacts and Windows space/Chinese paths. Every outcome must carry confirmed owned exit evidence; successful/help outcomes must exit 0. Cleanup rechecks the private Core PID and terminal labels, then verifies the original Core PID is unchanged. Final evidence locations are recorded in the accompanying research note.

The opt-in GUI check uses the already running Core and Herdr App with isolated Pi resources and a local deterministic provider. It verifies two background Pi children in the parent Agents tree, real Pi status, repeated sidebar selection into the fullscreen parent panel, no new tabs, non-destructive return, reload, resume, completion and cancellation. Three unique results require confirmed owned exits; successful completion requires exit 0. It captures a local screenshot and cleans up only its owned test children. The installed cloned mods also pass `herdr-app check`; original shipped mods and layout remain unchanged.

The separate coexistence check loads the installed external backends without provider calls or terminal launches. It verifies the unfiltered old entry makes the real CLI exit 1, then enables the compatibility configuration in an isolated agent directory and requires CLI exit 0, no extension-load error, retained unrelated resources and old-package skills, and built-in Core availability while pi-subagents stays loaded but gated. Default regression fixtures also verify the original factory runs outside Windows Core. The lifecycle check uses that same compatibility configuration for both parent and children. These checks do not exercise a real legacy Herdr service or another operating system.

Windows test-directory cleanup retries transient `EPERM` errors with a bounded delay; it never treats a failed test or crash as a pass.

Strict TypeScript 5.9.3 NodeNext checking covers the production modules, Core scripts and the new panel installer/GUI/regression scripts. The cloned JavaScript mods also pass real `herdr-app check`. `npm pack --dry-run` checks the distributable files. Diagnostic variants and temporary transpiled files remain outside the package.

## External backends

### Pi Herdr Agents

- `pi-herdr-agents@3.12.1` enters at `pi-extension/subagents/index.ts`, supplying Herdr bindings to the pinned Maestro engine. [Manifest](https://registry.npmjs.org/pi-herdr-agents/3.12.1), [source archive](https://registry.npmjs.org/pi-herdr-agents/-/pi-herdr-agents-3.12.1.tgz), [repository](https://github.com/giuseppecrj/pi-herdr-agents).
- Parent tools include `subagent`, its interrupt/cancel/send/stop/resume controls, `subagents_list`, worktree tools and approval-gated task-model settings. They are not the `Agent`/`SubagentWorkflow` interface. Routine tools use deferred exposure when native tool search is enabled. [README](https://github.com/giuseppecrj/pi-herdr-agents#tools-and-commands), and engine `dist/pi-extension/subagents/deferred-tools.js` in the [Maestro archive](https://registry.npmjs.org/@nubl/maestro/-/maestro-0.1.2.tgz).
- `selectHerdrBinding` explicitly refuses `win32` Core and also requires Unix-style socket paths. Removing only its Windows guard is insufficient. [Troubleshooting](https://github.com/giuseppecrj/pi-herdr-agents/blob/main/docs/troubleshooting.md#windows-refuses-worktrees-or-herdr-core), engine `dist/maestro/core/config/herdr-config.js`.
- The built-in Windows branch does not patch this package. If its original entry stays enabled, fresh Windows Core CLI startup fails. The optional compatibility entry skips that factory in Windows Core and delegates non-Windows/legacy loading to the external package.

### pi-subagents

`@tintinweb/pi-subagents@0.26.2` enters at `src/index.ts`. Its orchestration tools are `Agent`, `SubagentWorkflow`, `get_subagent_result` and `steer_subagent`, as defined by `SUBAGENT_TOOL_NAMES` in `src/agent-runner.ts`. [Manifest](https://registry.npmjs.org/@tintinweb/pi-subagents/0.26.2), [repository](https://github.com/tintinweb/pi-subagents). It remains selected outside Herdr, without parameter translation or duplicate runtime loading.
