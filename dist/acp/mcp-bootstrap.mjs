import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);

// src/acp/mcp-bootstrap.ts
import { readFileSync, unlinkSync } from "node:fs";
function mcp_bootstrap_default(pi) {
  try {
    const descriptorPath = process.env.PI_ACP_MCP_DESCRIPTOR;
    if (!descriptorPath) return;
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
      delete process.env.PI_ACP_MCP_DESCRIPTOR;
      try {
        unlinkSync(descriptorPath);
      } catch {
      }
    }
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
