# pi-cockpit

A compact HUD and agent control extension for [pi](https://pi.dev). Formerly `pi-context-meter`.

The package and local extension directory are now named `pi-cockpit`. Existing session entry types, environment markers, Core ownership labels and reload-state keys retain their original names for compatibility. Existing backups and validation evidence keep their original paths.

- the current context usage floats on the right end of the input box's top border, embedded in the rule itself
- the footer normally shows a single line: directory left, model + thinking level right (no token statistics); Herdr Core terminals hide it automatically unless explicitly overridden
- one shared Agent Suite runs separate Pi child processes on Windows Herdr Core and independent in-process Pi sessions elsewhere; no external delegation package is required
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

### Unified agents

pi-cockpit includes both execution and presentation backends. No separate agent package is needed.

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

Results arrive automatically. Set run_in_background to false to wait for one. Without a UI, calls wait by default. Agent definitions support model, effort, tools, disallowedTools, maxTurns, background and color. They are read from ~/.pi/agent/agents/ and, when Pi trusts the project, .pi/agents/. Agents inherit Pi's tool, model and project-trust rules; there is no separate approval flow.

Use /agents to list agent types, /tasks to open the task list, /list-agents or /peers to inspect agents, and /agent-backend to see the selected backend. In-process agents appear below the editor: Down from an empty prompt selects the list, Enter opens a transcript, and x stops or dismisses the selected row. RPC and print modes use text output.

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

An agent the model waits for shows its current activity and counts while it runs. Agent, SendMessage, TaskStop and Workflow are `model-only` tools: the model calls them itself, and a codemode script cannot, so every launch has its own row. States are shown by their own names (`running`, `completed`, `failed`, ...).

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

Herdr agents retain their real Core parent and do not automatically create panes or tabs. The optional [panel integration](docs/herdr-panel-navigation.md) uses the existing or focused terminal panel; returning to the parent does not stop the child. Install it on a running Herdr App with:

```bash
node --experimental-strip-types scripts/install-herdr-panel.mts --run
```

A Herdr result requires a matching artifact and confirmed owned-process exit; successful completion requires exit code zero. Startup version 2 adds agent kind/depth, mailbox and turn-limit metadata while accepting old version 1 records. Existing ownership labels and reload keys remain compatible. Node children retain the Windows shutdown workaround described in [backend contracts](docs/agent-backends.md).

The former core_subagent* parent tools and the temporary PI_COCKPIT_AGENT_SUITE switch have been removed. Remove the old agent package before reloading:

```bash
pi remove npm:@tintinweb/pi-subagents
```

That removal has already been performed on this machine, with a settings and npm-manifest backup. Existing loaded sessions require /reload or a new session. If pi-herdr-agents 3.12.1 is still installed, retain its extensions: [] configuration and the optional compat/herdr entry to avoid its Windows Core factory error; its skills remain available. See [migration and verification details](docs/agent-backends.md).

在 Herdr 交互会话中，`PI_COCKPIT_AGENT_TEAMS=1` 或 `cockpit.agents.teams: true` 启用 Teams。通过 `Agent` 的 `name` 创建的 teammate 在主会话右侧等高排列，新增或退出成员后自动均分右列。进程内会话通过 `/tasks` 查看成员。

### Workflows

`Workflow` runs deterministic JavaScript orchestration in a worker and executes its agents in process, including under Herdr. Use `script`, a saved `name`, or `scriptPath` (requires the active `read` tool). The first statement is literal `export const meta = { name, description, phases? }`; runtime globals are `agent`, `parallel`, `pipeline`, `phase`, `log`, and JSON `args`. Imports, filesystem/shell/network access and nondeterministic time/randomness are unavailable. The worker/VM is not a security sandbox; Pi tools, model scope and project trust remain the permission boundary.

- `/workflows`: the run with its progress line, latest `log()` lines and a phase table (done, running, failed); Enter opens a phase's agents, then one agent's prompt, tool calls and result. `f` cycles the filter, `p` pauses or continues, `x` stops the selected agent or the run, `r` restarts a running agent, `s` saves the script as a command. With a single run the list of runs is skipped.
- `/workflow-authoring`: load the bundled script reference. Saved scripts live in trusted `.pi/workflows/` or `~/.pi/agent/workflows/` and become `/<name>` commands.
- `/deep-research <question>`: bundled multi-angle research; requires an active web-search/fetch tool.
- `ultracode` outside backticks opts a typed user prompt into orchestration; `/effort ultracode on|off` sets the session preference. `/effort <level>` delegates to Pi thinking.
- Structured results use validated `StructuredOutput`; invalid or stalled attempts restart at most five times.
- `resumeFromRunId` reuses only the unchanged successful call prefix in this session; stop waits for live agents before resume.
- Defaults: up to 16 concurrent agents (CPU-aware), 4096 items per fan-out, 1000 calls per run. `cockpit.workflows.concurrency` / `PI_COCKPIT_WORKFLOW_CONCURRENCY` accept 1–256. `PI_COCKPIT_DISABLE_WORKFLOWS=1` disables new runs; existing runs continue.

For development from a checkout, install runtime dependencies with `npm ci --omit=peer --ignore-scripts`. `acorn` and `ajv` are loaded only when script parsing/schema validation is needed.

## Tests

Validation includes the Node test suite, two standalone HUD scripts, strict TypeScript checking, package-content inspection and opt-in real Pi/Core checks. Current results are recorded in the [implementation plan](docs/agent-suite-implementation-plan.md).

Run `npm test` with Node.js supporting `--experimental-strip-types`, and `npm run typecheck` for the strict TypeScript check (TypeScript comes from `npx`; `acorn`/`ajv` are runtime dependencies). Tests live in `tests/`, grouped like `src/`; `tests/architecture.test.mts` enforces file naming and the dependency direction between layers. `scripts/` holds only the manually run checks below. Managed Pi installations are detected automatically; for other layouts, set `PI_PKG_ROOT` to your installed `@earendil-works/pi-coding-agent` directory. Both flat and nested peer dependencies are supported.

The tests use the real installed Editor/CustomEditor with deterministic timers and temporary imports. They cover stale-session cleanup, transient read/repaint recovery, 25 consecutive turns, percentages above 100, ANSI/Chinese/emoji working labels, widths 1–160, scrolling, unknown/zero usage, diagnostics redaction, RPC mode, hot reload and shutdown. Footer tests cover explicit `HERDR_ENV` priority, automatic Herdr Core detection, missing/empty markers, empty rendering at widths 1–160, and cleanup when the footer is recreated.

Agent tests use the real Pi SDK for provenance routing, policy gates, authenticated model selection, ownership, bounded admission, reload, cancellation and exclusive resume. Host tests replace only the external Core CLI boundary. Child tests start real Node processes; one runs the installed Pi CLI against a deterministic local HTTP provider to verify temporary credentials override stored auth. The default suite makes no paid/account-backed calls and starts no Core service.

Opt-in system checks require Windows and an already installed Core CLI:

```bash
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
node --experimental-strip-types scripts/check-core-coexistence.mts --run
node --experimental-strip-types scripts/check-core-gui.mts --run
```

`scripts/check-agent-display.mts --run` draws all of the above in the real terminal UI (a pseudo-terminal of a disposable Core, Windows with `hc`) and checks the screens: the cards for a waited-for and a background agent, the result notices, a refused `tools.Agent()` call from a codemode script, and the three levels of `/workflows`. `--screens` prints them.

`scripts/check-agent-panel.mts --run` presses real keys on the in-process agent list in the same kind of pseudo-terminal: Down selects a row, Enter opens the transcript and a typed line steers the running agent, ctrl+c interrupts its turn, `x` stops it and `x` again removes the row.

`scripts/check-session-agent.mts --run` checks `--agents`, `--agent`, `initialPrompt` and `/batch` with the real Pi CLI against a loopback model, in print and RPC mode on any platform. On Windows with `hc` it also starts a disposable Core for a pseudo-terminal and checks the terminal UI: the automatically submitted initial prompt, a command-line prompt, and a refused `--agent`. `--screens` prints the terminal screens.

The lifecycle check starts a disposable Core with private session/socket/state paths, real Pi CLI children and a local deterministic provider. The GUI check uses the caller's existing Core/Herdr App with isolated Pi resources and a local provider: it verifies background children in the Agents tree, sidebar selection into the existing fullscreen parent panel, no new tabs, non-destructive return, reload, resume, completion and cancellation. It temporarily switches the visible panel, captures a screenshot and cleans up only its owned test children.

The lifecycle check uses the unified Agent, SendMessage and TaskStop tools with isolated Pi resources. It covers parallel execution, result delivery, messages, interrupt/stop/resume, reload, provider errors, explicit completion, runtime authentication and Chinese paths. It verifies owned exit evidence and the original Core PID before and after cleanup. Evidence is retained in the printed temporary directory. The coexistence check verifies clean CLI startup without tintinweb and preservation of unrelated resources.

## Install

Install this package:

```bash
pi install /path/to/pi-cockpit
```

Windows native Core also requires an installed `hc.exe` or `herdr-core.exe` reachable by the caller. Verified runtime: Pi 1.6.0, Node 24.16.0 and Core 0.1.22. The backend uses Pi's installed CLI and host-provided dependencies; it does not install another Pi version.

Both agent backends are included. Do not install tintinweb for agent support. If the older Herdr package is present, configure its optional compatibility entry as described above before launching in Windows Core.

## Uninstall

```bash
pi remove /path/to/pi-cockpit
```
