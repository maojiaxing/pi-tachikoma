# pi-tachikoma

Track context, dispatch agents, and follow jobs to the finish line—all from your [Pi](https://pi.dev) terminal.

**Upgrading:** Before updating, finish running jobs and exit managed worktrees. Rename the plugin block in `settings.json` to `tachikoma` and change the plugin environment variable prefix to `PI_TACHIKOMA_`. Replace any old package entry with `pi-tachikoma` and restart Pi. Old settings, event names and custom session identifiers are not migrated automatically.

- the current context usage floats on the right end of the input box's top border, embedded in the rule itself
- the footer normally shows a single line: directory left, model + thinking level right (no token statistics); Herdr Core terminals hide it automatically unless explicitly overridden
- one shared Agent Suite runs independent in-process Pi sessions on all platforms, with optional Herdr integration; no external delegation package is required
- `/clear` and `/exit` are included; no separate aliases extension is needed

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
| `/clear` | Start with empty context, keeping the model, thinking level and active Lonewolf settings. Cancelling leaves the current session unchanged. |
| `/exit` | Gracefully shut down Pi, like `/quit`; the session is persisted normally |

Both commands are implemented in `src/commands/aliases.ts`, registered by the `extensions/command-aliases.ts` entry, and are loaded through the package manifest. If an older standalone `~/.pi/agent/extensions/command-aliases.ts` is installed, remove it or move it outside the extensions directory to avoid duplicate commands. Run `/reload` to load the integrated aliases.

### Unified agents

pi-tachikoma runs agents as independent Pi SDK sessions in the parent process. The terminal UI shows an agent list and transcript viewer. In Herdr terminals the [Herdr bridge](docs/agent-backends.md) also shares agent state with the desktop plugin. No separate agent package or backend setting is needed.

| Tool | Behavior |
| --- | --- |
| Agent | Delegate a task to Generalist, Explorer, Planner, or a custom agent type |
| SendMessage | Steer a running agent or resume a completed conversation by ID/name |
| TaskStop | Stop an agent and report whether termination was confirmed |
| ListAgents | Inspect the agents of this conversation |

Results arrive automatically. Set run_in_background to false to wait for one. Without a UI, calls wait by default. Agent definitions support model, effort, tools, disallowedTools, maxTurns, background, color and mcpServers. They are read from ~/.pi/agent/agents/ and, when Pi trusts the project, .pi/agents/ and .agents/bots/ (the latter wins when both define the same name). Agents inherit Pi's tool, model and project-trust rules; there is no separate approval flow.

`mcpServers` may reference configured servers by name or define private servers inline. Configured references require an already-registered namespace and an active direct tool or active codemode/tool_search reach; they stay within the caller’s permissions. Missing, connecting, failed, resources-only, or otherwise unprovable references fail with “currently unavailable,” including during `--agent` startup. Only a new inline namespace may add authorization; collisions with registered servers or user/trusted-project `mcp.json` namespaces are refused. MCP names are case-sensitive (`Docs` and `docs` stay separate), while ordinary `Read`/`Bash` entries remain case-insensitive. Inline servers are available only to the session running that definition (including `--agent`), not its parent or forks. Pi supports stdio and streamable HTTP, not legacy SSE. `tools` / `disallowedTools` patterns apply to MCP calls, including calls through codemode or tool_search; resource calls must name an allowed server exactly. Trusted project definitions cannot supply `auth`. Child MCP connections close when the agent ends without broadcasting a synthetic quit to shared parent extensions.

Use /agents to list agent types, /tasks to open the task list, and /list-agents or /peers to inspect agents. In the interactive prompt, `@` completes agent types alongside Pi's file suggestions, and `@Name` (or Claude Code's `@agent-Name`) asks the model to invoke that agent type through the `Agent` tool; `@path` remains a file mention and hidden types are ignored. You can also launch a fork directly with `/subtask`. Command wording and intentional differences from Claude Code 2.1.302 are recorded in [the command reference](docs/command-reference.md). In-process agents appear below the editor: Down from an empty prompt selects the list, Enter opens a transcript, and x stops or dismisses the selected row. RPC hosts receive text notifications. In print mode Pi makes UI notifications a no-op; these listing commands do not write to stdout.

In the transcript, agents and workflows are drawn the way Claude Code draws them: the call on one line, what became of it on a branch line, and the full text only when the row is expanded.

```text
Explorer(Inspect notes)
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

Set `tachikoma.agents.maxDepth` (default 3) and `tachikoma.agents.maxConcurrentAgents` (default 20) in Pi's `settings.json`. `PI_TACHIKOMA_MAX_SUBAGENT_DEPTH` and `PI_TACHIKOMA_MAX_CONCURRENT_SUBAGENTS` override these limits. Use `tachikoma.agents.modelAliases` to map short names to `provider/model-id` values.

To use a different model for new subagents without changing the main conversation, set `tachikoma.agents.defaultModel` in `settings.json` and run `/reload`. For example, replace the model ID below with one available in your session:

```json
{
  "tachikoma": {
    "agents": { "defaultModel": "provider/model-id" }
  }
}
```

The first model specified wins: the call's `model`, the agent definition's `model`, `PI_TACHIKOMA_SUBAGENT_MODEL`, then `defaultModel`. Omit all four to inherit the caller's model. At any level, `"inherit"` explicitly selects the caller's model. Aliases work too. An unavailable or out-of-scope model fails the launch instead of silently switching models. This default also applies to teammates and workflow agents, not `/subtask` forks or resumed agents.

The former `core_subagent*` tools and the `compat/herdr` entry have been removed. If your settings list `.../compat/herdr` under `extensions`, remove that entry before removing the old agent packages:

```bash
pi remove npm:@tintinweb/pi-subagents
pi remove npm:pi-herdr-agents
```

Both removals have been performed on this machine, each with a settings and npm-manifest backup. Existing loaded sessions require /reload or a new session. Where one of the packages is still installed, pi-tachikoma withdraws its delegation tools by package provenance. See [migration and verification details](docs/agent-backends.md).

Enable Teams with `PI_TACHIKOMA_AGENT_TEAMS=1` or `tachikoma.agents.teams: true`. Named teammates appear in `/tasks`; their appearance in the Herdr desktop is controlled by its plugin.

### Workflows

`Workflow` runs deterministic JavaScript orchestration in a worker and executes its agents in process, including under Herdr. Use `script`, a saved `name`, or `scriptPath` (requires the active `read` tool). The first statement is literal `export const meta = { name, description, phases? }`; runtime globals are `agent`, `parallel`, `pipeline`, `phase`, `log`, and JSON `args`. Imports, filesystem/shell/network access and nondeterministic time/randomness are unavailable. The worker/VM is not a security sandbox; Pi tools, model scope and project trust remain the permission boundary.

- `/workflows`: inspect a run’s progress, logs, phases and agents. Enter opens the selected agent; `c` opens its conversation when available. `f` cycles filters and `p` pauses or resumes the run. `x` stops the **workflow**; in agent details, `s` skips the selected agent and `r` retries it when available. Use uppercase `S` to save the script. Closing the inspector does not stop the workflow.
- `/workflow-authoring`: load the bundled script reference. Saved scripts live in trusted `.pi/workflows/` or `~/.pi/agent/workflows/` and become `/<name>` commands.
- `ultracode` outside backticks opts a typed user prompt into orchestration; `/effort ultracode on|off` sets the session preference. `/effort <level>` delegates to Pi thinking.
- Structured results use validated `StructuredOutput`; invalid or stalled attempts restart at most five times.
- `resumeFromRunId` reuses only the unchanged successful call prefix in this session; stop waits for live agents before resume.
- Defaults: up to 16 concurrent agents (CPU-aware), 4096 items per fan-out, 1000 calls per run. `tachikoma.workflows.concurrency` / `PI_TACHIKOMA_WORKFLOW_CONCURRENCY` accept 1–256. `PI_TACHIKOMA_DISABLE_WORKFLOWS=1` disables new runs; existing runs continue.

For development from a checkout, install dependencies with `npm ci` (the test suite also uses the Pi peers). `acorn` and `ajv` are loaded only when script parsing/schema validation is needed.

### Lonewolf mode (single-session automated handoff)

`extensions/lonewolf.ts` keeps long-running, high-complexity tasks inside a single main session—blocking multi-agent delegation (`Agent`, `Workflow`, `SendMessage`, task-board tools, and nested `pi -p`/`--print`/`--headless`/`run` commands) while monitoring context and turn thresholds to trigger structured handoffs into fresh sessions.

| Command | Behavior |
| --- | --- |
| `/lonewolf on [name] [--max-tokens N] [--max-turns N] [--min-handoff-turns N] [--min-handoff-tokens N] [--auto-switch on\|off]` | Enable lonewolf mode with an isolated per-chain ID (or update thresholds in place while `running`) |
| `/lonewolf off` | Disable lonewolf mode, mark the chain `stopped` (distinct from verified `completed`), release its lock, and restore only lonewolf-withdrawn tools |
| `/lonewolf status` | Show current phase, chain ID/index, turn count, context usage, and last handoff path (default when no subcommand is given) |
| `/lonewolf handoff [focus]` | Prompt the model to call `write_handoff`. If a handoff is already ready, use `/lonewolf next` instead |
| `/lonewolf next` | Wait for idle if needed, start a linked replacement session, and kick off from the latest handoff |
| `/lonewolf resume [chainId]` | Claim and resume an unlocked `pending` handoff chain for this repository (interactive selector in TUI when multiple exist) |
| `/lonewolf clean [--all]` | Clean archived handoffs of non-pending unlocked chains; `--all` removes all unlocked chain directories while preserving live locked chains |

- **Prompt enhancement & continuation planning (experimental, on by default)**: To disable it, set `tachikoma.lonewolf.promptEnhancement` to `false` in `settings.json` before starting a new chain. When enabled and within context budget, the first ordinary task in segment `#1` runs a restricted planning pass with the `enhance_prompt` tool (optionally creating a compact Chain Goal), and handed-off continuation segments (`#2+`, while the goal is active) run a restricted planning pass with the `plan_continuation` tool over the handoff document before Lonewolf submits the resulting message as a second native user message. The original request remains authoritative; only it carries attachments. This adds latency, cost and context usage, but not an execution turn. In-segment follow-ups (and paused/blocked/corrupt goals) skip planning.
- **If delivery is uncertain**: Check `/lonewolf status` and the conversation before resending. A cancelled or unconfirmed submission is not automatically replayed. Raw RPC clients must [track both phases](docs/acp.md#lonewolf-prompt-enhancement) rather than stop at the first settlement.
- **Fresh sessions**: If Lonewolf is active, `/clear` starts an independent chain at segment `#1` with zero turns. It carries over the current settings, not the task or handoff. Use Pi’s `/resume` to return to the original saved conversation. Plain `/new` starts with Lonewolf off.
- **Session recovery**: `/reload` and Pi’s `/resume` restore the current branch’s Lonewolf phase and completed model turns, including tool-use turns. Chat during a lock conflict does not count toward the turn limit. Retry `/reload` once the other process releases the lock. `/lonewolf next` and `/lonewolf resume` start a new segment at zero turns. Completed, superseded or cleaned-up segments do not reactivate. If the kickoff message is blocked, the handoff stays pending for `/lonewolf resume`.
- **Handoff thresholds**: Handoffs are blocked until at least 15 completed execution turns (`minHandoffTurns`, highest priority over all handoff triggers). Once `minHandoffTurns` is reached, hand off after 70 execution turns (`maxTurns`) once context reaches 140,000 tokens (`minHandoffTokens`), or independently at 170,000 tokens (`maxTokens`) or **85 completed execution turns**. The 85-turn cap applies per segment even when token usage is unknown. There is no limit on the number of segments. With `autoSwitch` on, each unfinished handoff starts another session. A verified completion marks the chain `completed` and keeps lonewolf active on a fresh chain for the next task.
- **HUD integration**: Active lonewolf chains appear on the input box's top border alongside the context meter with the full `LONEWOLF` label, segmented colors, and narrow-terminal fallback (`setStatus("lonewolf", ...)` remains populated for Pi's native footer if `context-meter` is excluded).
- **Isolated temporary storage & locks**: Handoffs are written atomically under `$TMPDIR/pi-lonewolf/<repoHash>/chains/<chainId>/` with `O_EXCL` PID locks, secret redaction, Write-Before-Archive rotation, and emergency fallback handoffs on context overflow—keeping the repository working tree clean.

Configure defaults in `settings.json` under `tachikoma.lonewolf` (all 15 fields: `promptEnhancement`, `maxTokens`, `softWarnRatio`, `maxTurns`, `minHandoffTurns`, `minHandoffTokens`, `maxHandoffRetries`, `autoSwitch`, `keepLast`, `retentionDays`, `disallowSubagents`, `blockedSubagentTools`, `redactToolResults`, `blockSensitiveFiles`, `allowedSensitivePaths`, where `blockedSubagentTools` appends to built-in blocks) or override via environment variables (`PI_TACHIKOMA_LONEWOLF_MAX_TOKENS`, `PI_TACHIKOMA_LONEWOLF_MAX_TURNS`, `PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TURNS`, `PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TOKENS`, `PI_TACHIKOMA_LONEWOLF_AUTO_SWITCH`, `PI_TACHIKOMA_LONEWOLF_DISALLOW_SUBAGENTS`, `PI_TACHIKOMA_LONEWOLF_REDACT_TOOL_RESULTS`, `PI_TACHIKOMA_LONEWOLF_BLOCK_SENSITIVE_FILES`). Priority: CLI arguments > environment variables > `tachikoma.lonewolf` > defaults.

## ACP server

Use Pi 1.8.0 or newer. With the package installed, configure your ACP client to launch `pi --mode rpc --acp`. See the [ACP guide](docs/acp.md). It negotiates ACP v1 or experimental v2, including client-provided MCP servers over ACP; the [migration design](docs/acp-server-design.md) records protocol coverage and remaining platform checks.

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

Agent support is included. Do not install tintinweb or pi-herdr-agents for agent support. The old `compat/herdr` entry has been retired; remove that entry from existing configurations.

## Uninstall

```bash
pi remove /path/to/pi-tachikoma
```

## Credits

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for upstream credits and license texts.
