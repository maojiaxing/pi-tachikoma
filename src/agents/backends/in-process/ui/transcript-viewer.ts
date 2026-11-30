/** A live view of one in-process agent's conversation, with a line to message it. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { AgentView } from "../../../contracts.ts";
import { renderWorkspaceDetails } from "../../../presentation/worktree/details.ts";
import { buildWorktreeView, inspectWorktree, type WorktreeView } from "../../../presentation/worktree/view.ts";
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
	/** Inspection runs outside render; callers may request a redraw when the cached snapshot changes. */
	onWorkspaceChange?: () => void;
	inspectWorkspace?: typeof inspectWorktree;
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
	private workspace: WorktreeView | undefined;
	private workspaceKey: string | undefined;
	private workspaceRefresh: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	private externalDispose: (() => void) | undefined;
	private readonly disposeViewer = (): void => {
		if (this.disposed) return;
		this.disposed = true;
		if (this.workspaceRefresh) clearTimeout(this.workspaceRefresh);
		this.workspaceRefresh = undefined;
		this.workspace = undefined;
		this.workspaceKey = undefined;
		const dispose = this.externalDispose;
		this.externalDispose = undefined;
		dispose?.();
	};

	// Existing modal hosts attach their own disposer with Object.assign. Compose it rather than
	// allowing it to replace workspace cleanup; closing also cancels any pending refresh.
	get dispose(): () => void { return this.disposeViewer; }
	set dispose(callback: () => void) {
		if (callback === this.disposeViewer) return;
		if (this.disposed) callback();
		else this.externalDispose = callback;
	}

	private async refreshWorkspace(): Promise<void> {
		if (this.disposed) return;
		const identity = this.options.agent()?.worktree;
		const key = identity ? JSON.stringify(identity) : undefined;
		if (key !== this.workspaceKey) {
			this.workspaceKey = key;
			this.workspace = identity ? buildWorktreeView(identity) : undefined;
		}
		try {
			if (identity) {
				const inspected = await (this.options.inspectWorkspace ?? inspectWorktree)(identity);
				if (!this.disposed && key === JSON.stringify(this.options.agent()?.worktree)) {
					this.workspace = inspected;
					this.options.onWorkspaceChange?.();
				}
			}
		} catch { /* Keep the last observation (initially unknown); never infer clean after an error. */ }
		finally {
			if (!this.disposed) {
				this.workspaceRefresh = setTimeout(() => { void this.refreshWorkspace(); }, 2_000);
				this.workspaceRefresh.unref();
			}
		}
	}

	constructor(options: TranscriptViewerOptions) {
		this.options = options;
		this.input = new Input({ prompt: "> " });
		this.input.focused = true;
		this.input.onEscape = () => { this.dispose(); options.onClose(); };
		this.input.onSubmit = (value) => {
			const text = value.trim();
			if (!text) return;
			this.input.setValue("");
			this.scrollOffset = 0;
			options.onMessage(text);
		};
		void this.refreshWorkspace();
	}

	render(width: number): string[] {
		const { theme } = this.options;
		const agent = this.options.agent();
		const rule = theme.fg("borderMuted", "─".repeat(width));
		const title = agent
			? [agent.name, agent.definitionName === agent.name ? "" : agent.definitionName, agent.model, agent.state, ...agentMetrics(agent, Date.now())].filter(Boolean).join(" · ")
			: "This agent is no longer listed";
		const workspace = agent?.worktree && JSON.stringify(agent.worktree) === this.workspaceKey ? this.workspace : undefined;
		// Workspace paths can be very long; one row per field keeps the conversation input visible.
		const workspaceLines = renderWorkspaceDetails(workspace).map((line) => truncateToWidth(line, width));
		const bodyRows = Math.max(MINIMUM_BODY_ROWS, this.options.terminalRows() - CHROME_ROWS - workspaceLines.length);
		const all = transcriptLines(this.options.messages(), theme, width);
		this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, all.length - bodyRows));
		const end = all.length - this.scrollOffset;
		const body = all.slice(Math.max(0, end - bodyRows), end);
		while (body.length < bodyRows) body.push("");
		const scrolled = this.scrollOffset ? ` · scrolled up ${this.scrollOffset} lines` : "";
		return [
			truncateToWidth(theme.fg("accent", title), width), ...workspaceLines.map((line) => theme.fg("muted", line)), rule, ...body, rule, ...this.input.render(width),
			truncateToWidth(theme.fg("dim", `⏎ send · ctrl+c interrupt · pgup/pgdn scroll · esc back${scrolled}`), width),
		];
	}

	handleInput(data: string): void {
		if (this.disposed) return;
		const page = Math.max(1, this.options.terminalRows() - CHROME_ROWS - renderWorkspaceDetails(this.workspace).length - 1);
		if (matchesKey(data, "pageUp")) this.scrollOffset += page;
		else if (matchesKey(data, "pageDown")) this.scrollOffset = Math.max(0, this.scrollOffset - page);
		else if (matchesKey(data, "ctrl+c")) this.options.onInterrupt();
		else this.input.handleInput(data);
	}

	invalidate(): void {
		this.input.invalidate();
	}
}
