# Third-party notices

`pi-tachikoma` includes terminal and agent UI code adapted from the following projects. These notices accompany the distributed package.

## pi-acp (bundled ACP service)

`src/acp` adapts [pi-acp](https://github.com/razorbackdb/pi-acp) 0.0.37 (`5d8c4b8`), MIT, copyright (c) 2025 Sergii Kozak. The full notice and bundled dependency licenses ship with the bundled server in `dist/acp/THIRD-PARTY-NOTICES.md`.

## pi-claude-code-ui

- **Package**: `pi-claude-code-ui@1.0.114`
- **Repository**: `https://github.com/FammasMaz/pi-cc-tools.git`
- **Author**: FammasMaz
- **Pinned Commit**: `c3062946d10a36a090be4c9afbd574dd8090a285`
- **Declared License (`package.json`)**: `MIT`
- **License File Audit**: The pinned upstream checkout (`c3062946d10a36a090be4c9afbd574dd8090a285`) declares `"license": "MIT"` in `package.json` and links to the npm license badge in `README.md`, but does not include a standalone `LICENSE` file in its repository tree or published npm tarball. No copyright notice or license text was fabricated; verify standalone license text with upstream prior to public redistribution if required.

### Upstream Credits (preserved from upstream README)

`pi-claude-code-ui` builds on the work of:

- `@heyhuynhgiabuu/pi-pretty` by `huynhgiabuu`: syntax-highlighted file reads, colored bash output, and tree-view directory listings.
- `@heyhuynhgiabuu/pi-diff` by `huynhgiabuu`: Shiki diff renderer with word-level changes in split and unified views.
- `pi-tool-display` by `MasuRii`: compact tool rows, diff display, and output truncation.
- `pi-polish` by Thomas van Dongen (`Pringled`): one-sentence tool groups, activity spinner, and `❯` prompt markers.

### Extraction Mapping

| Upstream source file | Target module(s) in `pi-tachikoma` | Notes |
| --- | --- | --- |
| `extensions/settings-path.ts` | `src/transcript/preferences.ts`, `src/activity/settings.ts` | Preserves `getAgentDir()` resolution and settings merge rules |
| `extensions/bash-command.ts` | `src/transcript/bash/command.ts` | Script headline, visible source preview, live duration formatting |
| `extensions/bash-file-edit.ts` | `src/transcript/bash/file-edit.ts` | Conservative shell file-edit detection (`sed`, `perl`, `heredoc`, `tee`, `echo`) |
| `extensions/bash-intent.ts` | `src/transcript/bash/intent.ts` | Intent mode normalization, RTK rewrite handling, macOS FoundationModels local helper |
| `extensions/theme-colors.ts` | `src/transcript/theme/colors.ts` | Terminal palette conversion and theme-adaptive colors |
| `extensions/terminal-theme.ts` | `src/transcript/theme/terminal-theme.ts` | System terminal color probing, dark/light theme generation, previous theme restore |
| `extensions/index.ts` | `src/transcript/*`, `src/presentation.ts`, `extensions/transcript.ts` | Decomposed by ownership; `/cc-tools`, `/cc-theme`, `/cc-spinner` commands omitted per migration scope |
| `extensions/spinner.ts` | `src/activity/*`, `extensions/spinner.ts` | Decomposed into state, tokens, presentation, indicator, and Herdr state reporter; uses a Pi widget instead of patching Loader |

### Behavioral reference fixtures

The checked-in observations in `tests/fixtures/ui-migration/` come from the pinned `extensions/index.ts`, not from a second runtime extension. `scripts/ui-migration-oracle.mts` checks `parseDiff`. `scripts/ui-migration-display-oracle.mts` checks `formatElapsedSeconds` and the `applyClickSlop` press/move/release boundary. Each fixture records the source digest(s) and concrete output; ordinary verification works offline. Replaying the original functions requires an explicit matching upstream checkout. These examples are not a whole-UI equivalence claim.

### Dependency Baseline

- Upstream `package-lock.json` pinned versions: `diff@9.0.0`, `@shikijs/cli@4.0.2`, `shiki@4.0.2`.
- Local installed environment matrix note: user-installed `pi-claude-code-ui` had resolved `shiki@4.5.0` / `@shikijs/cli@4.5.0` with `diff@9.0.0`. `pi-tachikoma` pins the upstream lock baseline (`4.0.2` / `9.0.0`) explicitly in `package.json`.

## @tintinweb/pi-subagents

- **Package**: `@tintinweb/pi-subagents@0.26.3`
- **Repository**: `https://github.com/tintinweb/pi-subagents.git`
- **Pinned Commit**: `1d35501a1c8ec0c8a3cd38886f7edbfadd3f1388`
- **License**: MIT (full upstream license reproduced below)

### Extraction Scope

Only UI presentation and view-model design patterns were migrated into `pi-tachikoma`. Upstream execution runtime (`AgentManager`, scheduler, workflow worker, permission engine, worktree auto-commit/removal policy) was **not** migrated; `pi-tachikoma` retains its own `src/agents/core/` engine, journal, and worktree lifecycle.

| Upstream source file | Target module(s) in `pi-tachikoma` | Notes |
| --- | --- | --- |
| `src/ui/agent-widget.ts` (worktree badge) | `src/agents/presentation/worktree/*` | Read-only worktree badge and workspace details matching Tachikoma retention policy |
| `src/ui/workflow-card.ts`, `src/workflow/progress.ts` | `src/agents/presentation/workflow/view-model.ts`, `card.ts` | Inline phase tree, counters, model mismatch disclosure, replay & scale hints |
| `src/ui/workflow-card-redraw.ts` | `src/agents/presentation/workflow/card-updates.ts` | Mode-aware redraw throttling (fullscreen vs regular) |
| `src/ui/workflow-dialog.ts` | `src/agents/presentation/workflow/dialog-state.ts`, `dialog-layout.ts`, `dialog-keys.ts`, `dialog.ts` | Fixed-height two-pane inspector, narrow fallback, 8 status filters, focus & scrolling |
| `src/workflow/agent-detail.ts`, `src/ui/workflow-menu.ts` | `src/agents/presentation/workflow/transcript-source.ts`, `conversation.ts` | Incremental transcript parsing, call/result pairing, output sanitization, full conversation round-trip |

### MIT License — @tintinweb/pi-subagents

```text
MIT License

Copyright (c) 2026 tintinweb

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
