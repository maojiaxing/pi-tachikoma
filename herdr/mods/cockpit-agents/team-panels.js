/** Keep each live teammate's existing Core terminal in a split beside its lead. Herdr captures
 * the focused pane when terminal.keep is issued and finishes the placement asynchronously. */
import { focused, machines, panes, run, terminals } from "herdr";
import { isTeamTerminal } from "./panel.js";

const STORAGE_KEY = "cockpit-team-panes";

export function teamPanels() {
  let owned;
  try { owned = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"); } catch { owned = {}; }
  if (!owned || typeof owned !== "object" || Array.isArray(owned)) owned = {};
  const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(owned));
  let pending;
  return () => {
    const all = terminals();
    const members = all.filter(isTeamTerminal);
    if (!members.length && !pending && !Object.keys(owned).length) return;
    const panels = panes();
    const focus = focused();
    const ready = new Set(machines().filter((entry) => entry.layout === "ready").map((entry) => entry.name));
    const available = (address) => ready.has(address.includes("/") ? address.split("/")[0] : null);
    for (const [address, entry] of Object.entries(owned)) {
      const panel = panels.find((p) => p.pane === entry.pane);
      const terminal = all.find((t) => t.address === address);
      if (!available(address)) continue;
      if (!panel || panel.terminal !== address || (terminal && terminal.labels?.pi_context_meter_owner !== entry.owner)) {
        delete owned[address];
        save();
      } else if (terminal?.state === "finished") {
        // park removes this terminal's pane and clears Core's keep flag, without killing a process.
        run("terminal.park", { terminal: address });
        return;
      }
    }
    if (pending) {
      const panel = panels.find((p) => p.terminal === pending.address);
      if (panel && panel.tab === pending.tab) {
        owned[pending.address] = { pane: panel.pane, owner: pending.owner };
        save();
        if (focus?.pane === panel.pane && panels.some((p) => p.pane === pending.restore && p.tab === panel.tab)) {
          run("pane.focus", { pane: pending.restore });
        }
        pending = undefined;
        return;
      }
      if (Date.now() - pending.time < 5000 && members.some((t) => t.address === pending.address && t.state === "live")) return;
      pending = undefined;
    }
    if (!focus?.pane) return;
    for (const member of members) {
      if (member.state !== "live" || !available(member.address) || panels.some((p) => p.terminal === member.address)) continue;
      const lead = panels.find((p) => p.terminal === member.parent && p.tab === focus.tab);
      if (!lead) continue;
      const siblings = new Set(members.filter((t) => t.parent === member.parent && t.state === "live").map((t) => t.address));
      const tail = panels.filter((p) => p.tab === lead.tab && siblings.has(p.terminal)).at(-1);
      const anchor = tail ?? lead;
      const zoomed = panels.find((p) => p.tab === lead.tab && p.zoomed);
      if (zoomed) run("pane.zoom", { pane: zoomed.pane });
      if (focus.pane === lead.pane && focus.shown) run("terminal.show", { pane: lead.pane });
      if (focus.pane !== anchor.pane) run("pane.focus", { pane: anchor.pane });
      pending = { address: member.address, owner: member.labels.pi_context_meter_owner, restore: focus.pane, tab: lead.tab, time: Date.now() };
      run("terminal.keep", { terminal: member.address, place: tail ? "down" : "right" });
      return;
    }
  };
}
