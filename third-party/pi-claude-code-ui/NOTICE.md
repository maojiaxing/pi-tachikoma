# Upstream Attribution: pi-claude-code-ui

- **Package**: `pi-claude-code-ui@1.0.114`
- **Repository**: `https://github.com/FammasMaz/pi-cc-tools.git`
- **Author**: FammasMaz
- **Pinned Commit**: `c3062946d10a36a090be4c9afbd574dd8090a285`
- **Declared License (`package.json`)**: `MIT`
- **License File Audit**: The pinned upstream checkout (`c3062946d10a36a090be4c9afbd574dd8090a285`) declares `"license": "MIT"` in `package.json` and links to the npm license badge in `README.md`, but does not include a standalone `LICENSE` file in its repository tree or published npm tarball. No copyright notice or license text was fabricated; verify standalone license text with upstream prior to public redistribution if required.

## Upstream Credits (preserved from upstream README)

`pi-claude-code-ui` builds on the work of:

- `@heyhuynhgiabuu/pi-pretty` by `huynhgiabuu`: syntax-highlighted file reads, colored bash output, and tree-view directory listings.
- `@heyhuynhgiabuu/pi-diff` by `huynhgiabuu`: Shiki diff renderer with word-level changes in split and unified views.
- `pi-tool-display` by `MasuRii`: compact tool rows, diff display, and output truncation.
- `pi-polish` by Thomas van Dongen (`Pringled`): one-sentence tool groups, activity spinner, and `❯` prompt markers.

## Extraction Mapping

| Upstream source file | Target module(s) in `pi-cockpit` | Notes |
| --- | --- | --- |
| `extensions/settings-path.ts` | `src/terminal-ui/preferences.ts`, `src/activity/settings.ts` | Preserves `getAgentDir()` resolution and settings merge rules |
| `extensions/bash-command.ts` | `src/terminal-ui/bash/command.ts` | Script headline, visible source preview, live duration formatting |
| `extensions/bash-file-edit.ts` | `src/terminal-ui/bash/file-edit.ts` | Conservative shell file-edit detection (`sed`, `perl`, `heredoc`, `tee`, `echo`) |
| `extensions/bash-intent.ts` | `src/terminal-ui/bash/intent.ts` | Intent mode normalization, RTK rewrite handling, macOS FoundationModels local helper |
| `extensions/theme-colors.ts` | `src/terminal-ui/theme/colors.ts` | Terminal palette conversion and theme-adaptive colors |
| `extensions/terminal-theme.ts` | `src/terminal-ui/theme/terminal-theme.ts` | System terminal color probing, dark/light theme generation, previous theme restore |
| `extensions/index.ts` | `src/terminal-ui/*`, `src/presentation.ts`, `extensions/terminal-ui.ts` | Decomposed by ownership; `/cc-tools`, `/cc-theme`, `/cc-spinner` commands omitted per migration scope |
| `extensions/spinner.ts` | `src/activity/*`, `extensions/spinner.ts` | Decomposed into state, tokens, presentation, indicator, and Herdr state reporter; top-level Loader patch moved to controlled activation |

## Behavioral reference fixtures

The checked-in observations in `tests/fixtures/ui-migration/` come from the pinned `extensions/index.ts`, not from a second runtime extension. `scripts/ui-migration-oracle.mts` checks `parseDiff`. `scripts/ui-migration-display-oracle.mts` checks `formatElapsedSeconds` and the `applyClickSlop` press/move/release boundary. Each fixture records the source digest(s) and concrete output; ordinary verification works offline. Replaying the original functions requires an explicit matching upstream checkout. These examples are not a whole-UI equivalence claim.

## Dependency Baseline

- Upstream `package-lock.json` pinned versions: `diff@9.0.0`, `@shikijs/cli@4.0.2`, `shiki@4.0.2`.
- Local installed environment matrix note: user-installed `pi-claude-code-ui` had resolved `shiki@4.5.0` / `@shikijs/cli@4.5.0` with `diff@9.0.0`. `pi-cockpit` pins the upstream lock baseline (`4.0.2` / `9.0.0`) explicitly in `package.json`.
