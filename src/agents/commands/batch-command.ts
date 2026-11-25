/** `/batch <instruction>`: the bundled batch skill under the name Claude Code gives it. */
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SKILL_NAME = "batch";
// Claude Code's own wording for a /batch without an instruction.
const MISSING_INSTRUCTION = [
	"Provide an instruction describing the batch change you want to make.", "", "Examples:",
	"  /batch migrate from react to vue",
	"  /batch replace all uses of lodash with native equivalents",
	"  /batch add type annotations to all untyped function parameters",
].join("\n");

export function registerBatchCommand(extensionApi: ExtensionAPI): void {
	extensionApi.on("resources_discover", () => ({ skillPaths: [fileURLToPath(new URL(`../../../skills/${SKILL_NAME}`, import.meta.url))] }));
	extensionApi.registerCommand("batch", {
		description: "Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents",
		handler: async (argumentsText, context) => {
			const instruction = argumentsText.trim();
			if (!instruction) { context.ui.notify(MISSING_INSTRUCTION, "warning"); return; }
			// The skill only instructs; without the tool it would plan work it cannot launch.
			if (!extensionApi.getActiveTools().includes("Agent")) { context.ui.notify("/batch needs the Agent tool, which is not enabled in this session.", "warning"); return; }
			// Pi expands the skill, as it does for a typed /skill:batch.
			extensionApi.sendUserMessage(`/skill:${SKILL_NAME} ${instruction}`, { expandPromptTemplates: true, ...(context.isIdle() ? {} : { deliverAs: "followUp" as const }) });
		},
	});
}
