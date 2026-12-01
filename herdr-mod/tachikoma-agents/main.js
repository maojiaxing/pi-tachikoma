// Standalone lightweight Herdr mod displaying in-process Pi subagents, forks, teammates,
// and workflows reported by `pi-tachikoma` via `tachikoma.*` terminal labels, with
// bidirectional focus/open and lifecycle controls.
import { View, div, input } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, run, theme } from "herdr";
import {
  buildTachikomaTree,
  formatDuration,
  formatTokens,
  nodeLightStatus,
  parseTachikomaTerminal,
} from "./protocol.js";
import {
  focusAndOpenNode,
  interruptAgentNode,
  messageAgentNode,
  retryWorkflowAgentNode,
  stopNode,
  toggleWorkflowPause,
} from "./client.js";

function statusLight(status, t, size = 7) {
  const dot = div().size(size).flex_none().rounded(size / 2);
  if (status === "blocked") return dot.bg(t.blocked);
  if (status === "working") return dot.bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1200 });
  return dot.border(1.5).border_color(t.idle ?? t.dim);
}

function treeLines(lines, t) {
  return lines.map((line) =>
    div().self_start().mt(-4).w(9).h(15).mr(3).flex_none()
      .when(Boolean(line), (el) => el.border_l(1.5).border_color(t.input))
      .when(line === "└" || line === "├", (el) => el.border_b(1.5).rounded_bl(5)));
}

function actionButton(id, label, tooltip, t, onClick) {
  return div().id(id).px(5).py(1).rounded(4).text_size(10.5).text_color(t.muted)
    .cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground))
    .tooltip(tooltip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(); })
    .child(label);
}

function nodeSummary(node, now) {
  const parts = [];
  if (node.kind === "workflow") {
    if (node.stage) parts.push(node.stage);
    parts.push(`${node.done ?? 0}/${node.total ?? 0}`);
    if (node.state === "paused") parts.push("paused");
  } else {
    if (node.kind === "teammate" && node.state === "idle") {
      parts.push(`idle ${formatDuration(now - (node.idleAt ?? node.startedAt))}`);
    } else if (node.state === "interrupted") {
      parts.push("interrupted");
    } else if (node.activity) {
      parts.push(node.activity);
    } else if (node.desc) {
      parts.push(node.desc);
    }
    if (node.tools > 0) parts.push(`${node.tools}t`);
  }
  const tok = formatTokens(node.tokens);
  if (tok) parts.push(tok);
  return parts.join(" · ");
}

export default class TachikomaAgentsView extends View {
  init(_props, _cx) {
    this.messagingTarget = null; // { address, sessionId, node }
    this.draft = "";
    this.feedback = "";
  }

  async sendMessageDraft(cx) {
    const target = this.messagingTarget;
    const text = this.draft.trim();
    if (!target || !text) return;
    this.draft = "";
    this.messagingTarget = null;
    this.feedback = `Sent message to ${target.node.name}`;
    cx.notify();
    await messageAgentNode(target.address, target.sessionId, target.node, text);
  }

  render(_props, cx) {
    const t = theme();
    const now = Date.now();
    const liveAgentsByAddr = new Map(agents().map((agent) => [agent.address, agent]));
    const sessions = [];

    for (const term of terminals()) {
      if (term.state !== "live") continue;
      const parsed = parseTachikomaTerminal(term.labels, now);
      if (!parsed.meta && parsed.nodes.length === 0) continue;
      sessions.push({
        terminal: term,
        agent: liveAgentsByAddr.get(term.address),
        meta: parsed.meta,
        tree: buildTachikomaTree(parsed.nodes),
      });
    }

    return v_flex().size_full().bg(t.background).text_color(t.foreground).p(8).gap(6)
      .child(
        h_flex().items_center().justify_between().px(4)
          .child(div().text_size(12).font_semibold().text_color(t.muted).child("Tachikoma Agents"))
          .when(Boolean(this.feedback), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().child(this.feedback))),
      )
      .when(sessions.length === 0, (el) =>
        el.child(div().px(6).py(10).text_size(11.5).text_color(t.dim).child("No active Pi sessions with in-process agents.")))
      .children(sessions.map(({ terminal, agent, meta, tree }) => {
        const sessionId = meta?.sessionId ?? "";
        const pane = agent?.pane;
        return v_flex().id(`tachikoma-term-${terminal.address}`).gap(2).pb(4)
          .child(
            h_flex().id(`tachikoma-parent-${terminal.address}`).h(24).px(6).gap(6).items_center().rounded(6)
              .cursor_pointer().hover((st) => st.bg(t.hover))
              .on_click(() => { if (pane) run("pane.focus", { pane }); })
              .child(statusLight(agent?.status ?? "idle", t, 8))
              .child(div().text_size(12).font_medium().truncate().child(terminal.title || terminal.name || `Pi (${terminal.address})`))
              .child(div().flex_1())
              .child(div().text_size(11).text_color(t.dim).child(`${tree.length}`)),
          )
          .when(tree.length === 0, (el) =>
            el.child(div().pl(20).text_size(11).text_color(t.dim).child("idle")))
          .children(tree.map(({ node, lines }) => {
            const summary = nodeSummary(node, now);
            const isWorkflow = node.kind === "workflow";
            const isWorkflowAgent = node.kind === "workflow-agent";
            return h_flex().id(`tachikoma-node-${terminal.address}-${node.id}`).h(24).pl(14).pr(4).gap(5).items_center().rounded(6)
              .text_size(11.5).cursor_pointer().hover((st) => st.bg(t.hover))
              .tooltip(`${node.kind}: ${node.name}${node.role ? ` (${node.role})` : ""}${summary ? ` — ${summary}` : ""}`)
              .on_click(() => { void focusAndOpenNode(pane, terminal.address, sessionId, node); })
              .children(treeLines(lines, t))
              .child(statusLight(nodeLightStatus(node), t, 7))
              .child(div().flex_none().max_w(110).truncate().text_color(node.state === "idle" ? t.muted : t.foreground).child(node.name))
              .when(Boolean(summary), (el) => el.child(div().min_w(0).flex_1().truncate().text_size(11).text_color(t.dim).child(summary)))
              .when(!summary, (el) => el.child(div().flex_1()))
              .child(div().flex_none().text_size(10.5).text_color(t.dim).child(formatDuration(now - node.startedAt)))
              .when(isWorkflow, (el) => el
                .child(actionButton(`wf-pause-${node.id}`, node.state === "paused" ? "▶" : "⏸", node.state === "paused" ? "Resume workflow" : "Pause workflow", t, () => {
                  void toggleWorkflowPause(terminal.address, sessionId, node);
                }))
                .child(actionButton(`wf-stop-${node.id}`, "■", "Stop workflow", t, () => {
                  void stopNode(terminal.address, sessionId, node);
                })))
              .when(isWorkflowAgent, (el) => el
                .child(actionButton(`wfa-retry-${node.id}`, "↻", "Retry agent", t, () => {
                  void retryWorkflowAgentNode(terminal.address, sessionId, node);
                }))
                .child(actionButton(`wfa-skip-${node.id}`, "⏭", "Skip agent", t, () => {
                  void stopNode(terminal.address, sessionId, node);
                })))
              .when(!isWorkflow && !isWorkflowAgent, (el) => el
                .child(actionButton(`ag-msg-${node.id}`, "✉", "Send message", t, () => {
                  this.messagingTarget = { address: terminal.address, sessionId, node };
                  this.draft = "";
                  cx.notify();
                }))
                .when(node.state === "running", (btn) => btn.child(actionButton(`ag-int-${node.id}`, "⏸", "Interrupt current turn", t, () => {
                  void interruptAgentNode(terminal.address, sessionId, node);
                })))
                .child(actionButton(`ag-stop-${node.id}`, "×", "Stop agent", t, () => {
                  void stopNode(terminal.address, sessionId, node);
                })));
          }));
      }))
      .when(Boolean(this.messagingTarget), (el) =>
        el.child(
          h_flex().gap(6).p(6).rounded(6).bg(t.input).items_center()
            .child(div().text_size(11).text_color(t.muted).child(`@${this.messagingTarget.node.name}:`))
            .child(
              input("tachikoma-msg-input")
                .flex_1()
                .value(this.draft)
                .placeholder("Type message and press Enter…")
                .on_change((value, innerCx) => { this.draft = value; innerCx.notify(); })
                .on_submit((_value, innerCx) => { void this.sendMessageDraft(innerCx); }),
            )
            .child(actionButton("tachikoma-msg-cancel", "esc", "Cancel", t, () => {
              this.messagingTarget = null;
              this.draft = "";
              cx.notify();
            })),
        ));
  }
}
