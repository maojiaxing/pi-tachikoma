/** Result cards in the parent's transcript, shared by results from both executors. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { AGENT_RESULT_MESSAGE_TYPE, type AgentResultDetails } from "../../domain/notifications.ts";
import { formatDuration, formatTokens, stateGlyph, stateLabel } from "./ui/glyphs.ts";

export function registerAgentResultRenderer(extensionApi: ExtensionAPI): void {
	extensionApi.registerMessageRenderer<AgentResultDetails>(AGENT_RESULT_MESSAGE_TYPE, (message, { expanded, outputPad }, theme) => {
		const details = message.details;
		if (!details) return undefined;
		const label = details.partial ? "部分完成" : stateLabel(details.status);
		const title = `${stateGlyph(details.status, 0, theme)} ${theme.bold(details.name)} · ${label}`;
		const metrics = `${details.definitionName} · ${details.toolCount} 工具 · ${formatTokens(details.tokenCount)} tokens · ${formatDuration(details.durationMs)}`;
		const content = typeof message.content === "string" ? message.content : message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
		const lines = [title, theme.fg("muted", metrics)];
		if (expanded) lines.push("", content, "", theme.fg("dim", details.outputFile));
		else lines.push(theme.fg("dim", "展开查看结果 · /tasks 查看任务"));
		const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(new Text(lines.join("\n"), 0, 0));
		return box;
	});
}
