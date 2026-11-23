/** Panel navigation for cloned Herdr mods; commands never create tabs or terminate agents. */
import { focused, panes, run, terminals } from "herdr";

export function openAgentPanel(terminalAddress, paneIdentifier) {
  const terminalSnapshots = terminals();
  const paneSnapshots = panes();
  let terminal = terminalSnapshots.find((candidate) => candidate.address === terminalAddress && candidate.state === "live");
  if (!terminal) return false;
  const focus = focused();
  const currentPane = (paneIdentifier || terminal.parent)
    ? paneSnapshots.find((candidate) => candidate.pane === (paneIdentifier ?? focus?.pane) && candidate.terminal) : undefined;
  if (paneIdentifier && !currentPane) return false;
  const ownPane = paneSnapshots.find((candidate) => candidate.terminal === terminalAddress);
  // Child sidebar selections replace the current terminal panel, even if the child owns another one.
  // Root agents keep their own panels; headers target their own panel explicitly.
  const focusedPane = terminal.parent && paneSnapshots.find((candidate) => candidate.focused && candidate.terminal);
  let panel = currentPane ?? (focusedPane || ownPane);
  const visited = new Set();
  while (!panel && terminal && !visited.has(terminal.address)) {
    visited.add(terminal.address);
    terminal = terminalSnapshots.find((candidate) => candidate.address === terminal.parent && candidate.state === "live");
    panel = terminal && paneSnapshots.find((candidate) => candidate.terminal === terminal.address);
  }
  if (!panel) return false;
  if (!panel.zoomed) run("pane.zoom", { pane: panel.pane });
  if (panel.terminal !== terminalAddress) {
    run("terminal.show", { pane: panel.pane, terminal: terminalAddress });
  } else if (!terminal.parent || focus?.pane === panel.pane && focus.shown) {
    // Selecting a root parent clears its shown child, including replacements in a non-focused panel.
    run("terminal.show", { pane: panel.pane });
  } else {
    run("pane.focus", { pane: panel.pane });
  }
  return true;
}

export function restoreAgentPanel(paneIdentifier) {
  if (!panes().some((candidate) => candidate.pane === paneIdentifier && candidate.terminal)) return false;
  run("terminal.show", { pane: paneIdentifier });
  return true;
}
