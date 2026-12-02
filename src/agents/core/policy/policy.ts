/**
 * What an agent may be and use. Every decision is made here, once, before a backend sees the agent.
 * Runtime imports stay out of this module: the Herdr child loads it before Pi itself is importable.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../../contracts.ts";
import type { AgentDefinition } from "./definitions.ts";
import { delegationPackageForSource } from "./tool-provenance.ts";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly ThinkingLevel[];

export function resolveThinkingLevel(requested: string | undefined, fallback: string): ThinkingLevel {
	const level = requested ?? fallback;
	const known = THINKING_LEVELS.find((candidate) => candidate === level);
	if (!known) throw new Error(`Invalid effort level: ${level}. Use one of ${THINKING_LEVELS.join(", ")}.`);
	return known;
}

/** The parent's active tools that an agent may inherit. Tools of delegation packages, this one included, are never passed down. */
export function inheritableTools(extensionApi: ExtensionAPI): string[] {
	const owners = new Map(extensionApi.getAllTools().map((tool) => [tool.name, delegationPackageForSource(tool.sourceInfo)]));
	return extensionApi.getActiveTools().filter((name) => owners.get(name) === undefined);
}

/** Pi names an MCP server's tools `mcp__<server>__<tool>`, with every character other than letters, digits and `_` written as `_`. */
export function mcpToolPrefix(serverName: string): string {
	return `mcp__${serverName.replace(/[^A-Za-z0-9_]/g, "_")}__`;
}

/** A `tools` or `disallowedTools` entry in the form tool names are compared in: ordinary names in lower case, case-sensitive MCP namespaces as Pi writes them. */
export function normalizeToolEntry(entry: string): string {
	const text = entry.trim();
	return text.startsWith("mcp__") ? text.replace(/[^A-Za-z0-9_*]/g, "_") : text.toLowerCase();
}

/**
 * One entry of `tools` or `disallowedTools` as a test on a normalized tool name. `*` matches any characters,
 * and an MCP entry may spell the server as it is configured (`mcp__my-docs__*`). In `disallowedTools`
 * a bare `mcp__server` withholds the whole server, as in Claude Code.
 */
function entryMatcher(entry: string, wholeServer: boolean): (name: string) => boolean {
	const pattern = normalizeToolEntry(entry);
	if (pattern.includes("*")) {
		const expression = new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
		return (name) => expression.test(name);
	}
	return wholeServer && pattern.startsWith("mcp__") ? (name) => name === pattern || name.startsWith(`${pattern}__`) : (name) => name === pattern;
}

/** Whether a tool name matches any entry of a `tools` list, or of a `disallowedTools` list with `wholeServer`. Ordinary names match case-insensitively; MCP names preserve case. */
export function toolEntriesMatcher(entries: readonly string[], wholeServer: boolean): (name: string) => boolean {
	const matchers = entries.map((entry) => entryMatcher(entry, wholeServer));
	return (name) => { const comparable = name.startsWith("mcp__") ? name : name.toLowerCase(); return matchers.some((matches) => matches(comparable)); };
}

/**
 * `tools` selects from the available tools, `disallowedTools` removes from the result, and
 * `disallowedTools` wins when a tool is in both. Ordinary names match case-insensitively (MCP names preserve case), so a definition
 * written for Claude Code (`Read, Grep, Bash`) selects Pi's `read`, `grep`, `bash`.
 */
export function toolPermission(definition: Pick<AgentDefinition, "tools" | "disallowedTools">): (name: string) => boolean {
	const requested = definition.tools ? toolEntriesMatcher(definition.tools, false) : undefined;
	const denied = toolEntriesMatcher(definition.disallowedTools ?? [], true);
	return (name) => (!requested || requested(name)) && !denied(name);
}

/**
 * What a definition permits of the tools the parent can pass down. A `tools` list that selects nothing is refused,
 * unless the definition gives the agent MCP tools of its own.
 */
export function resolveToolSet(inheritable: string[], definition: Pick<AgentDefinition, "name" | "tools" | "disallowedTools">, hasMcpAccess = false): string[] {
	const selected = inheritable.filter(toolPermission(definition));
	if (definition.tools && !selected.length && !hasMcpAccess) {
		throw new Error(`Agent type "${definition.name}" would be spawned with zero tools: none of ${definition.tools?.join(", ")} is an active tool of this session.`);
	}
	return selected;
}

/**
 * `inherit` is the caller's model. Anything else is an alias from settings or an exact `provider/model-id`.
 * The model must be authenticated and, when the session scopes its models, inside that scope. No fallback.
 */
export function resolveModel(context: ExtensionContext, requested: string | undefined, aliases: Record<string, string>): string {
	const inherited = context.model ? `${context.model.provider}/${context.model.id}` : undefined;
	const name = !requested || requested === "inherit" ? inherited : requested;
	if (!name) throw new Error("The session has no model to inherit; name an exact provider/model-id.");
	const alias = Object.entries(aliases).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
	const identifier = alias ?? name;
	const selected = context.modelRegistry.getAll().find((candidate) => `${candidate.provider}/${candidate.id}` === identifier);
	if (!selected) {
		const known = Object.keys(aliases);
		throw new Error(`Unknown model "${name}". Use "inherit", an exact provider/model-id${known.length ? `, or one of the aliases ${known.join(", ")}` : ""}.`);
	}
	if (!context.modelRegistry.hasConfiguredAuth(selected)) throw new Error(`Model ${identifier} has no configured credentials.`);
	if (context.scopedModels.length && !context.scopedModels.some((entry) => entry.model.provider === selected.provider && entry.model.id === selected.id)) {
		throw new Error(`Model ${identifier} is outside this session's scoped models.`);
	}
	return identifier;
}

/** An agent at the depth limit does its work itself; it gets no Agent tool. */
export function canSpawn(depth: number, maxDepth: number): boolean {
	return depth < maxDepth;
}
