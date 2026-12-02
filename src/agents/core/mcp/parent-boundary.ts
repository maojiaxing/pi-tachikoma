/** Public tool metadata, not a prompt or a private Pi config parser, establishes the parent boundary. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { McpAccess, McpSessionSnapshot } from "../../contracts.ts";
import type { AgentDefinition } from "../policy/definitions.ts";
import { mcpToolPrefix, normalizeToolEntry, toolEntriesMatcher } from "../policy/policy.ts";
import { createMcpPolicy, isMcpTool, type McpServerEntry } from "./access.ts";
export function snapshotMcpSession(api: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "getMcpServers">): McpSessionSnapshot {
	return { tools: api.getAllTools().map(({ name, exposure, namespace }) => ({ name, exposure, namespace })), activeTools: api.getActiveTools(), registeredServers: api.getMcpServers().map(({ name }) => name) };
}
export function matchesMcpTool(matches: (name: string) => boolean, name: string, namespace?: { name: string }): boolean {
	return matches(name) || Boolean(namespace && matches(`${namespace.name}__*`));
}
export function namespaceOf(tool: McpSessionSnapshot["tools"][number]): string | undefined {
	return tool.namespace?.name.startsWith("mcp__") ? tool.namespace.name : undefined;
}
export function parentMcpReach(tool: McpSessionSnapshot["tools"][number], session: McpSessionSnapshot, parent?: McpAccess): string | undefined {
	const active = new Set(session.activeTools);
	const permits = (reach: string) => active.has(reach) && (!parent || parent.reach.includes(reach));
	if (tool.exposure === "deferred") return permits("tool_search") ? "tool_search" : permits("codemode") ? "codemode" : undefined;
	if (tool.exposure === "codemode" || tool.exposure === "codemode-deferred") return permits("codemode") ? "codemode" : undefined;
	return undefined;
}
export function parentMcpToolAvailable(tool: McpSessionSnapshot["tools"][number], session: McpSessionSnapshot, parent?: McpAccess): boolean {
	if (parent && !createMcpPolicy(parent).permitsTool(tool.name, tool.namespace)) return false;
	if (tool.exposure === "direct" || tool.exposure === "model-only") return session.activeTools.includes(tool.name);
	return parentMcpReach(tool, session, parent) !== undefined;
}
/** Resume retains the saved upper bound, but it is not a permanent grant for configured tools.
 * Refuse revoked/unprovable authorization rather than silently starting a narrower or wider agent.
 * Only namespaces explicitly introduced inline retain their original authorization exception.
 */
export function assertResumableMcpAccess(name: string, access: McpAccess | undefined, session: McpSessionSnapshot, parent?: McpAccess): void {
	if (!access) return;
	const unavailable = (entry: string): never => { throw new Error(`Agent "${name}": MCP server or tool "${entry}" is currently unavailable under the caller's current MCP policy; cannot resume its saved authorization.`); };
	const inlineNamespaces = new Set(access.introducedNamespaces ?? []);
	for (const namespace of inlineNamespaces) {
		if (session.tools.some((tool) => namespaceOf(tool) === namespace) || session.registeredServers.some((server) => mcpToolPrefix(server).slice(0, -2) === namespace)) unavailable(`inline namespace ${namespace} now conflicts with a caller server`);
	}
	const inlineReach = new Set(Object.entries(access.servers).filter(([server]) => inlineNamespaces.has(mcpToolPrefix(server).slice(0, -2))).flatMap(([, config]) => exposuresOf(config)).flatMap((exposure) => exposure === "deferred" ? ["tool_search"] : exposure === "codemode" || exposure === "codemode-deferred" ? ["codemode"] : []));
	for (const reach of access.reach) {
		if (!inlineReach.has(reach) && (!session.activeTools.includes(reach) || parent && !parent.reach.includes(reach))) unavailable(reach);
	}
	// Legacy metadata cannot prove which grants were configured references versus inline exceptions.
	if (access.inheritedTools === undefined) unavailable("saved MCP scope has no exact parent-authorized tool snapshot");
	for (const inherited of access.inheritedTools ?? []) {
		const tool = session.tools.find((candidate) => candidate.name === inherited);
		if (!tool || !namespaceOf(tool) || !access.namespaces?.includes(namespaceOf(tool)!) || !parentMcpToolAvailable(tool, session, parent)) unavailable(inherited);
	}
	for (const server of access.resourceServers) {
		if (inlineNamespaces.has(mcpToolPrefix(server).slice(0, -2))) continue;
		if (parent && !parent.resourceServers.includes(server)) unavailable(server);
		for (const resource of access.resourceTools) {
			const tool = session.tools.find((candidate) => candidate.name === resource);
			if (!tool || !parentMcpToolAvailable(tool, session, parent)) unavailable(resource);
		}
	}
	// A configured tool's exposure may have changed since launch; saved reach cannot be re-enabled.
	for (const inherited of access.inheritedTools ?? []) {
		const tool = session.tools.find((candidate) => candidate.name === inherited)!;
		const savedSession = { ...session, activeTools: session.activeTools.filter((reach) => access.reach.includes(reach)) };
		if (tool.exposure !== "direct" && tool.exposure !== "model-only" && !parentMcpReach(tool, savedSession, parent)) unavailable(inherited);
	}
}
function exposuresOf(config: Record<string, unknown>): string[] {
	const overrides = typeof config.toolExposure === "object" && config.toolExposure !== null ? Object.values(config.toolExposure).filter((value): value is string => typeof value === "string") : [];
	return [typeof config.exposure === "string" ? config.exposure : "codemode", ...overrides];
}
export function resolveBoundedMcpAccess(
	definition: Pick<AgentDefinition, "name" | "tools" | "disallowedTools" | "mcpServers" | "mcpServersError">,
	session: McpSessionSnapshot,
	parent?: McpAccess,
): McpAccess | undefined {
	if (definition.mcpServersError) throw new Error(`Agent type "${definition.name}" has an invalid mcpServers field: ${definition.mcpServersError}`);
	const servers = definition.mcpServers ?? [];
	const inline = servers.filter((server): server is McpServerEntry & { config: Record<string, unknown> } => Boolean(server.config));
	const listed = definition.tools?.filter((entry) => normalizeToolEntry(entry).startsWith("mcp__"));
	const deny = definition.disallowedTools ?? [];
	const denied = toolEntriesMatcher(deny, true);
	const selected = toolEntriesMatcher(listed ?? (servers.length ? servers.map((server) => `${mcpToolPrefix(server.name)}*`) : ["mcp__*"]), false);
	if (definition.tools && !listed?.length && !servers.length) return undefined;
	if (listed) for (const server of servers) {
		if (!listed.some((entry) => normalizeToolEntry(entry).startsWith(mcpToolPrefix(server.name))) && !selected(`${mcpToolPrefix(server.name)}tool`)) {
			throw new Error(`Agent type "${definition.name}" names MCP server "${server.name}" in mcpServers, but its tools list permits none of that server's tools. Add "${mcpToolPrefix(server.name)}*" to tools.`);
		}
	}
	const parentPermits = (tool: McpSessionSnapshot["tools"][number]): boolean => parentMcpToolAvailable(tool, session, parent);
	const available = session.tools.filter((tool) => isMcpTool(tool.name) && namespaceOf(tool) && parentPermits(tool));
	const unavailable = (name: string): never => { throw new Error(`Agent type "${definition.name}": MCP server or tool "${name}" is currently unavailable under the caller's active MCP policy.`); };
	for (const server of servers) {
		const namespace = mcpToolPrefix(server.name).slice(0, -2);
		if (server.config) {
			if (session.registeredServers.some((name) => mcpToolPrefix(name) === mcpToolPrefix(server.name)) || session.tools.some((tool) => namespaceOf(tool) === namespace)) {
				throw new Error(`Agent type "${definition.name}": inline MCP server "${server.name}" conflicts with a server already registered in this session.`);
			}
		} else if (!available.some((tool) => tool.namespace?.aliases?.includes(server.name) && namespaceOf(tool) === namespace && matchesMcpTool(selected, tool.name, tool.namespace) && !matchesMcpTool(denied, tool.name, tool.namespace))) unavailable(server.name);
	}
	for (const entry of listed ?? []) {
		const matcher = toolEntriesMatcher([entry], false);
		if (!inline.some((server) => normalizeToolEntry(entry).startsWith(mcpToolPrefix(server.name)) || matcher(`${mcpToolPrefix(server.name)}*`)) && !available.some((tool) => matchesMcpTool(matcher, tool.name, tool.namespace) && !matchesMcpTool(denied, tool.name, tool.namespace))) unavailable(entry);
	}
	const inherited = available.filter((tool) => matchesMcpTool(selected, tool.name, tool.namespace) && !matchesMcpTool(denied, tool.name, tool.namespace));
	if (!inline.length && !inherited.length && !servers.length && !listed?.length) return undefined;
	const exposures = new Set<string>();
	for (const tool of inherited) {
		const reach = parentMcpReach(tool, session, parent);
		if (reach) exposures.add(reach === "codemode" ? "codemode" : "deferred");
	}
	for (const server of inline) for (const exposure of exposuresOf(server.config)) exposures.add(exposure);
	const reach = [...(exposures.has("codemode") || exposures.has("codemode-deferred") ? ["codemode"] : []), ...(exposures.has("deferred") ? ["tool_search"] : [])].filter((name) => !denied(name));
	const listsTool = definition.tools ? toolEntriesMatcher(definition.tools, false) : undefined;
	const resourceTools = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].filter((name) => (!listsTool || listsTool(name)) && !denied(name) && (inline.length || session.tools.some((tool) => tool.name === name && parentPermits(tool))));
	const resourceServers = servers.filter((server) => !denied(`${mcpToolPrefix(server.name)}*`) && (server.config || (!parent || parent.resourceServers.includes(server.name)) && resourceTools.every((name) => session.tools.some((tool) => tool.name === name && parentPermits(tool))))).map((server) => server.name);
	return {
		servers: {
			...Object.fromEntries(Object.entries(parent?.servers ?? {}).filter(([name]) => inherited.some((tool) => tool.namespace?.aliases?.includes(name)))),
			...Object.fromEntries(inline.map((server) => [server.name, server.config])),
		},
		allow: listed ?? (servers.length ? servers.map((server) => `${mcpToolPrefix(server.name)}*`) : inherited.map((tool) => tool.name)),
		deny, reach, resourceTools, resourceServers, inheritedTools: inherited.map((tool) => tool.name),
		introducedNamespaces: inline.map((server) => mcpToolPrefix(server.name).slice(0, -2)),
		namespaces: [...new Set([...inherited.map((tool) => namespaceOf(tool)!), ...inline.map((server) => mcpToolPrefix(server.name).slice(0, -2))])],
	};
}
