/** Full, read-only conversations. Loading and inspection happen before/after drawing, never inside it. */
import { readFile } from "node:fs/promises";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { WorkflowDialogState } from "./dialog-state.ts";
import type { TranscriptSnapshot, TranscriptSource } from "./transcript-source.ts";
import { sanitizeTranscriptText } from "./transcript-source.ts";
import { transcriptLines } from "../agent/transcript-viewer.ts";

export interface WorkflowConversationData { readonly title: string; readonly lines: readonly string[]; readonly messages?: readonly unknown[]; }
export interface WorkflowConversationInspector {
	getState(): WorkflowDialogState;
	setState(state: WorkflowDialogState): void;
}
export interface WorkflowConversationOptions {
	readonly context: Pick<ExtensionContext, "ui">;
	readonly runId: string;
	readonly agentIndex: number;
	readonly source?: TranscriptSource;
	readonly label?: string;
	readonly active?: boolean;
	readonly inspector?: WorkflowConversationInspector;
	readonly overlay?: { setHidden(hidden: boolean): void };
	readonly notify?: (text: string) => void;
	/** Testable UI boundary; the production launcher opens the read-only Pi component. */
	readonly launch?: (data: WorkflowConversationData) => Promise<void>;
	readonly loadSession?: (path: string) => Promise<string>;
}
export type WorkflowConversationResult = { readonly status: "opened" } | { readonly status: "unavailable" | "error"; readonly message: string };

function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function text(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((part: unknown) => {
		if (!object(part)) return [];
		if (part.type === "text" && typeof part.text === "string") return [part.text];
		if (part.type === "thinking" && typeof part.thinking === "string") return ["Thinking\n" + part.thinking];
		if (part.type === "toolCall") return [`${String(part.name ?? "Tool")} (${String(part.id ?? "")})\n${JSON.stringify(part.arguments ?? {}, null, 2)}`];
		if (part.type === "image") return ["[image]"];
		return [];
	}).join("\n");
}

/** Includes complete message bodies and tool arguments/results, not the inspector's bounded previews. */
export async function loadWorkflowConversation(source: TranscriptSource, snapshot: TranscriptSnapshot, title: string,
	loadSession: (path: string) => Promise<string> = (path) => readFile(path, "utf8")): Promise<WorkflowConversationData> {
	if (snapshot.status !== "ready" || !snapshot.path) throw new Error("No readable conversation is available for this agent.");
	const raw = await loadSession(snapshot.path);
	const lines: string[] = [];
	const messages: unknown[] = [];
	// JSONL's unfinished final line is not a message; it will be read on the next explicit refresh.
	for (const entry of raw.split("\n").slice(0, -1)) {
		let value: unknown;
		try { value = JSON.parse(entry); } catch { continue; }
		if (!object(value)) continue;
		if (value.type === "message" && object(value.message)) {
			const message = value.message;
			messages.push(message);
			const role = String(message.role ?? "Message");
			const heading = role === "toolResult" ? `Tool result: ${String(message.toolName ?? "Tool")} (${String(message.toolCallId ?? "")})${message.isError ? " · error" : ""}` : role;
			lines.push(heading, ...sanitizeTranscriptText(text(message.content)).split("\n"), "");
		} else if ((value.type === "compaction" || value.type === "branch_summary") && typeof value.summary === "string") {
			const summary = sanitizeTranscriptText(value.summary);
			messages.push({ role: "custom", content: `${value.type === "compaction" ? "Compaction summary" : "Branch summary"}\n${summary}` });
			lines.push(value.type === "compaction" ? "Compaction summary" : "Branch summary", ...summary.split("\n"), "");
		}
	}
	if (!lines.length) {
		// A ready source with no conversation is not an empty inspector pretending to be a full transcript.
		throw new Error(source.snapshot().pendingBytes ? "The conversation has not written a complete message yet." : "No conversation messages are available for this agent.");
	}
	return Object.freeze({ title: sanitizeTranscriptText(title), lines: Object.freeze(lines), messages: Object.freeze(messages) });
}

function wrap(lines: readonly string[], width: number): string[] {
	const output: string[] = [];
	for (const original of lines) {
		let line = "", used = 0;
		for (const character of original) {
			const size = visibleWidth(character);
			if (size > width) continue;
			if (used + size > width) { output.push(line); line = ""; used = 0; }
			line += character; used += size;
		}
		output.push(line);
	}
	return output;
}
export interface WorkflowConversationViewerOptions {
	readonly data: WorkflowConversationData;
	readonly theme: Theme;
	readonly terminalRows: () => number;
	readonly onClose: () => void;
	readonly requestRender: () => void;
	readonly refresh?: () => Promise<WorkflowConversationData>;
}
export class WorkflowConversationViewer implements Component {
	private readonly options: WorkflowConversationViewerOptions;
	private data: WorkflowConversationData;
	private scroll = 0;
	private expanded = true;
	private width = 80;
	private timer: ReturnType<typeof setInterval> | undefined;
	private refreshing = false;
	private disposed = false;
	constructor(options: WorkflowConversationViewerOptions) {
		this.options = options; this.data = options.data;
		if (options.refresh) {
			this.timer = setInterval(() => {
				if (this.refreshing || this.disposed) return;
				this.refreshing = true;
				void options.refresh!().then((data) => { if (!this.disposed) { this.data = data; options.requestRender(); } })
					.catch(() => { /* Keep the last readable conversation when its file disappears. */ })
					.finally(() => { this.refreshing = false; });
			}, 1000);
			this.timer.unref?.();
		}
	}
	private bodyRows(): number { return Math.max(1, Math.floor(this.options.terminalRows() * 0.8) - 3); }
	private body(): string[] {
		if (this.data.messages?.length) {
			return transcriptLines(this.data.messages, this.options.theme, Math.max(1, this.width), { expanded: this.expanded });
		}
		return wrap(this.data.lines, Math.max(1, this.width));
	}
	render(width: number): string[] {
		this.width = width;
		const lines = this.body();
		const scroll = Math.max(0, Math.min(this.scroll, lines.length - this.bodyRows()));
		const toggleHint = this.data.messages?.length ? ` · ctrl+o ${this.expanded ? "collapse" : "expand"}` : "";
		return [this.options.theme.fg("accent", `${this.data.title} · Read-only conversation`),
			...lines.slice(scroll, scroll + this.bodyRows()), "", this.options.theme.fg("dim", `↑↓ scroll · PgUp/PgDn · Home/End${toggleHint} · esc/Ctrl+C close`)]
			.map((line) => truncateToWidth(line, Math.max(1, width)));
	}
	handleInput(key: string): void {
		if (matchesKey(key, "escape") || matchesKey(key, "ctrl+c")) { this.options.onClose(); return; }
		if (matchesKey(key, "ctrl+o") && this.data.messages?.length) { this.expanded = !this.expanded; this.options.requestRender(); return; }
		const max = Math.max(0, this.body().length - this.bodyRows());
		if (matchesKey(key, "home")) this.scroll = 0;
		else if (matchesKey(key, "end")) this.scroll = max;
		else if (matchesKey(key, "up") || key === "k") this.scroll = Math.max(0, this.scroll - 1);
		else if (matchesKey(key, "down") || key === "j") this.scroll = Math.min(max, this.scroll + 1);
		else if (matchesKey(key, "pageUp")) this.scroll = Math.max(0, this.scroll - this.bodyRows());
		else if (matchesKey(key, "pageDown")) this.scroll = Math.min(max, this.scroll + this.bodyRows());
		this.options.requestRender();
	}
	invalidate(): void {}
	dispose(): void { this.disposed = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}

/** Hide the inspector during the viewer, and restore the exact phase/index/focus/scroll on any exit. */
export async function openWorkflowAgentConversation(options: WorkflowConversationOptions): Promise<WorkflowConversationResult> {
	const notify = (message: string): void => { (options.notify ?? ((value) => options.context.ui.notify(value, "info")))(message); };
	const unavailable = (message: string): WorkflowConversationResult => { notify(message); return { status: "unavailable", message }; };
	if (!options.source) return unavailable("No readable conversation is available for this agent.");
	let data: WorkflowConversationData;
	try {
		const snapshot = await options.source.refresh();
		if (snapshot.status !== "ready") return unavailable("No readable conversation is available for this agent.");
		data = await loadWorkflowConversation(options.source, snapshot, options.label ?? `Workflow agent ${options.agentIndex}`, options.loadSession);
	} catch (error) { return unavailable(error instanceof Error ? error.message : String(error)); }
	const state = options.inspector ? structuredClone(options.inspector.getState()) : undefined;
	options.overlay?.setHidden(true);
	try {
		if (options.launch) await options.launch(data);
		else await options.context.ui.custom<void>((tui, theme, _keys, done) => new WorkflowConversationViewer({ data, theme,
			terminalRows: () => tui.terminal.rows, onClose: () => done(), requestRender: () => tui.requestRender(),
			...(options.active ? { refresh: async () => loadWorkflowConversation(options.source!, await options.source!.refresh(), data.title, options.loadSession) } : {}) }),
			{ overlay: true, overlayOptions: { anchor: "center", width: "90%", maxHeight: "80%" } });
		return { status: "opened" };
	} catch (error) {
		const message = `Could not open the conversation: ${error instanceof Error ? error.message : String(error)}`;
		notify(message); return { status: "error", message };
	} finally {
		if (state) options.inspector?.setState(state);
		options.overlay?.setHidden(false);
	}
}
