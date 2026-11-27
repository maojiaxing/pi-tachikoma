# Upstream Attribution: @tintinweb/pi-subagents

- **Package**: `@tintinweb/pi-subagents@0.26.3`
- **Repository**: `https://github.com/tintinweb/pi-subagents.git`
- **Pinned Commit**: `1d35501a1c8ec0c8a3cd38886f7edbfadd3f1388`
- **License**: MIT (see `LICENSE` in this directory)

## Extraction Scope

Only UI presentation and view-model design patterns were migrated into `pi-cockpit`. Upstream execution runtime (`AgentManager`, scheduler, workflow worker, permission engine, worktree auto-commit/removal policy) was **not** migrated; `pi-cockpit` retains its own `src/agents/core/` engine, journal, and worktree lifecycle.

| Upstream source file | Target module(s) in `pi-cockpit` | Notes |
| --- | --- | --- |
| `src/ui/agent-widget.ts` (worktree badge) | `src/agents/presentation/worktree/*` | Read-only worktree badge and workspace details matching Cockpit retention policy |
| `src/ui/workflow-card.ts`, `src/workflow/progress.ts` | `src/agents/presentation/workflow/view-model.ts`, `card.ts` | Inline phase tree, counters, model mismatch disclosure, replay & scale hints |
| `src/ui/workflow-card-redraw.ts` | `src/agents/presentation/workflow/card-updates.ts` | Mode-aware redraw throttling (fullscreen vs regular) |
| `src/ui/workflow-dialog.ts` | `src/agents/presentation/workflow/dialog-state.ts`, `dialog-layout.ts`, `dialog-keys.ts`, `dialog.ts` | Fixed-height two-pane inspector, narrow fallback, 8 status filters, focus & scrolling |
| `src/workflow/agent-detail.ts`, `src/ui/workflow-menu.ts` | `src/agents/presentation/workflow/transcript-source.ts`, `conversation.ts` | Incremental transcript parsing, call/result pairing, output sanitization, full conversation round-trip |
