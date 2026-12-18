/** Apply definition prompt policy to the resources Pi already discovered for this session. */
import { AGENT_NOTICE } from "./agent-notice.ts";
import { readFileSync } from "node:fs";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

export function applyAgentPrompt(options: NormalizedBuildSystemPromptOptions, policy: {
	skills?: string[]; omitContextFiles?: boolean; forkSystemPrompt?: string; instructions?: string;
}): void {
	if (policy.omitContextFiles) options.contextFiles = [];
	const bodies = (policy.skills ?? []).map((name) => {
		const skill = options.skills.find((candidate) => candidate.name === name);
		if (!skill) throw new Error(`Agent skill "${name}" was not found among Pi's loaded skills.`);
		return `Skill ${name} (base directory: ${skill.baseDir})\n${readFileSync(skill.filePath, "utf8")}`;
	});
	if (bodies.length) options.sections.pi_tachikoma_preloaded_skills = bodies.join("\n\n");
	if (policy.forkSystemPrompt) options.forceSystemPrompt = [policy.forkSystemPrompt, AGENT_NOTICE, policy.instructions, ...bodies].filter(Boolean).join("\n\n");
}
