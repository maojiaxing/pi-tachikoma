import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpAccess } from "../../contracts.ts";
import { mcpToolPrefix } from "../policy/policy.ts";
/** Only audit names for shadowing. Pi alone parses/validates/merges the connection configs. */
export function assertInlineMcpNamesAvailable(access: McpAccess | undefined, agentDir: string, cwd: string, projectTrusted: boolean): void {
	const inline = Object.keys(access?.servers ?? {});
	if (!inline.length) return;
	for (const path of [join(agentDir, "mcp.json"), ...(projectTrusted ? [join(cwd, ".pi", "mcp.json")] : [])]) {
		if (!existsSync(path)) continue;
		let parsed: unknown;
		try { parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")); }
		catch { throw new Error(`Cannot prove inline MCP namespaces are available: ${path} is unreadable or invalid.`); }
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`Cannot prove inline MCP namespaces are available: ${path} must be an object.`);
		const servers = (parsed as { mcpServers?: unknown }).mcpServers;
		if (servers === undefined) continue;
		if (typeof servers !== "object" || servers === null || Array.isArray(servers)) throw new Error(`Cannot prove inline MCP namespaces are available: ${path} has invalid mcpServers.`);
		for (const name of Object.keys(servers)) {
			const conflict = inline.find((candidate) => mcpToolPrefix(candidate) === mcpToolPrefix(name));
			if (conflict) throw new Error(`Inline MCP server "${conflict}" conflicts with configured server "${name}" in ${path}; the inline exception cannot shadow a configured server.`);
		}
	}
}
