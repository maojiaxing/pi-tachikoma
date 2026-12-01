// Pure JS parser, tree builder, and command encoder for pi-tachikoma's Herdr Core
// terminal label protocol (`tachikoma.*`, v1). Zero `herdr` imports so it can be
// unit-tested with Node and reused inside custom Paddock or sidebar mods.

export const TACHIKOMA_PREFIX = "tachikoma.";
export const META_KEY = "tachikoma.meta";
export const NODE_PREFIX = "tachikoma.node.";
export const CMD_PREFIX = "tachikoma.cmd.";
export const ACK_PREFIX = "tachikoma.ack.";
export const PROTOCOL_VERSION = 1;
export const NODE_MAX_AGE_MS = 12 * 3_600_000;

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "<1m";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function formatTokens(count) {
  if (!Number.isFinite(count) || count <= 0) return "";
  if (count < 1000) return `${Math.trunc(count)} tok`;
  if (count < 1_000_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k tok`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M tok`;
}

function parseJsonObject(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses `tachikoma.meta`, `tachikoma.node.*`, and `tachikoma.ack.*` labels on a single
 * Herdr Core terminal. Drops stale nodes (>12h) and entries from a mismatched session.
 */
export function parseTachikomaTerminal(labels, now = Date.now()) {
  const source = labels && typeof labels === "object" ? labels : {};
  const metaRaw = parseJsonObject(source[META_KEY]);
  const meta = metaRaw && metaRaw.v === PROTOCOL_VERSION && typeof metaRaw.s === "string" && metaRaw.s
    ? {
        version: metaRaw.v,
        sessionId: metaRaw.s,
        pid: typeof metaRaw.pid === "number" ? metaRaw.pid : 0,
        startedAt: Number.isFinite(metaRaw.at) ? metaRaw.at : 0,
        caps: Array.isArray(metaRaw.caps) ? metaRaw.caps.filter((c) => typeof c === "string") : [],
      }
    : null;

  const sessionFilter = meta?.sessionId ?? null;
  const nodes = [];
  const acks = new Map();

  for (const [key, raw] of Object.entries(source)) {
    if (key.startsWith(NODE_PREFIX)) {
      const data = parseJsonObject(raw);
      if (!data || data.v !== PROTOCOL_VERSION || typeof data.id !== "string" || typeof data.kind !== "string") continue;
      if (sessionFilter && data.s !== sessionFilter) continue;
      const startedAt = Number.isFinite(data.at) ? data.at : 0;
      if (now !== null && startedAt > 0 && now - startedAt >= NODE_MAX_AGE_MS) continue;
      nodes.push({
        key,
        id: data.id,
        sessionId: typeof data.s === "string" ? data.s : "",
        kind: data.kind,
        name: typeof data.name === "string" ? data.name : data.id,
        role: typeof data.role === "string" ? data.role : "",
        desc: typeof data.desc === "string" ? data.desc : "",
        state: typeof data.state === "string" ? data.state : "running",
        parent: typeof data.parent === "string" && data.parent ? data.parent : undefined,
        startedAt,
        idleAt: Number.isFinite(data.idleAt) ? data.idleAt : undefined,
        activity: typeof data.act === "string" ? data.act : "",
        tools: Number.isFinite(data.tools) ? data.tools : 0,
        tokens: Number.isFinite(data.tokens) ? data.tokens : 0,
        file: typeof data.file === "string" ? data.file : undefined,
        dir: typeof data.dir === "string" ? data.dir : undefined,
        worktree: typeof data.wt === "string" ? data.wt : undefined,
        runId: typeof data.runId === "string" ? data.runId : undefined,
        index: Number.isSafeInteger(data.index) ? data.index : undefined,
        stage: typeof data.stage === "string" ? data.stage : undefined,
        done: Number.isFinite(data.done) ? data.done : undefined,
        total: Number.isFinite(data.total) ? data.total : undefined,
        running: Number.isFinite(data.running) ? data.running : undefined,
      });
    } else if (key.startsWith(ACK_PREFIX)) {
      const reqId = key.slice(ACK_PREFIX.length);
      const data = parseJsonObject(raw);
      if (!reqId || !data || data.v !== PROTOCOL_VERSION || typeof data.ok !== "boolean") continue;
      if (sessionFilter && data.s !== sessionFilter) continue;
      acks.set(reqId, {
        reqId,
        ok: data.ok,
        message: typeof data.message === "string" ? data.message : undefined,
        error: typeof data.error === "string" ? data.error : undefined,
        at: Number.isFinite(data.at) ? data.at : 0,
      });
    }
  }

  nodes.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  return { meta, nodes, acks };
}

/**
 * Builds a depth-first flat list with tree-line prefixes (`├`, `└`, `│`, ``) for rendering
 * nested subagents/forks, teammates, and workflows -> running workflow-agents.
 */
export function buildTachikomaTree(nodes) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map();
  const roots = [];

  for (const node of nodes) {
    if (node.parent && byId.has(node.parent) && node.parent !== node.id) {
      if (!children.has(node.parent)) children.set(node.parent, []);
      children.get(node.parent).push(node);
    } else {
      roots.push(node);
    }
  }

  const out = [];
  const visit = (list, lead, seen) => {
    list.forEach((node, index) => {
      if (seen.has(node.id)) return;
      seen.add(node.id);
      const last = index === list.length - 1;
      out.push({ node, lines: [...lead, last ? "└" : "├"], depth: lead.length });
      const kids = children.get(node.id) ?? [];
      if (kids.length) visit(kids, [...lead, last ? "" : "│"], seen);
    });
  };
  visit(roots, [], new Set());
  return out;
}

/** Maps a Tachikoma node state to a sidebar indicator status (`working` | `idle` | `blocked`). */
export function nodeLightStatus(node) {
  if (node.state === "running" || node.state === "starting" || node.state === "stopping") return "working";
  if (node.state === "paused" || node.state === "interrupted") return "blocked";
  return "idle";
}

/** Returns true when any node under this terminal represents active background work. */
export function hasActiveNodes(nodes) {
  return nodes.some((node) => node.state === "starting" || node.state === "running" || node.state === "stopping");
}

/** Creates a label key + serialized JSON payload for `hc label <terminal> <key>=<value>`. */
export function createCommandEntry(sessionId, action, target, options = {}) {
  const reqId = (options.reqId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 64);
  const payload = {
    v: PROTOCOL_VERSION,
    s: sessionId,
    action,
    target,
    ...(typeof options.text === "string" ? { text: options.text } : {}),
    at: Number.isFinite(options.at) ? options.at : Date.now(),
  };
  return {
    reqId,
    key: `${CMD_PREFIX}${reqId}`,
    value: JSON.stringify(payload),
  };
}

export function targetForNode(node) {
  if (node.kind === "workflow") return { kind: "workflow", runId: node.runId || node.id.replace(/^wf-/, "") };
  if (node.kind === "workflow-agent") return { kind: "workflow", runId: node.runId || "", agentIndex: node.index };
  return { kind: "agent", id: node.id };
}
