/**
 * MCP servers an agent definition gives its agent with `mcpServers`, as in Claude Code: a name refers to a
 * server the session already has, and an inline entry defines a server that exists only in the agent's own
 * session. Runtime imports stay out of this module: the Herdr child loads it before Pi itself is importable.
 */
import type { ExtensionAPI, McpServerConfig } from "@earendil-works/pi-coding-agent";
import type { DefinitionSource, McpAccess } from "../../contracts.ts";
import { matchesMcpTool, resolveBoundedMcpAccess } from "./parent-boundary.ts";
export { snapshotMcpSession, assertResumableMcpAccess } from "./parent-boundary.ts";
import { mcpToolPrefix, toolEntriesMatcher } from "../policy/policy.ts";

export interface McpServerEntry {
	name: string;
	/** The server as the definition wrote it. Undefined for a server the session already has. */
	config?: Record<string, unknown>;
}

export interface McpPolicy {
	/** Whether the tool may be active in the agent's session. */
	permitsTool(name: string, namespace?: { name: string; aliases?: readonly string[] }): boolean;
	permitsCall(name: string, input: unknown, namespace?: { name: string; aliases?: readonly string[] }): boolean;
	/** For a refused call of a resource tool: what the call has to name. */
	resourceHint(name: string): string | undefined;
}

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const TRANSPORTS: unknown[] = ["stdio", "http", "streamable-http"];
/** Pi's tools for MCP resources. Each reaches every server that has resources. */
const RESOURCE_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
/** As an entry of a session's tools, it keeps every MCP tool registered. Which of them may run is the policy's decision. */
const ANY_MCP_TOOL = "mcp__*";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** All server tools, including the shared resource tools, must pass the stored MCP scope. */
export function isMcpTool(name: string): boolean { return name.startsWith("mcp__") || RESOURCE_TOOLS.includes(name); }

/** Resource calls use exact configured server names, unlike the sanitized tool namespace. */
export function isMcpResourceTool(name: string): boolean { return RESOURCE_TOOLS.includes(name); }

/** MCP policies preserve case and sanitize '-' to '_'; reject ambiguous definitions. */
function serverKey(name: string): string {
	return mcpToolPrefix(name);
}

function inlineConfig(name: string, config: unknown, source: DefinitionSource): Record<string, unknown> {
	if (!isRecord(config)) throw new Error(`MCP server "${name}" must be an object with a command or a url.`);
	if (typeof config.command !== "string" && typeof config.url !== "string") throw new Error(`MCP server "${name}" needs a command (stdio) or a url (HTTP).`);
	if (config.type !== undefined && !TRANSPORTS.includes(config.type)) {
		throw new Error(`MCP server "${name}" uses the ${String(config.type)} transport; Pi connects stdio and streamable HTTP servers only.`);
	}
	// Pi keeps a repository from choosing where a login's token is sent. A project's agent files are held to the same.
	if (source === "project" && config.auth !== undefined) throw new Error(`MCP server "${name}": "auth" is allowed only in the user's own agent definitions.`);
	return config;
}

/**
 * The `mcpServers` field: a list whose entries are server names or inline definitions keyed by the server's
 * name. A comma-separated string of names and a plain map of inline definitions are read the same way.
 * Throws with what is wrong: a server that silently went missing would leave the agent without the tools
 * its definition promises.
 */
export function parseMcpServers(value: unknown, source: DefinitionSource): McpServerEntry[] {
	const items: unknown[] | undefined = typeof value === "string" ? value.split(",").map((name) => name.trim()).filter(Boolean)
		: Array.isArray(value) ? value : isRecord(value) ? [value] : undefined;
	if (!items) throw new Error("mcpServers must be a list of server names and inline server definitions.");
	const servers: McpServerEntry[] = [];
	const add = (name: string, config?: Record<string, unknown>): void => {
		if (!SERVER_NAME.test(name)) throw new Error(`"${name}" is not an MCP server name; use letters, digits, "_" and "-".`);
		if (servers.some((server) => serverKey(server.name) === serverKey(name))) throw new Error(`MCP server "${name}" is listed twice.`);
		servers.push({ name, config });
	};
	for (const item of items) {
		if (typeof item === "string") add(item.trim());
		else if (isRecord(item)) for (const [name, config] of Object.entries(item)) add(name, inlineConfig(name, config, source));
		else throw new Error("each mcpServers entry must be a server name or an inline definition keyed by the server's name.");
	}
	return servers;
}

/** Configured references are bounded by the caller; only inline servers add authority. */
export const resolveMcpAccess = resolveBoundedMcpAccess;
/** The test an agent's session applies to MCP tools. Without access it permits nothing. */
export function createMcpPolicy(access: McpAccess | undefined): McpPolicy {
	if (!access) return { permitsTool: () => false, permitsCall: () => false, resourceHint: () => undefined };
	const allowed = toolEntriesMatcher(access.allow, false);
	const denied = toolEntriesMatcher(access.deny, true);
	const reach = new Set(access.reach);
	const resourceTools = new Set(access.resourceTools);
	const resourceServers = new Set(access.resourceServers);
	const inherited = access.inheritedTools ? new Set(access.inheritedTools) : undefined;
	const namespaces = access.namespaces ? new Set(access.namespaces) : undefined;
	const inlineNamespaces = new Set(access.introducedNamespaces ?? Object.keys(access.servers).map((name) => serverKey(name).slice(0, -2)));
	const permitsTool = (name: string, namespace?: { name: string }): boolean => {
		if (matchesMcpTool(denied, name, namespace)) return false;
		if (reach.has(name) || resourceTools.has(name)) return true;
		if (!isMcpTool(name) || (namespace && namespaces && !namespaces.has(namespace.name))) return false;
		const inline = namespace ? inlineNamespaces.has(namespace.name) : [...inlineNamespaces].some((prefix) => name.startsWith(`${prefix}__`));
		return matchesMcpTool(allowed, name, namespace) && (!inherited || inherited.has(name) || inline);
	};
	return {
		permitsTool,
		permitsCall(name, input, namespace) {
			if (!isMcpResourceTool(name)) return permitsTool(name, namespace);
			// A resource tool without a server reads from every server the session has.
			return permitsTool(name, namespace) && isRecord(input) && typeof input.server === "string" && resourceServers.has(input.server);
		},
		resourceHint: (name) => resourceTools.has(name) ? `${name} must name one of this agent's MCP servers in "server": ${access.resourceServers.join(", ")}.` : undefined,
	};
}

/**
 * Registers the servers a definition defines inline with the session they are for. Pi checks each config as
 * it is registered; the message of the first one it refuses is returned, and the caller ends the agent with it.
 */
export function registerInlineServers(extensionApi: Pick<ExtensionAPI, "registerMcpServer">, access: McpAccess | undefined): string | undefined {
	try {
		// The cast holds because Pi validates the config here and throws for anything it does not accept.
		for (const [name, config] of Object.entries(access?.servers ?? {})) extensionApi.registerMcpServer(name, config as unknown as McpServerConfig);
	} catch (error) { return error instanceof Error ? error.message : String(error); }
	return undefined;
}

/** The tools an agent's Pi session is created with: its own, and what its MCP access needs registered. */
export function sessionToolAllowlist(tools: string[], access: McpAccess | undefined): string[] {
	return access ? [...new Set([...tools, ...access.reach, ...access.resourceTools, ANY_MCP_TOOL])] : tools;
}

/** Pi lists every MCP server of the session in the agent's prompt; this says which of them are the agent's. */
export function mcpPromptSection(access: McpAccess): string {
	return `Of the MCP tools of this session you may call only: ${access.allow.join(", ")}. Calls to other MCP tools are blocked.`;
}

/** Whether a value read from another process is an agent's MCP access. */
export function isMcpAccess(value: unknown): value is McpAccess {
	const strings = (list: unknown): boolean => Array.isArray(list) && list.every((entry) => typeof entry === "string");
	return isRecord(value) && isRecord(value.servers) && Object.values(value.servers).every(isRecord)
		&& strings(value.allow) && strings(value.deny) && strings(value.reach) && strings(value.resourceTools) && strings(value.resourceServers)
		&& (value.inheritedTools === undefined || strings(value.inheritedTools)) && (value.namespaces === undefined || strings(value.namespaces)) && (value.introducedNamespaces === undefined || strings(value.introducedNamespaces));
}
