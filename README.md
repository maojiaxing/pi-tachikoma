# pi-tachikoma

Track context, dispatch agents, and follow jobs to the finish line—all from your [Pi](https://pi.dev) terminal.

`pi-tachikoma` was previously named `pi-cockpit` and, before that, `pi-context-meter`. Existing `cockpit.*` settings, `PI_COCKPIT_*` environment variables, session records and Core ownership labels keep their original names. When upgrading, replace the old package entry rather than loading both.

- the current context usage floats on the right end of the input box's top border, embedded in the rule itself
- the footer normally shows a single line: directory left, model + thinking level right (no token statistics); Herdr Core terminals hide it automatically unless explicitly overridden
- one shared Agent Suite runs separate Pi child processes on Windows Herdr Core and independent in-process Pi sessions elsewhere; no external delegation package is required
- command aliases `/clear` → `/new` and `/exit` → `/quit` are included; no separate aliases extension is needed

```
───────────────────────────────── 296k (59%) ──
> your prompt _
```

## Features

### Conversation and activity display

`extensions/transcript.ts` adds compact tool rows, grouped calls, file diffs, and a `❯` prompt marker to the root TUI. Use Pi’s normal tool expansion shortcut (`Ctrl+O` by default); `Ctrl+Shift+O` toggles the extra output limit for expanded tools. Open a `read` image to see it at the current display width. The separate `extensions/spinner.ts` entry shows working and completion status on a separate line directly above the prompt input, while the HUD keeps the context meter on the right side of the input border.

**Upgrading from `extensions/terminal-ui.ts`?** The old entry has been removed. If you load the full package without path filters, no change is needed. In explicit extension paths, CLI arguments, and package include or exclude rules, replace `extensions/terminal-ui.ts` with `extensions/transcript.ts`. In particular, update an exclusion if you want the extension to stay disabled.

Configure the display in `settings.json`. Live tool previews and Bash command preview lines are off by default. `bashIntent` defaults to `"model"`, which adds an optional `displaySummary` to the Bash tool; use `"off"` to keep the plain Bash schema. Reload Pi after changing this setting. RPC and print sessions keep the tool contract without installing terminal presentation. See the [terminal verification record](docs/ui-migration-terminal-verification.md) for tested versions and remaining platform checks. If you already load `pi-claude-code-ui`, review the [cutover and rollback checklist](docs/ui-migration-cutover.md) before switching; don't load both UI packages together.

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

### Unified agents

pi-tachikoma includes both execution and presentation backends. No separate agent package is needed.

| Environment | Execution | Presentation |
| --- | --- | --- |
| Windows with a complete native Core binding | Separate Pi processes launched through hc | Herdr Agents tree and existing terminal panels |
| Other environments | Independent Pi SDK sessions inside the parent process | Agent list below the editor and transcript viewer |

Both backends use the same tools:

| Tool | Behavior |
| --- | --- |
| Agent | Delegate a task to general-purpose, Explore, Plan, or a custom agent type |
| SendMessage | Steer a running agent or resume a completed conversation by ID/name |
| TaskStop | Stop an agent and report whether termination was confirmed |
| ListAgents | Inspect the agents of this conversation |

Results arrive automatically. Set run_in_background to false to wait for one. Without a UI, calls wait by default. Agent definitions support model, effort, tools, disallowedTools, maxTurns, background, color and mcpServers. They are read from ~/.pi/agent/agents/ and, when Pi trusts the project, .pi/agents/. Agents inherit Pi's tool, model and project-trust rules; there is no separate approval flow.

`mcpServers` may reference configured servers by name or define private servers inline. Configured references require an already-registered namespace and an active direct tool or active codemode/tool_search reach; they stay within the caller’s permissions. Missing, connecting, failed, resources-only, or otherwise unprovable references fail with “currently unavailable,” including during `--agent` startup. Only a new inline namespace may add authorization; collisions with registered servers or user/trusted-project `mcp.json` namespaces are refused. MCP names are case-sensitive (`Docs` and `docs` stay separate), while ordinary `Read`/`Bash` entries remain case-insensitive. Inline servers are available only to the session running that definition (including `--agent`), not its parent or forks. Pi 1.6 supports stdio and streamable HTTP, not legacy SSE. `tools` / `disallowedTools` patterns apply to MCP calls, including calls through codemode or tool_search; resource calls must name an allowed server exactly. Trusted project definitions cannot supply `auth`. Child MCP connections close when the agent ends without broadcasting a synthetic quit to shared parent extensions.

Use /agents to list agent types, /tasks to open the task list, /list-agents or /peers to inspect agents, and /agent-backend to see the selected backend. Command wording and intentional differences from Claude Code 2.1.302 are recorded in [the command reference](docs/command-reference.md). In-process agents appear below the editor: Down from an empty prompt selects the list, Enter opens a transcript, and x stops or dismisses the selected row. RPC hosts receive text notifications. In print mode Pi makes UI notifications a no-op; these listing commands do not write to stdout.

In the transcript, agents and workflows are drawn the way Claude Code draws them: the call on one line, what became of it on a branch line, and the full text only when the row is expanded.

```text
Explore(Inspect notes)
  ⎿  Done (1 tool use · 3.0k tokens · 4s) · ctrl+o to expand
Agent(Survey code) @surveyor
  ⎿  Running in the background (↓ to manage)
✔ Agent "surveyor" completed (12 tool uses · 18.4k tokens · 42s) · ctrl+o to expand
Workflow(audit)
  ⎿  Running in the background (/workflows to view)
     Discover → Audit → Verify
```

An agent the model waits for shows its current activity and counts while it runs. With `pi-claude-code-ui`, that package draws Agent rows from the compatible result fields; pi-tachikoma continues to draw Workflow rows. Agent, SendMessage, TaskStop and Workflow are `model-only` tools: the model calls them itself, and a codemode script cannot, so every launch has its own row. States are shown by their own names (`running`, `completed`, `failed`, ...).

Two command-line flags work with agent definitions:

- `--agents '<json>'` adds agent types for this session only. The JSON is an object keyed by agent name; each entry takes the frontmatter fields of a definition file, with the body as `prompt`. A session definition replaces a file definition or built-in type of the same name.
- `--agent <name>` runs the main conversation as that agent type. Its `tools` and `disallowedTools` narrow the session's active tools, its `model` and `effort` are applied at startup (over `--model`), and a non-empty body replaces Pi's own system prompt preamble as `--system-prompt` does. Context files and skills still load.

A definition's `initialPrompt` is used only with `--agent`. In the terminal UI it is submitted as the first turn of a new conversation when no prompt was given on the command line; otherwise it is placed before the first prompt. It is not repeated after /reload or in a continued conversation.

```bash
pi --agents '{"reviewer":{"description":"Reviews a change","prompt":"You review code.","tools":"read, bash"}}' --agent reviewer
```

If either flag cannot be honoured (malformed JSON, an unknown name, a `tools` list that matches no active tool, a model the session may not use), the session reports why, drops its tools and runs no prompt; print mode exits with code 1. It never falls back to the default agent with every tool.

`/batch <instruction>` loads the bundled batch skill: research the change, split it into 5 to 30 independent units, present the plan, and after your approval launch one agent per unit with `isolation: "worktree"`. It needs the Agent tool and a Git repository. Worktrees start from the default branch, so uncommitted work is not part of a unit.

PI_COCKPIT_AGENT_BACKEND accepts auto (default), in-process or herdr. The same setting is available as cockpit.agents.backend in Pi settings. An explicitly selected unavailable backend reports an error. There is no automatic retry of uncertain launches or model fallback.

Herdr agents retain their real Core parent and do not automatically create panes or tabs. The Herdr desktop plugin owns the sidebar, panel navigation and teammate layout. `pi-tachikoma` runs agents through Core without that plugin; it neither installs desktop mods nor changes pane sizes.

A Herdr result requires a matching artifact and confirmed owned-process exit; successful completion requires exit code zero. Startup version 2 adds agent kind/depth, mailbox and turn-limit metadata while accepting old version 1 records. Existing ownership labels and reload keys remain compatible. Node children retain the Windows shutdown workaround described in [backend contracts](docs/agent-backends.md).

The former core_subagent* parent tools and the temporary PI_COCKPIT_AGENT_SUITE switch have been removed, and so has the `compat/herdr` entry that loaded pi-herdr-agents outside Windows Core. Remove the old agent packages before reloading; if your settings list `.../pi-cockpit/compat/herdr` under `extensions`, remove that entry first:

```bash
pi remove npm:@tintinweb/pi-subagents
pi remove npm:pi-herdr-agents
```

Both removals have been performed on this machine, each with a settings and npm-manifest backup. Existing loaded sessions require /reload or a new session. Where one of the packages is still installed, pi-tachikoma withdraws its delegation tools by package provenance. See [migration and verification details](docs/agent-backends.md).

Enable Teams with `PI_COCKPIT_AGENT_TEAMS=1` or `cockpit.agents.teams: true`. Named teammates appear in `/tasks`; their appearance in the Herdr desktop is controlled by its plugin.

### Workflows

`Workflow` runs deterministic JavaScript orchestration in a worker and executes its agents in process, including under Herdr. Use `script`, a saved `name`, or `scriptPath` (requires the active `read` tool). The first statement is literal `export const meta = { name, description, phases? }`; runtime globals are `agent`, `parallel`, `pipeline`, `phase`, `log`, and JSON `args`. Imports, filesystem/shell/network access and nondeterministic time/randomness are unavailable. The worker/VM is not a security sandbox; Pi tools, model scope and project trust remain the permission boundary.

- `/workflows`: inspect a run’s progress, logs, phases and agents. Enter opens the selected agent; `c` opens its conversation when available. `f` cycles filters and `p` pauses or resumes the run. `x` stops the **workflow**; in agent details, `s` skips the selected agent and `r` retries it when available. Use uppercase `S` to save the script. Closing the inspector does not stop the workflow.
- `/workflow-authoring`: load the bundled script reference. Saved scripts live in trusted `.pi/workflows/` or `~/.pi/agent/workflows/` and become `/<name>` commands.
- `ultracode` outside backticks opts a typed user prompt into orchestration; `/effort ultracode on|off` sets the session preference. `/effort <level>` delegates to Pi thinking.
- Structured results use validated `StructuredOutput`; invalid or stalled attempts restart at most five times.
- `resumeFromRunId` reuses only the unchanged successful call prefix in this session; stop waits for live agents before resume.
- Defaults: up to 16 concurrent agents (CPU-aware), 4096 items per fan-out, 1000 calls per run. `cockpit.workflows.concurrency` / `PI_COCKPIT_WORKFLOW_CONCURRENCY` accept 1–256. `PI_COCKPIT_DISABLE_WORKFLOWS=1` disables new runs; existing runs continue.

For development from a checkout, install runtime dependencies with `npm ci --omit=peer --ignore-scripts`. `acorn` and `ajv` are loaded only when script parsing/schema validation is needed.

## ACP integration proposal

The [ACP server design](docs/acp-server-design.md) describes how an editor such as Zed could start a Tachikoma session, edit open buffers, and run commands in client-managed terminals. It links to the session protocol, Pi Operations bridge, and acceptance cases.

## Tests

Validation includes the Node test suite, two independent HUD checks, strict TypeScript checks, package inspection and opt-in Pi/Core runs. See the [UI regression record](docs/ui-migration-terminal-verification.md), the [CLI/PTY results and limits](docs/ui-migration-pty.md), and the [Agent Suite implementation plan](docs/agent-suite-implementation-plan.md).

Run `npm test` with Node.js supporting `--experimental-strip-types`, and `npm run typecheck` for the strict TypeScript check (TypeScript comes from `npx`; see `package.json` and its lockfile for pinned runtime dependencies). Tests live in `tests/`, grouped like `src/`; `tests/architecture.test.mts` enforces file naming and the dependency direction between layers. `scripts/` holds only the manually run checks below. Managed Pi installations are detected automatically; for other layouts, set `PI_PKG_ROOT` to your installed `@earendil-works/pi-coding-agent` directory. Both flat and nested peer dependencies are supported.

The tests use the real installed Editor/CustomEditor with deterministic timers and temporary imports. They cover stale-session cleanup, transient read/repaint recovery, 25 consecutive turns, percentages above 100, ANSI/Chinese/emoji working labels, widths 1–160, scrolling, unknown/zero usage, diagnostics redaction, RPC mode, hot reload and shutdown. Footer tests cover explicit `HERDR_ENV` priority, automatic Herdr Core detection, missing/empty markers, empty rendering at widths 1–160, and cleanup when the footer is recreated.

Agent tests use the real Pi SDK for provenance routing, policy gates, authenticated model selection, ownership, bounded admission, reload, cancellation and exclusive resume. Host tests replace only the external Core CLI boundary. Child tests start real Node processes; one runs the installed Pi CLI against a deterministic local HTTP provider to verify temporary credentials override stored auth. The default suite makes no paid/account-backed calls and starts no Core service.

Opt-in system checks require Windows and an already installed Core CLI:

```bash
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
```

`node --experimental-strip-types scripts/check-ui-migration.mts --run` checks all six package entries with a loopback model. It exercises print/RPC, the working indicator and meter on the same border, a native regular-to-fullscreen switch, grouped reads, and the Workflow inspector across a live `/reload`. Use `--screens` for visible frames or `--headless-only` for print/RPC without Core.

`scripts/check-agent-display.mts --run` focuses on the Agent extension alone: cards for foreground and background agents, result notices, refusal to start an Agent from codemode when that tool is available, and keyboard navigation of `/workflows`. `--screens` prints the terminal frames.

`scripts/check-agent-panel.mts --run` presses real keys on the in-process agent list in the same kind of pseudo-terminal: Down selects a row, Enter opens the transcript and a typed line steers the running agent, ctrl+c interrupts its turn, `x` stops it and `x` again removes the row.

`scripts/check-session-agent.mts --run` checks `--agents`, `--agent`, `initialPrompt` and `/batch` with the real Pi CLI against a loopback model, in print and RPC mode on any platform. On Windows with `hc` it also starts a disposable Core for a pseudo-terminal and checks the terminal UI: the automatically submitted initial prompt, a command-line prompt, and a refused `--agent`. `--screens` prints the terminal screens.

The lifecycle check starts a disposable Core with private session/socket/state paths, real Pi CLI children and a local deterministic provider. It does not open or modify the Herdr desktop.

`scripts/check-team-system.mts --run` exercises three teammates on each backend with local scripted models: authenticated senders, task dependencies and claims, shutdown approval, and parent cleanup.

`node --experimental-strip-types scripts/check-worktree-isolation.mts --run` uses the real SDK and a temporary Git repository, not a terminal. It checks that a resumed Agent reads its previous file in the **same** worktree, and that a Workflow can use an isolated workspace without adding display metadata to its structured result. On Windows, use Git for Windows: `git rev-parse --show-toplevel` must resolve to the same path in native Node.

`scripts/check-native-session.mts --run` sends real keys through a private Core to enter and exit a worktree and browse Workflow phases and transcripts. It also restarts the Pi parent process in the same Core terminal, verifies restored agent records and monitoring, and requires one confirmed result delivery. To check only the relative write paths across a native worktree switch, use `--only=worktree-native-switching`; for the two-column inspector, all eight filters and transcript return, use `--only=herdr-workflow-keyboard`. A different terminal or a restarted Core does not satisfy the saved binding. The fixtures use a short session directory to avoid Windows path length failures.

`scripts/check-herdr-startup-timing.mjs --run --user-core-pid <PID>` measures CLI detection, dispatch, ownership, heartbeat and active milestones with controlled Node children on a private Core. It checks the existing user's Core identity through process metadata only; it does not control that Core. These measurements do not represent full Pi/MCP/provider initialization.

The lifecycle check uses the unified Agent, SendMessage and TaskStop tools with isolated Pi resources. It covers parallel execution, result delivery, messages, interrupt/stop/resume, reload, provider errors, explicit completion, runtime authentication and Chinese paths. It verifies owned exit evidence and the original Core PID before and after cleanup. Evidence is retained in the printed temporary directory.

## Install

Install this package:

```bash
pi install /path/to/pi-tachikoma
```

Windows native Core also requires an installed `hc.exe` or `herdr-core.exe` reachable by the caller. Verified runtime: Pi 1.6.0, Node 24.16.0 and Core 0.1.22. The backend uses Pi's installed CLI and host-provided dependencies; it does not install another Pi version.

Both agent backends are included. Do not install tintinweb or pi-herdr-agents for agent support. The old `compat/herdr` entry has been retired; remove that entry from existing configurations.

## Uninstall

```bash
pi remove /path/to/pi-tachikoma
```

## Credits

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for upstream credits and license texts.
