// Thin Herdr mod client for sending bidirectional `tachikoma.cmd.*` requests via `hc`
// and focusing the owning Pi pane. Can be imported directly into a custom Paddock sidebar.
import { hc, run } from "herdr";
import { createCommandEntry, targetForNode } from "./protocol.js";

/**
 * Writes a command label onto the target Pi terminal. Pi consumes it via `events.subscribe`,
 * deletes `tachikoma.cmd.<reqId>`, and writes a short-lived `tachikoma.ack.<reqId>`.
 */
export async function sendTachikomaCommand(terminalAddress, sessionId, action, target, options = {}) {
  if (!terminalAddress || !sessionId) return { ok: false, error: "Missing terminal or session identity" };
  const entry = createCommandEntry(sessionId, action, target, options);
  const res = await hc(["label", terminalAddress, `${entry.key}=${entry.value}`]);
  if (res && res.code === 0) return { ok: true, reqId: entry.reqId };
  return { ok: false, reqId: entry.reqId, error: res?.stderr || "hc label failed" };
}

/** Focuses the parent Pi pane and asks Pi to open the node's transcript or workflow view. */
export async function focusAndOpenNode(parentPane, terminalAddress, sessionId, node) {
  if (parentPane) run("pane.focus", { pane: parentPane });
  return sendTachikomaCommand(terminalAddress, sessionId, "open", targetForNode(node));
}

export function stopNode(terminalAddress, sessionId, node) {
  const action = node.kind === "workflow" ? "workflow.stop"
    : node.kind === "workflow-agent" ? "workflow.skip"
    : "stop";
  return sendTachikomaCommand(terminalAddress, sessionId, action, targetForNode(node));
}

export function interruptAgentNode(terminalAddress, sessionId, node) {
  return sendTachikomaCommand(terminalAddress, sessionId, "interrupt", targetForNode(node));
}

export function messageAgentNode(terminalAddress, sessionId, node, text) {
  return sendTachikomaCommand(terminalAddress, sessionId, "message", targetForNode(node), { text });
}

export function toggleWorkflowPause(terminalAddress, sessionId, node) {
  const action = node.state === "paused" ? "workflow.resume" : "workflow.pause";
  return sendTachikomaCommand(terminalAddress, sessionId, action, targetForNode(node));
}

export function retryWorkflowAgentNode(terminalAddress, sessionId, node) {
  return sendTachikomaCommand(terminalAddress, sessionId, "workflow.retry", targetForNode(node));
}

export function dismissAgentNode(terminalAddress, sessionId, node) {
  return sendTachikomaCommand(terminalAddress, sessionId, "dismiss", targetForNode(node));
}
