/** Agent definitions from the global agent directory and the trusted project's .pi/agents. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, parseFrontmatter, type ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface AgentDefinition {
	name: string; description: string; body: string; hidden: boolean;
	model?: string; thinking?: string; tools?: string; cwd?: string;
}

export function discoverDefinitions(context: ExtensionContext): AgentDefinition[] {
	const definitions = new Map<string, AgentDefinition>();
	const directories = [join(getAgentDir(), "agents")];
	if (context.isProjectTrusted()) directories.push(join(context.cwd, ".pi", "agents"));
	for (const directory of directories) {
		if (!existsSync(directory)) continue;
		for (const filename of readdirSync(directory).filter((name) => name.endsWith(".md"))) {
			const { frontmatter, body } = parseFrontmatter(readFileSync(join(directory, filename), "utf8"));
			const name = typeof frontmatter.name === "string" ? frontmatter.name : filename.slice(0, -3);
			if (!/^[\w-]+$/.test(name)) continue;
			definitions.set(name, {
				name, body, description: typeof frontmatter.description === "string" ? frontmatter.description : "",
				hidden: frontmatter["disable-model-invocation"] === true,
				model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
				thinking: typeof frontmatter.thinking === "string" ? frontmatter.thinking : undefined,
				tools: typeof frontmatter.tools === "string" ? frontmatter.tools : undefined,
				cwd: typeof frontmatter.cwd === "string" ? frontmatter.cwd : undefined,
			});
		}
	}
	return [...definitions.values()];
}
