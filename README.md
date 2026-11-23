# pi-cockpit

A compact HUD and agent control extension for [pi](https://pi.dev). Formerly `pi-context-meter`.

The package and local extension directory are now named `pi-cockpit`. Existing session entry types, environment markers, Core ownership labels and reload-state keys retain their original names for compatibility. Existing backups and validation evidence keep their original paths.

- the current context usage floats on the right end of the input box's top border, embedded in the rule itself
- the footer normally shows a single line: directory left, model + thinking level right (no token statistics); Herdr Core terminals hide it automatically unless explicitly overridden
- Windows Herdr Core terminals use built-in Pi child delegation; other Herdr sessions use Pi Herdr Agents and other environments use pi-subagents
- command aliases `/clear` → `/new` and `/exit` → `/quit` are included; no separate aliases extension is needed

```
───────────────────────────────── 296k (59%) ──
> your prompt _
```

## Features

### Context meter on the input border

```
───────────────────────────────── 296k (59%) ──
> your prompt _
```

- Shows only the used tokens and the percentage: `296k (59%)`
- Percentages are not capped: usage above the context window shows e.g. `352k (110%)`
- Color changes with used tokens: green ≤ 120k, yellow ≤ 160k, red above 160k
- Reserves the right-hand meter; long working-status labels on the left are shortened with an ellipsis (including Pi's `CustomEditor`)
- Scroll indicators are preserved; the meter stays hidden while the input is scrolled or the terminal is too narrow for both labels
- Nothing is shown while the estimate is unknown (right after compaction) or when usage is zero

### Minimal one-line footer

```
~/work/project (main)                          deepseek-v4-pro • high
```

- Left: current directory (~-shortened), git branch, session name
- Right: model name and thinking level (provider prefix when several providers exist)
- The built-in token/cost statistics line is removed entirely
- An explicitly set `HERDR_ENV` takes priority: `1` hides the footer; every other value (including an empty string or `0`) keeps it visible
- When `HERDR_ENV` is unset, non-empty `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` together hide the footer automatically; missing or empty markers keep it visible
- This detects all Herdr Core-managed terminals, including Herdr GUI terminals, not only GUI windows
- A hidden footer takes no blank row, starts no footer polling and reads no directory or model metadata; the context meter remains unchanged
- These values are checked when the footer is created at session startup or `/reload`; manual overrides belong in Pi's launch environment

Both follow the active pi theme. The meter polls once per second and also refreshes on turn completion, settling, model changes, compaction and tree navigation. It repaints on change and retries failed repaints.

Transient refresh errors keep the last known reading and retry automatically; they do not disable the meter. Only a confirmed stale session context stops polling, and fresh lifecycle contexts resume it. Session shutdown stops polling, and `/reload` reconnects the border patch to the fresh session. Terminal-only polling is disabled in RPC/print/JSON modes.

The first occurrence of a refresh error produces a warning and a `pi-context-meter:refresh-error` custom session entry (not sent to the model). Repeated identical failures are deduplicated; common credential values are redacted from diagnostic messages.

### Command aliases

| Command | Behavior |
| --- | --- |
| `/clear` | Start a fresh session, like `/new`; cancelled switches preserve the current session |
| `/exit` | Gracefully shut down Pi, like `/quit`; the session is persisted normally |

Both commands are implemented in `src/commands/aliases.ts`, registered by the `extensions/command-aliases.ts` entry, and are loaded through the package manifest. If an older standalone `~/.pi/agent/extensions/command-aliases.ts` is installed, remove it or move it outside the extensions directory to avoid duplicate commands. Run `/reload` to load the integrated aliases.

### Automatic agent backend selection

| Launch environment | Selected backend | Native launch tool |
| --- | --- | --- |
| Windows with non-empty `HC_TERMINAL_ID` plus `HC_TERMINAL_SOCKET` or `HC_SOCKET` | Built-in Windows Core | `core_subagent` |
| Other platforms with that native Core marker pair, or legacy `HERDR_ENV=1` | [Pi Herdr Agents](https://github.com/giuseppecrj/pi-herdr-agents) | `subagent` |
| Neither Herdr context above | [pi-subagents](https://github.com/tintinweb/pi-subagents) | `Agent` |

The Windows backend is part of this package. It runs the installed Node/Pi directly through `hc` or `herdr-core`, including Windows named pipes and paths containing spaces or Chinese characters. Its transport design references [0xRichardH/pi-herdr-subagents](https://github.com/0xRichardH/pi-herdr-subagents/tree/530f3b8fcfe49a3d6ddce61e3a4b5fbdd213fbaf); that package is not installed or used at runtime. Other environments retain their existing external packages and native parameter formats.

- Unselected-backend tools are removed from the active model loadout. Calls to their deferred tools are also blocked, including nested calls from codemode.
- Tool ownership uses Pi source metadata and package manifests. Unrelated tools with names such as `Agent`, `subagent`, or `core_statistics` keep their own policy.
- Deliberately inactive, hidden and denied tools stay that way. The router never activates a tool to bypass CLI or role restrictions.
- A missing or restricted launch tool produces a warning at the first prompt, once per session, without a backend fallback.
- `/agent-backend` reports the selection and launch-tool availability. Selection refreshes at session startup or `/reload`; restart Pi when moving between actual backend environments.
- `HERDR_ENV=0` changes footer visibility only. A Windows terminal with native `HC_*` markers still selects built-in Core.
- External packages keep their manual slash commands and existing child ownership. The router governs model-issued and nested tool calls.

### Windows Core children

| Tool | Behavior |
| --- | --- |
| `core_subagent` | Start an asynchronous Pi task; results arrive automatically |
| `core_subagent_interrupt` | Send Escape to stop the current turn while keeping the child open |
| `core_subagent_cancel` | Terminate an owned child; confirm completion from its Core exit record |
| `core_subagent_resume` | Reopen an owned, exited child session with its stored model and tool policy |
| `core_subagents_list` | Inspect named agents and locally tracked children on request |

Children also receive `core_subagent_done` to return a summary and `core_caller_ping` to ask the parent for guidance. Default tasks close after a settled final response. Children keep their actual Core parent so Herdr's Agents sidebar shows a tree, but they do not inherit `herdr.space`/`herdr.tab` labels and therefore do not open panes or tabs automatically. `interactive: true` keeps the session open until explicitly completed or cancelled; it does not change panel placement.

The optional [Herdr panel integration](docs/herdr-panel-navigation.md) uses cloned `cockpit-agents` and `cockpit-pane` mods. Selecting a child in the sidebar temporarily replaces the **currently focused terminal panel**, even if the child already owns a different panel. Without a focused terminal panel, it falls back to the child's existing panel or the nearest ancestor's. Top-level agents still focus their own panels. Every selection fills the terminal workspace: multi-pane tabs zoom the target panel; a lone panel is already full-size. An already zoomed panel stays zoomed. No terminal overlay, tab, split or persistent adoption is created. **返回原面板** restores the original terminal (normally the parent) without ending the child; selecting the parent row also clears its child replacement. The Core extension does not display a duplicate child list above the prompt: child status lives in the native Agents sidebar.

Enable that UI on a running Windows Herdr App with:

```bash
node --experimental-strip-types scripts/install-herdr-panel.mts --run
```

The installer checks both cloned mods, backs up the current layout and switches to a `cockpit-<layout>` clone. It preserves the shipped Herdr mods and the original layout. The current machine uses `cockpit-main`; Core launch changes require Pi `/reload` or a new session.

Launches preserve the parent's exact authenticated `provider/model-id`, scoped model list, active-tool limits and project trust. Caller-only environment credentials and temporary `--api-key` values cross a one-use local bootstrap channel. Temporary keys override stored auth without entering Core's process arguments, task artifacts or `auth.json`; resolved HTTP headers retain literal and `null` values. A child's tools cannot broaden the delegated policy, including nested/deferred calls. These restrictions govern Pi resources and tools; they are not an operating-system sandbox.

Successful or help outcomes require a matching result artifact **and** an owned terminal exit code of zero. Interrupts do not publish results. Uncertain launches retain their identity and must not be retried automatically. Resume requires confirmed exit, the originating parent/Core binding, compatible current policy, and an exclusive session reservation. At most eight unfinished launches are tracked per parent.

Parent `/reload` reattaches retained runs and delivers each result once. Quitting detaches monitors without killing children; monitoring does not survive a parent-process restart. Persistent specialists, managed worktrees, accept checks and automatic model fallback are not provided.

Node 24.16.0 on Windows exposed a native shutdown race after `fetch`. Children start with `--single-threaded` to disable V8 background tasks for that process; asynchronous I/O and parallel child processes remain available. The parent runtime is unchanged. This is a workaround linked to [Node #61999](https://github.com/nodejs/node/pull/61999), not an upgraded or patched Node runtime; its performance impact has not been benchmarked.

Pi 1.6.0 **refuses fresh CLI startup** if `pi-herdr-agents@3.12.1` loads inside Windows Core: it exits 1 with `Herdr Core is not supported on Windows`. Tool routing runs too late to prevent this factory error. Built-in Core therefore needs that original entry excluded before resource loading.

The optional `compat/herdr` entry skips the old factory only in Windows native Core and invokes the already installed npm package's original factory everywhere else. To enable it, change only the existing package entry to `{ "source": "npm:pi-herdr-agents", "extensions": [] }` and append `~/.pi/agent/extensions/pi-cockpit/compat/herdr` to the top-level `extensions` array. Preserve all other entries and settings. The old package's skills remain available, and its supported-environment commands/tools keep their Herdr ownership. This entry supports Pi's user-managed npm installation; it does not install or modify that package.

[The activation patch](docs/windows-core-activation.patch.json) records the two-field change applied to this machine's user configuration after authorization. Its original input had that package at index 4 and no top-level `extensions` array, with SHA-256 `4bfe6e70b566601c0d4ef7fdf78106ec19b0eb2ff489e6decae891ea4078ad73`. The configured file has SHA-256 `1b312b5f4b0e876bf75642496838dcd605d1521bf4fea4dd396b01bf61ec1ac6`; the original is backed up at `~/.pi/agent/backups/pi-cockpit/settings-before-core-activation.json`. This patch is a record of the migration, not an operation to reapply over the configured extensions array.

The real CLI coexistence check verifies both the original exit-1 failure and a clean exit-0 startup with this configuration in an isolated agent directory. A separate fixture verifies that the compatibility entry invokes the installed factory in legacy/non-Core environments. See [backend contracts and validation](docs/agent-backends.md).

The user configuration is now enabled and an independent, offline Pi CLI started successfully with the actual global resources, preserving the default model and thinking level without sending a model prompt. Start a new Pi session or run `/reload` in the current one to load it. No Core service restart is required. The active session has not been reloaded.

## Tests

The latest validation passed **115/115** Node test-runner cases (108 behaviour cases and 7 structure rules), the two standalone HUD/border scripts, strict TypeScript 5.9.3 NodeNext checking and `npm pack --dry-run`. Sidebar/alias regressions cover no duplicate prompt widgets, direct current-panel selection, parent return and package-level single command registration. A real Herdr GUI check with isolated local-provider children also passed and restored the original panel.

Run `npm test` with Node.js supporting `--experimental-strip-types`, and `npm run typecheck` for the strict TypeScript check (TypeScript comes from `npx`; the package keeps no `node_modules`). Tests live in `tests/`, grouped like `src/`; `tests/architecture.test.mts` enforces file naming and the dependency direction between layers. `scripts/` holds only the manually run checks below. Managed Pi installations are detected automatically; for other layouts, set `PI_PKG_ROOT` to your installed `@earendil-works/pi-coding-agent` directory. Both flat and nested peer dependencies are supported.

The tests use the real installed Editor/CustomEditor with deterministic timers and temporary imports. They cover stale-session cleanup, transient read/repaint recovery, 25 consecutive turns, percentages above 100, ANSI/Chinese/emoji working labels, widths 1–160, scrolling, unknown/zero usage, diagnostics redaction, RPC mode, hot reload and shutdown. Footer tests cover explicit `HERDR_ENV` priority, automatic Herdr Core detection, missing/empty markers, empty rendering at widths 1–160, and cleanup when the footer is recreated.

Agent tests use the real Pi SDK for provenance routing, policy gates, authenticated model selection, ownership, bounded admission, reload, cancellation and exclusive resume. Host tests replace only the external Core CLI boundary. Child tests start real Node processes; one runs the installed Pi CLI against a deterministic local HTTP provider to verify temporary credentials override stored auth. The default suite makes no paid/account-backed calls and starts no Core service.

Opt-in system checks require Windows and an already installed Core CLI:

```bash
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
node --experimental-strip-types scripts/check-core-coexistence.mts --run
node --experimental-strip-types scripts/check-core-gui.mts --run
```

The lifecycle check starts a disposable Core with private session/socket/state paths, real Pi CLI children and a local deterministic provider. The GUI check uses the caller's existing Core/Herdr App with isolated Pi resources and a local provider: it verifies background children in the Agents tree, sidebar selection into the existing fullscreen parent panel, no new tabs, non-destructive return, reload, resume, completion and cancellation. It temporarily switches the visible panel, captures a screenshot and cleans up only its owned test children.

The lifecycle check's isolated settings enable the compatibility entry, retain the installed pi-subagents package and preserve the old Herdr package's skills. It covers parallel execution, automatic parent wakeup, environment/runtime/parent-CLI auth, literal/nullable headers, interrupt/cancel/resume, concurrent resume exclusion, reload, failure/done/help outcomes, and space/Chinese paths. Each run verifies ten unique SDK-parent results plus one CLI-parent result, owned exit evidence, credential-free artifacts, and the original service PID before and after cleanup. Evidence is retained in the printed temporary directory. The coexistence check verifies the original CLI startup failure and the corrected resource configuration without launching terminals or contacting a provider.

## Install

Install this package:

```bash
pi install /path/to/pi-cockpit
```

Windows native Core also requires an installed `hc.exe` or `herdr-core.exe` reachable by the caller. Verified runtime: Pi 1.6.0, Node 24.16.0 and Core 0.1.22. The backend uses Pi's installed CLI and host-provided dependencies; it does not install another Pi version.

For the external environment branches, keep or install the corresponding package:

```bash
pi install npm:pi-herdr-agents
pi install npm:@tintinweb/pi-subagents
```

Already-installed packages do not need another installation. The router uses their registered tools without loading duplicate runtime instances. When the old Herdr package is installed, activate its optional compatibility entry as described above before launching in Windows Core.

## Uninstall

```bash
pi remove /path/to/pi-cockpit
```
