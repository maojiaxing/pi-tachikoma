/** Agent definitions from the global agent directory, the trusted project's .pi/agents and .agents/bots, and `--agents`. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, parseFrontmatter, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DefinitionSource } from "../../contracts.ts";
import { BUILTIN_DEFINITIONS } from "./builtin-definitions.ts";
import { parseMcpServers, type McpServerEntry } from "../mcp/access.ts";

export interface AgentDefinition {
	name: string; description: string; body: string; hidden: boolean; source: DefinitionSource;
	/** Project-level directory the definition came from, for the `/agents` source label. */
	sourceDir?: string;
	model?: string; thinking?: string; tools?: string[]; disallowedTools?: string[]; cwd?: string;
	maxTurns?: number; background?: boolean; color?: string;
	isolation?: "worktree"; skills?: string[]; omitContextFiles?: boolean;
	/** Submitted as the first user turn when the main conversation runs as this definition. */
	initialPrompt?: string;
	/** MCP servers the agent gets: ones the session has, by name, and ones defined here for the agent alone. */
	mcpServers?: McpServerEntry[];
	/** What is wrong with the definition's `mcpServers`. The definition stays listed and refuses to start an agent. */
	mcpServersError?: string;
}

const COLORS = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"];
const NAME = /^[\w-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A comma-separated string or a YAML list, as Claude Code accepts for `tools`. */
function nameList(value: unknown): string[] | undefined {
	const names = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;
	return names?.map((name) => name.trim()).filter(Boolean);
}

/** One definition from its fields, spelled as in a definition file's frontmatter, and its body. */
function definitionFrom(name: string, fields: Record<string, unknown>, body: string, source: DefinitionSource, sourceDir?: string): AgentDefinition {
	const effort = typeof fields.effort === "string" ? fields.effort : fields.thinking;
	let mcpServers: McpServerEntry[] | undefined;
	let mcpServersError: string | undefined;
	if (fields.mcpServers !== undefined && fields.mcpServers !== null) {
		try { mcpServers = parseMcpServers(fields.mcpServers, source); }
		catch (error) { mcpServersError = error instanceof Error ? error.message : String(error); }
	}
	return {
		name, body, source, sourceDir, description: typeof fields.description === "string" ? fields.description : "",
		mcpServers, mcpServersError,
		hidden: fields["disable-model-invocation"] === true,
		model: typeof fields.model === "string" ? fields.model : undefined,
		thinking: typeof effort === "string" ? effort : undefined,
		tools: nameList(fields.tools),
		disallowedTools: nameList(fields.disallowedTools),
		cwd: typeof fields.cwd === "string" ? fields.cwd : undefined,
		maxTurns: typeof fields.maxTurns === "number" && Number.isInteger(fields.maxTurns) && fields.maxTurns > 0 ? fields.maxTurns : undefined,
		isolation: fields.isolation === "worktree" ? "worktree" : undefined,
		skills: nameList(fields.skills),
		omitContextFiles: fields.omitClaudeMd === true || undefined,
		background: fields.background === true ? true : undefined,
		color: typeof fields.color === "string" && COLORS.includes(fields.color) ? fields.color : undefined,
		initialPrompt: typeof fields.initialPrompt === "string" && fields.initialPrompt.trim() ? fields.initialPrompt : undefined,
	};
}

/** Definitions written as files. The project's definition replaces a user definition of the same name. */
export function discoverDefinitions(context: ExtensionContext): AgentDefinition[] {
	const definitions = new Map<string, AgentDefinition>();
	const directories: Array<[string, DefinitionSource, string?]> = [[join(getAgentDir(), "agents"), "user"]];
	if (context.isProjectTrusted()) directories.push(
		[join(context.cwd, ".pi", "agents"), "project", ".pi/agents"],
		[join(context.cwd, ".agents", "bots"), "project", ".agents/bots"],
	);
	for (const [directory, source, sourceDir] of directories) {
		if (!existsSync(directory)) continue;
		for (const filename of readdirSync(directory).filter((name) => name.endsWith(".md"))) {
			try {
				const { frontmatter, body } = parseFrontmatter(readFileSync(join(directory, filename), "utf8"));
				const name = typeof frontmatter.name === "string" ? frontmatter.name : filename.slice(0, -3);
				if (!NAME.test(name)) continue;
				definitions.set(name, definitionFrom(name, frontmatter, body, source, sourceDir));
			} catch { /* One unreadable or malformed file must not break agent discovery. */ }
		}
	}
	return [...definitions.values()];
}

/**
 * The value of `--agents`: a JSON object keyed by agent name. An entry holds the frontmatter fields of a
 * definition file and the body as `prompt`. The user typed it for this session, so anything malformed is an
 * error rather than a skipped entry; a mistyped tool list must not turn into an agent with every tool.
 */
export function parseSessionDefinitions(json: string): AgentDefinition[] {
	let parsed: unknown;
	try { parsed = JSON.parse(json); }
	catch (error) { throw new Error(`Invalid --agents: not valid JSON (${error instanceof Error ? error.message : String(error)}).`); }
	if (!isRecord(parsed)) throw new Error("Invalid --agents: expected a JSON object keyed by agent name.");
	return Object.entries(parsed).map(([name, fields]) => {
		if (!NAME.test(name)) throw new Error(`Invalid --agents: "${name}" is not an agent name; use letters, digits, "_" and "-".`);
		if (!isRecord(fields)) throw new Error(`Invalid --agents: "${name}" must be an object.`);
		if (fields.prompt !== undefined && typeof fields.prompt !== "string") throw new Error(`Invalid --agents: "${name}".prompt must be a string.`);
		for (const field of ["tools", "disallowedTools"]) {
			const value = fields[field];
			if (value !== undefined && typeof value !== "string" && !(Array.isArray(value) && value.every((entry) => typeof entry === "string"))) {
				throw new Error(`Invalid --agents: "${name}".${field} must be a comma-separated string or a list of names.`);
			}
		}
		const definition = definitionFrom(name, fields, fields.prompt ?? "", "cli");
		if (definition.mcpServersError) throw new Error(`Invalid --agents: "${name}".mcpServers: ${definition.mcpServersError}`);
		return definition;
	});
}

/** A definition by name: the exact spelling first, then ignoring case. */
export function findDefinition(definitions: AgentDefinition[], name: string): AgentDefinition | undefined {
	return definitions.find((candidate) => candidate.name === name) ?? definitions.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
}

/** Built-in types, then definition files, then this session's `--agents`. A later one replaces an earlier one of the same name. */
export function resolveDefinitions(context: ExtensionContext, sessionDefinitions: AgentDefinition[] = []): AgentDefinition[] {
	const definitions = new Map(BUILTIN_DEFINITIONS.map((definition) => [definition.name, definition]));
	for (const definition of [...discoverDefinitions(context), ...sessionDefinitions]) definitions.set(definition.name, definition);
	return [...definitions.values()];
}
