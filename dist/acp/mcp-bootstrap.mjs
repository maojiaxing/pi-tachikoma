import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// src/acp/mcp-bootstrap.ts
import { readFileSync, unlinkSync } from "node:fs";

// src/shared/child-session-context.ts
import { AsyncLocalStorage } from "node:async_hooks";
var CHILD_SESSION_GLOBAL_KEY = "__piTachikomaChildSessionContext";
var globalState = globalThis;
var storage = globalState[CHILD_SESSION_GLOBAL_KEY] ??= new AsyncLocalStorage();
function isChildSessionContext() {
  return storage.getStore() === true;
}

// src/acp/mcp-bootstrap.ts
var serversKey = Symbol.for("pi-tachikoma.acp.mcpServers");
var rpc = globalThis;
function sessionServers() {
  const descriptorPath = process.env.PI_ACP_MCP_DESCRIPTOR;
  if (!descriptorPath) return rpc[serversKey];
  delete rpc[serversKey];
  let descriptor;
  try {
    descriptor = JSON.parse(readFileSync(descriptorPath, "utf-8"));
  } catch {
    console.warn("[pi-acp] MCP injection: failed to read descriptor");
    return;
  }
  const servers = descriptor && typeof descriptor === "object" && "mcpServers" in descriptor ? descriptor.mcpServers : null;
  if (!servers || typeof servers !== "object") return;
  if (Object.values(servers).some((config) => config?.protocol === "2026-07-28")) {
    rpc[serversKey] = servers;
    delete process.env.PI_ACP_MCP_DESCRIPTOR;
    try {
      unlinkSync(descriptorPath);
    } catch {
    }
  }
  return servers;
}
function mcp_bootstrap_default(pi) {
  try {
    if (isChildSessionContext()) return;
    const servers = sessionServers();
    if (!servers) return;
    if (typeof pi?.registerMcpServer !== "function") {
      const count = Object.keys(servers).length;
      console.warn(`[pi-acp] MCP injection: this pi runtime has no registerMcpServer; skipping ${count} server(s)`);
      return;
    }
    for (const [name, config] of Object.entries(servers)) {
      try {
        pi.registerMcpServer(name, config);
      } catch {
        console.warn(`[pi-acp] MCP injection: failed to register "${name}"`);
      }
    }
  } catch {
    console.warn("[pi-acp] MCP injection: unexpected error");
  }
}
export {
  mcp_bootstrap_default as default
};
