/** `/batch <instruction>`: the bundled batch skill under the name Claude Code gives it. */
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SKILL_NAME = "batch";

export function registerBatchCommand(extensionApi: ExtensionAPI): void {
	extensionApi.on("resources_discover", () => ({ skillPaths: [fileURLToPath(new URL(`../../../skills/${SKILL_NAME}`, import.meta.url))] }));
	extensionApi.registerCommand("batch", {
		description: "把一项大改动拆成互不依赖的单元，每个单元由一个 worktree 隔离的 agent 完成",
		handler: async (argumentsText, context) => {
			const instruction = argumentsText.trim();
			if (!instruction) { context.ui.notify("用法：/batch <改动说明>", "warning"); return; }
			// The skill only instructs; without the tool it would plan work it cannot launch.
			if (!extensionApi.getActiveTools().includes("Agent")) { context.ui.notify("当前会话没有启用 Agent 工具，无法运行 /batch。", "warning"); return; }
			// Pi expands the skill, as it does for a typed /skill:batch.
			extensionApi.sendUserMessage(`/skill:${SKILL_NAME} ${instruction}`, { expandPromptTemplates: true, ...(context.isIdle() ? {} : { deliverAs: "followUp" as const }) });
		},
	});
}
