/** Agent definitions from the global agent directory and the trusted project's .pi/agents. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, parseFrontmatter, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DefinitionSource } from "../contracts.ts";
import { BUILTIN_DEFINITIONS } from "./builtin-definitions.ts";

export interface AgentDefinition {
	name: string; description: string; body: string; hidden: boolean; source: DefinitionSource;
	model?: string; thinking?: string; tools?: string[]; disallowedTools?: string[]; cwd?: string;
	maxTurns?: number; background?: boolean; color?: string;
	isolation?: "worktree"; skills?: string[]; omitContextFiles?: boolean;
}

const COLORS = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"];

/** A comma-separated string or a YAML list, as Claude Code accepts for `tools`. */
function nameList(value: unknown): string[] | undefined {
	const names = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;
	return names?.map((name) => name.trim()).filter(Boolean);
}

/** Definitions written as files. The project's definition replaces a user definition of the same name. */
export function discoverDefinitions(context: ExtensionContext): AgentDefinition[] {
	const definitions = new Map<string, AgentDefinition>();
	const directories: Array<[string, DefinitionSource]> = [[join(getAgentDir(), "agents"), "user"]];
	if (context.isProjectTrusted()) directories.push([join(context.cwd, ".pi", "agents"), "project"]);
	for (const [directory, source] of directories) {
		if (!existsSync(directory)) continue;
		for (const filename of readdirSync(directory).filter((name) => name.endsWith(".md"))) {
			const { frontmatter, body } = parseFrontmatter(readFileSync(join(directory, filename), "utf8"));
			const name = typeof frontmatter.name === "string" ? frontmatter.name : filename.slice(0, -3);
			if (!/^[\w-]+$/.test(name)) continue;
			const effort = typeof frontmatter.effort === "string" ? frontmatter.effort : frontmatter.thinking;
			definitions.set(name, {
				name, body, source, description: typeof frontmatter.description === "string" ? frontmatter.description : "",
				hidden: frontmatter["disable-model-invocation"] === true,
				model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
				thinking: typeof effort === "string" ? effort : undefined,
				tools: nameList(frontmatter.tools),
				disallowedTools: nameList(frontmatter.disallowedTools),
				cwd: typeof frontmatter.cwd === "string" ? frontmatter.cwd : undefined,
				maxTurns: typeof frontmatter.maxTurns === "number" && Number.isInteger(frontmatter.maxTurns) && frontmatter.maxTurns > 0 ? frontmatter.maxTurns : undefined,
				isolation: frontmatter.isolation === "worktree" ? "worktree" : undefined,
				skills: nameList(frontmatter.skills),
				omitContextFiles: frontmatter.omitClaudeMd === true || undefined,
				background: frontmatter.background === true ? true : undefined,
				color: typeof frontmatter.color === "string" && COLORS.includes(frontmatter.color) ? frontmatter.color : undefined,
			});
		}
	}
	return [...definitions.values()];
}

/** Built-in types plus definition files. A file named like a built-in type replaces it. */
export function resolveDefinitions(context: ExtensionContext): AgentDefinition[] {
	const definitions = new Map(BUILTIN_DEFINITIONS.map((definition) => [definition.name, definition]));
	for (const definition of discoverDefinitions(context)) definitions.set(definition.name, definition);
	return [...definitions.values()];
}
