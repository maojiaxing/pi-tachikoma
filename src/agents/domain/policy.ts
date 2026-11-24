/**
 * What an agent may be and use. Every decision is made here, once, before a backend sees the agent.
 * Runtime imports stay out of this module: the Herdr child loads it before Pi itself is importable.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../contracts.ts";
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

/**
 * `tools` selects from the available tools, `disallowedTools` removes from the result, and
 * `disallowedTools` wins when a tool is in both. Names match case-insensitively, so a definition
 * written for Claude Code (`Read, Grep, Bash`) selects Pi's `read`, `grep`, `bash`.
 */
export function permittedTools(available: string[], definition: Pick<AgentDefinition, "tools" | "disallowedTools">): string[] {
	const requested = definition.tools?.map((name) => name.toLowerCase());
	const denied = new Set(definition.disallowedTools?.map((name) => name.toLowerCase()));
	return available.filter((name) => (!requested || requested.includes(name.toLowerCase())) && !denied.has(name.toLowerCase()));
}

/** What a definition permits of the tools the parent can pass down. A `tools` list that selects nothing is refused. */
export function resolveToolSet(inheritable: string[], definition: Pick<AgentDefinition, "name" | "tools" | "disallowedTools">): string[] {
	const selected = permittedTools(inheritable, definition);
	if (definition.tools && !selected.length) {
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
