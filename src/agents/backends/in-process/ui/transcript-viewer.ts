/** A live view of one in-process agent's conversation, with a line to message it. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { AgentView } from "../../../contracts.ts";
import { agentMetrics, wrapText } from "./glyphs.ts";

const MINIMUM_BODY_ROWS = 5;
/** Rows taken by the header, the rules, the input and the key hints. */
const CHROME_ROWS = 6;
const SUBJECT_ARGUMENTS = ["path", "file_path", "command", "pattern", "query", "url", "description"];

export interface TranscriptViewerOptions {
	theme: Theme;
	agent: () => AgentView | undefined;
	/** The conversation so far, in Pi's message shapes. */
	messages: () => readonly unknown[];
	terminalRows: () => number;
	onMessage: (text: string) => void;
	onInterrupt: () => void;
	onClose: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter(isRecord).filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string).join("\n");
}

export function toolSubject(toolArguments: unknown): string {
	if (!isRecord(toolArguments)) return "";
	const subject = SUBJECT_ARGUMENTS.map((name) => toolArguments[name]).find((value): value is string => typeof value === "string" && value.length > 0);
	return subject ? ` ${subject.replace(/\s+/g, " ")}` : "";
}

/** One readable line group per message: what was asked, what the agent said, which tools it called. */
export function transcriptLines(messages: readonly unknown[], theme: Theme, width: number): string[] {
	const lines: string[] = [];
	const block = (marker: string, text: string, style: (line: string) => string = (line) => line): void => {
		wrapText(text.trim(), Math.max(1, width - 2)).forEach((line, index) => lines.push(`${index ? "  " : marker}${style(line)}`));
	};
	for (const message of messages) {
		if (!isRecord(message)) continue;
		if (message.role === "user" || message.role === "custom") {
			const text = textOf(message.content);
			if (text.trim()) block(theme.fg("accent", "▸ "), text, (line) => theme.fg("muted", line));
		} else if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const part of message.content.filter(isRecord)) {
				if (part.type === "text" && typeof part.text === "string" && part.text.trim()) block("● ", part.text);
				else if (part.type === "toolCall" && typeof part.name === "string") lines.push(theme.fg("dim", `  ⎿ ${part.name}${toolSubject(part.arguments)}`));
			}
			if (message.stopReason === "error" && typeof message.errorMessage === "string") block(theme.fg("error", "✗ "), message.errorMessage);
		} else if (message.role === "toolResult" && message.isError === true && typeof message.toolName === "string") {
			lines.push(theme.fg("error", `  ✗ ${message.toolName} failed`));
		}
	}
	return lines.map((line) => truncateToWidth(line, width));
}

export class TranscriptViewer implements Component {
	private readonly options: TranscriptViewerOptions;
	private readonly input: Input;
	/** Lines scrolled up from the end; zero follows new output. */
	private scrollOffset = 0;

	constructor(options: TranscriptViewerOptions) {
		this.options = options;
		this.input = new Input({ prompt: "> " });
		this.input.focused = true;
		this.input.onEscape = () => options.onClose();
		this.input.onSubmit = (value) => {
			const text = value.trim();
			if (!text) return;
			this.input.setValue("");
			this.scrollOffset = 0;
			options.onMessage(text);
		};
	}

	render(width: number): string[] {
		const { theme } = this.options;
		const agent = this.options.agent();
		const rule = theme.fg("borderMuted", "─".repeat(width));
		const title = agent
			? [agent.name, agent.definitionName === agent.name ? "" : agent.definitionName, agent.model, agent.state, ...agentMetrics(agent, Date.now())].filter(Boolean).join(" · ")
			: "This agent is no longer listed";
		const bodyRows = Math.max(MINIMUM_BODY_ROWS, this.options.terminalRows() - CHROME_ROWS);
		const all = transcriptLines(this.options.messages(), theme, width);
		this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, all.length - bodyRows));
		const end = all.length - this.scrollOffset;
		const body = all.slice(Math.max(0, end - bodyRows), end);
		while (body.length < bodyRows) body.push("");
		const scrolled = this.scrollOffset ? ` · scrolled up ${this.scrollOffset} lines` : "";
		return [
			truncateToWidth(theme.fg("accent", title), width), rule, ...body, rule, ...this.input.render(width),
			truncateToWidth(theme.fg("dim", `⏎ send · ctrl+c interrupt · pgup/pgdn scroll · esc back${scrolled}`), width),
		];
	}

	handleInput(data: string): void {
		const page = Math.max(1, this.options.terminalRows() - CHROME_ROWS - 1);
		if (matchesKey(data, "pageUp")) this.scrollOffset += page;
		else if (matchesKey(data, "pageDown")) this.scrollOffset = Math.max(0, this.scrollOffset - page);
		else if (matchesKey(data, "ctrl+c")) this.options.onInterrupt();
		else this.input.handleInput(data);
	}

	invalidate(): void {
		this.input.invalidate();
	}
}
