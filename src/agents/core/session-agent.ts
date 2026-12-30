/**
 * The main conversation run as an agent definition: `--agent <name>`, with `--agents <json>` adding
 * definitions for this session. A definition narrows the session's active tools and picks a model the
 * session may already use; Pi's tools, model scope and project trust stay the limits. The one thing it
 * can add is the MCP servers it names in `mcpServers`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { McpAccess } from "../contracts.ts";
import { findDefinition, type AgentDefinition } from "./policy/definitions.ts";
import { createMcpPolicy, isMcpTool } from "./mcp/access.ts";
import { resolveModel, resolveThinkingLevel, toolPermission } from "./policy/policy.ts";
import { delegationPackageForSource } from "./policy/tool-provenance.ts";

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

/** What the main conversation may use while it runs as a definition. */
export interface SessionAgentPolicy {
	permitsTool(name: string): boolean;
	/** Why a call may not run, or undefined when it may. */
	refusal(name: string, input: unknown): string | undefined;
}

/** The definition's choice among the session's tools, and the MCP tools its definition gives it. */
export function createSessionAgentPolicy(definition: AgentDefinition, access: McpAccess | undefined, tools: () => ReturnType<ExtensionAPI["getAllTools"]> = () => []): SessionAgentPolicy {
	const selected = toolPermission(definition);
	const notDenied = toolPermission({ disallowedTools: definition.disallowedTools });
	const chosen = (name: string) => {
		if (selected(name)) return true;
		if ((name !== "enhance_prompt" && name !== "plan_continuation" && name !== "update_goal") || !notDenied(name)) return false;
		const tool = tools().find(tool => tool.name === name);
		return tool?.exposure === "model-only" && delegationPackageForSource(tool.sourceInfo) === "tachikoma";
	};
	const mcp = createMcpPolicy(access);
	const namespace = (name: string) => tools().find((tool) => tool.name === name)?.namespace;
	return {
		permitsTool: (name) => isMcpTool(name) ? mcp.permitsTool(name, namespace(name)) : chosen(name) || mcp.permitsTool(name, namespace(name)),
		refusal: (name, input) => {
			const permitted = isMcpTool(name) ? mcp.permitsCall(name, input, namespace(name)) : chosen(name) || mcp.permitsCall(name, input, namespace(name));
			return permitted ? undefined : mcp.resourceHint(name) ?? `Tool ${name} is outside the tools of agent type "${definition.name}".`;
		},
	};
}

/** Narrows the session's active tools to what the policy permits and returns what is left. */
export function restrictSessionTools(extensionApi: ExtensionAPI, policy: SessionAgentPolicy): string[] {
	const current = extensionApi.getActiveTools();
	const active = current.filter((name) => policy.permitsTool(name));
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
