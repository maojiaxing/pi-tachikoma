/**
 * The main conversation run as an agent definition: `--agent <name>`, with `--agents <json>` adding
 * definitions for this session. A definition only narrows the session's active tools and picks a model
 * the session may already use; Pi's tools, model scope and project trust stay the limits.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { findDefinition, type AgentDefinition } from "./definitions.ts";
import { permittedTools, resolveModel, resolveThinkingLevel } from "./policy.ts";

export const SESSION_DEFINITIONS_FLAG = "agents";
export const SESSION_AGENT_FLAG = "agent";

type FlagValue = boolean | string | undefined;

/** Pi itself refuses a string flag given without a value; an empty one, as in `--agent=`, still arrives here. */
function flagText(value: FlagValue, missing: string): string | undefined {
	if (typeof value !== "string") return undefined;
	if (!value.trim()) throw new Error(missing);
	return value.trim();
}

/** The JSON given with `--agents`, not yet parsed. */
export function sessionDefinitionsFlag(flag: FlagValue): string | undefined {
	return flagText(flag, "--agents needs a JSON object of agent definitions.");
}

/**
 * The definition `--agent` names. The user chose it, so a definition that disables model invocation is
 * allowed. A name that matches nothing is an error: the session must not run with wider tools than asked for.
 */
export function selectSessionAgent(flag: FlagValue, definitions: AgentDefinition[]): AgentDefinition | undefined {
	const name = flagText(flag, "--agent needs the name of an agent type.");
	if (name === undefined) return undefined;
	const definition = findDefinition(definitions, name);
	if (!definition) throw new Error(`Unknown agent type "${name}" for --agent. Available types: ${definitions.map((candidate) => candidate.name).join(", ")}.`);
	return definition;
}

/** Narrows the session's active tools to what the definition permits and returns what is left. */
export function restrictSessionTools(extensionApi: ExtensionAPI, definition: AgentDefinition): string[] {
	const current = extensionApi.getActiveTools();
	const active = permittedTools(current, definition);
	if (active.length !== current.length) extensionApi.setActiveTools(active);
	return active;
}

/** Applies the definition's model and effort. `inherit`, or no model, keeps the session's own. */
export async function applySessionModel(extensionApi: ExtensionAPI, context: ExtensionContext, definition: AgentDefinition, aliases: Record<string, string>): Promise<void> {
	if (definition.model && definition.model !== "inherit") {
		const identifier = resolveModel(context, definition.model, aliases);
		const model = context.modelRegistry.getAll().find((candidate) => `${candidate.provider}/${candidate.id}` === identifier);
		if (!model || !(await extensionApi.setModel(model))) throw new Error(`Model ${identifier} has no configured credentials.`);
	}
	if (definition.thinking) extensionApi.setThinkingLevel(resolveThinkingLevel(definition.thinking, definition.thinking));
}
