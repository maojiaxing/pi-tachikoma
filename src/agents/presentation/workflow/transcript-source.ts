/** Plain, terminal-safe workflow transcript data. No renderer or runtime dependencies. */
import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import { resolve } from "node:path";

/** JSON values intended for display, not a replacement for the runtime's validated result. */
export type TranscriptValue = null | boolean | number | string | readonly TranscriptValue[] | { readonly [key: string]: TranscriptValue };

export interface TranscriptActivity {
	readonly kind: "text" | "tool";
	readonly head: string;
	/** Bounded expanded preview: assistant text after its heading, or a tool's output. */
	readonly body: readonly string[];
	readonly truncated: boolean;
	readonly toolCallId?: string;
	readonly toolName?: string;
	/** Tool items only. An unmatched call stays unsettled; orphan results have no row. */
	readonly settled?: boolean;
	readonly isError?: boolean;
}

export type TranscriptOutcome =
	| { readonly kind: "text"; readonly text: string; readonly truncated: boolean }
	| { readonly kind: "structured"; readonly value: TranscriptValue; readonly text: string; readonly truncated: boolean };

/** All metadata participates in the cache key, including a hash of the exact file bytes. */
export interface TranscriptVersion {
	readonly identity: string;
	readonly size: number;
	readonly mtimeNs: string;
	readonly ctimeNs: string;
	readonly contentHash: string;
}

export interface TranscriptSnapshot {
	readonly path: string | undefined;
	readonly status: "unloaded" | "ready" | "missing" | "invalid" | "unavailable";
	readonly revision: number;
	readonly version?: TranscriptVersion;
	readonly prompt?: string;
	readonly promptTruncated: boolean;
	readonly outcome?: TranscriptOutcome;
	/** Oldest first, keeping only the most recent maxActivityItems rows. */
	readonly activity: readonly TranscriptActivity[];
	readonly activityCount: number;
	readonly omittedActivityCount: number;
	readonly toolCallCount: number;
	readonly invalidLines: number;
	/** Unterminated bytes, even if they already form a valid JSON record at EOF. */
	readonly pendingBytes: number;
	readonly error?: string;
	/** Work for the last published revision, useful for observing incremental parsing. */
	readonly load?: { readonly mode: "full" | "append" | "metadata"; readonly parsedLines: number; readonly bytesRead: number };
}

export interface TranscriptSource {
	/** The only method that touches the filesystem. Concurrent refreshes are coalesced. */
	refresh(): Promise<TranscriptSnapshot>;
	/** Returns the same deeply immutable object until a refresh publishes a new revision. */
	snapshot(): TranscriptSnapshot;
}

export interface TranscriptSourceOptions {
	readonly chunkSize?: number;
	readonly maxActivityItems?: number;
	readonly maxPreviewLines?: number;
	readonly maxPreviewCharacters?: number;
	readonly maxTextCharacters?: number;
}

interface Limits {
	chunkSize: number;
	maxActivityItems: number;
	maxPreviewLines: number;
	maxPreviewCharacters: number;
	maxTextCharacters: number;
}

interface ToolRecord {
	item: TranscriptActivity;
	order: number;
	/** Raw pairing key, independent of the sanitized display id. */
	id?: string;
	structured?: TranscriptValue;
}
interface ToolResult { body: readonly string[]; truncated: boolean; isError: boolean }
interface State {
	items: TranscriptActivity[];
	calls: Map<string, ToolRecord>;
	orphans: Map<string, ToolResult>;
	prompt?: string;
	promptTruncated: boolean;
	textOutcome?: TranscriptOutcome;
	structuredOutcome?: TranscriptOutcome;
	structuredOrder: number;
	activityCount: number;
	toolCallCount: number;
	invalidLines: number;
	validEntries: number;
}

function emptyState(): State {
	return { items: [], calls: new Map(), orphans: new Map(), promptTruncated: false, structuredOrder: -1,
		activityCount: 0, toolCallCount: 0, invalidLines: 0, validEntries: 0 };
}
function copyState(state: State): State {
	return { ...state, items: [...state.items], calls: new Map(state.calls), orphans: new Map(state.orphans) };
}
function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Strip CSI, OSC (BEL/ST terminated), other escape strings and unsafe C0/C1 controls. */
export function sanitizeTranscriptText(text: string): string {
	return text
		.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b[ -/]*[0-~]/g, "")
		.replace(/\r/g, "").replace(/\t/g, "   ")
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((part: unknown) => record(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n");
}

/** Sanitize JSON recursively, freezing nested arrays/objects as well as display text. */
function displayValue(value: unknown): TranscriptValue {
	if (typeof value === "string") return sanitizeTranscriptText(value);
	if (value === null || typeof value === "boolean" || typeof value === "number") return value;
	if (Array.isArray(value)) return Object.freeze(value.map(displayValue));
	if (record(value)) return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [sanitizeTranscriptText(key), displayValue(item)])));
	return null;
}

const SUMMARY_KEYS = ["command", "pattern", "query", "url", "file_path", "path", "description", "prompt"];
function toolHead(name: string, args: unknown, limit: number): { text: string; truncated: boolean } {
	const values = record(args) ? [...SUMMARY_KEYS.map((key) => args[key]), ...Object.values(args)] : [];
	const subject = values.find((value): value is string => typeof value === "string" && value.trim() !== "");
	const text = subject === undefined ? name : `${name}(${subject})`;
	return boundedText(sanitizeTranscriptText(text).replace(/\s+/g, " ").trim(), limit);
}
function boundedText(text: string, limit: number): { text: string; truncated: boolean } {
	const safe = sanitizeTranscriptText(text);
	return { text: safe.slice(0, limit), truncated: safe.length > limit };
}
function preview(text: string, limits: Limits): { lines: readonly string[]; truncated: boolean } {
	const safe = sanitizeTranscriptText(text).trimEnd();
	const limited = safe.slice(0, limits.maxPreviewCharacters);
	const lines = limited ? limited.split("\n") : [];
	return { lines: Object.freeze(lines.slice(0, limits.maxPreviewLines)),
		truncated: safe.length > limited.length || lines.length > limits.maxPreviewLines };
}

function addItem(state: State, item: TranscriptActivity, limits: Limits): void {
	state.items.push(item);
	state.activityCount++;
	if (state.items.length <= limits.maxActivityItems) return;
	const removed = state.items.shift();
	for (const [id, call] of state.calls) if (call.item === removed) state.calls.delete(id);
}
function settle(state: State, call: ToolRecord, result: ToolResult, limits: Limits): void {
	const item = Object.freeze({ ...call.item, body: result.body, truncated: call.item.truncated || result.truncated, settled: true, isError: result.isError });
	const index = state.items.indexOf(call.item);
	if (index >= 0) state.items[index] = item;
	if (call.id !== undefined) state.calls.set(call.id, { ...call, item });
	if (!result.isError && call.structured !== undefined && call.order >= state.structuredOrder) {
		state.structuredOrder = call.order;
		state.structuredOutcome = Object.freeze({ kind: "structured", value: call.structured,
			...boundedText(JSON.stringify(call.structured, undefined, 2), limits.maxTextCharacters) });
	}
}

/** Returns false for invalid records, true for recognized session metadata/messages. */
function consumeEntry(state: State, entry: unknown, limits: Limits): boolean {
	if (!record(entry) || typeof entry.type !== "string") return false;
	if (entry.type !== "message") { state.validEntries++; return true; }
	const message = entry.message;
	if (!record(message) || typeof message.role !== "string") return false;
	state.validEntries++;
	if (message.role === "user") {
		const text = sanitizeTranscriptText(extractText(message.content)).trim();
		if (state.prompt === undefined && text) {
			const bounded = boundedText(text, limits.maxTextCharacters);
			state.prompt = bounded.text; state.promptTruncated = bounded.truncated;
		}
	} else if (message.role === "toolResult") {
		if (typeof message.toolCallId !== "string") return true;
		const output = preview(extractText(message.content), limits);
		const result: ToolResult = { body: output.lines, truncated: output.truncated, isError: message.isError === true };
		const call = state.calls.get(message.toolCallId);
		if (call) settle(state, call, result, limits);
		else {
			state.orphans.set(message.toolCallId, result);
			if (state.orphans.size > limits.maxActivityItems) state.orphans.delete(state.orphans.keys().next().value!);
		}
	} else if (message.role === "assistant") {
		const parts: unknown[] = typeof message.content === "string" ? [{ type: "text", text: message.content }]
			: Array.isArray(message.content) ? message.content : [];
		for (const part of parts) {
			if (!record(part)) continue;
			if (part.type === "text" && typeof part.text === "string") {
				const text = sanitizeTranscriptText(part.text).trim();
				if (!text) continue;
				const output = preview(text, limits);
				addItem(state, Object.freeze({ kind: "text", head: output.lines[0] ?? "", body: Object.freeze(output.lines.slice(1)), truncated: output.truncated }), limits);
				state.textOutcome = Object.freeze({ kind: "text", ...boundedText(text, limits.maxTextCharacters) });
			} else if (part.type === "toolCall" && typeof part.name === "string") {
				const name = sanitizeTranscriptText(part.name);
				const head = toolHead(part.name, part.arguments, limits.maxPreviewCharacters);
				const item: TranscriptActivity = Object.freeze({ kind: "tool", head: head.text, body: Object.freeze([]), truncated: head.truncated,
					toolName: name, ...(typeof part.id === "string" ? { toolCallId: sanitizeTranscriptText(part.id) } : {}), settled: false, isError: false });
				addItem(state, item, limits);
				state.toolCallCount++;
				const call: ToolRecord = { item, order: state.activityCount, ...(typeof part.id === "string" ? { id: part.id } : {}) };
				if (part.name === "StructuredOutput" && record(part.arguments)) {
					call.structured = displayValue(Object.hasOwn(part.arguments, "value") ? part.arguments.value : part.arguments);
				}
				if (typeof part.id === "string") {
					// Pair using raw ids; only the exported id is sanitized.
					state.calls.set(part.id, call);
					const result = state.orphans.get(part.id);
					if (result) { state.orphans.delete(part.id); settle(state, call, result, limits); }
				}
			}
		}
	}
	return true;
}

/** Keeps raw line fragments, so UTF-8 split across reads/refreshes is never decoded early. */
class LineParser {
	state: State;
	parts: Buffer[];
	pendingBytes: number;
	parsedLines = 0;
	private limits: Limits;
	constructor(state: State, limits: Limits, parts: Buffer[] = [], pendingBytes = 0) {
		this.state = state; this.limits = limits; this.parts = [...parts]; this.pendingBytes = pendingBytes;
	}
	feed(bytes: Buffer): void {
		let start = 0;
		for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
			this.parts.push(bytes.subarray(start, end)); this.pendingBytes += end - start;
			this.parseLine(Buffer.concat(this.parts, this.pendingBytes), this.state, false);
			this.parts = []; this.pendingBytes = 0; start = end + 1;
		}
		if (start < bytes.length) { this.parts.push(bytes.subarray(start)); this.pendingBytes += bytes.length - start; }
	}
	/** EOF records are provisional: an append can complete or invalidate them without duplicating rows. */
	view(): State {
		if (!this.pendingBytes) return this.state;
		const state = copyState(this.state);
		this.parseLine(Buffer.concat(this.parts, this.pendingBytes), state, true);
		return state;
	}
	private parseLine(bytes: Buffer, state: State, provisional: boolean): void {
		let text: string;
		let entry: unknown;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
			if (!text) return;
			entry = JSON.parse(text);
		} catch {
			if (!provisional) { this.parsedLines++; state.invalidLines++; }
			return;
		}
		this.parsedLines++;
		if (!consumeEntry(state, entry, this.limits)) state.invalidLines++;
	}
}

function identity(stats: BigIntStats): string { return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`; }
function signature(stats: BigIntStats): string { return `${identity(stats)}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`; }
function sameVersion(left: TranscriptVersion | undefined, right: TranscriptVersion): boolean {
	return left?.identity === right.identity && left.size === right.size && left.mtimeNs === right.mtimeNs
		&& left.ctimeNs === right.ctimeNs && left.contentHash === right.contentHash;
}

/**
 * One cache per normalized path. refresh() verifies all bytes with bounded reads, including
 * an old prefix before accepting an append. This deliberate O(file size) verification also
 * detects edits with restored timestamps and compaction followed by growth; only new lines
 * are parsed on a true append. snapshot() performs no stat/read/decode/parse work.
 *
 * Activity and output previews are bounded. Results for evicted calls are not displayed;
 * a bounded orphan-result cache also supports out-of-order records. Successful StructuredOutput
 * calls take precedence over assistant prose. Failed/pending calls do not become outcomes.
 */
export class WorkflowTranscriptSource implements TranscriptSource {
	private filePath: string | undefined;
	private limits: Limits;
	private current: TranscriptSnapshot;
	private parser: LineParser | undefined;
	private refreshing: Promise<TranscriptSnapshot> | undefined;

	constructor(filePath: string | undefined, options: TranscriptSourceOptions = {}) {
		this.filePath = filePath ? resolve(filePath) : undefined;
		this.limits = { chunkSize: options.chunkSize ?? 64 * 1024, maxActivityItems: options.maxActivityItems ?? 200,
			maxPreviewLines: options.maxPreviewLines ?? 40, maxPreviewCharacters: options.maxPreviewCharacters ?? 4_000,
			maxTextCharacters: options.maxTextCharacters ?? 16_000 };
		for (const [name, value] of Object.entries(this.limits)) {
			if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer.`);
		}
		this.current = Object.freeze({ path: this.filePath, status: "unloaded", revision: 0, promptTruncated: false,
			activity: Object.freeze([]), activityCount: 0, omittedActivityCount: 0, toolCallCount: 0, invalidLines: 0, pendingBytes: 0 });
	}

	snapshot(): TranscriptSnapshot { return this.current; }
	refresh(): Promise<TranscriptSnapshot> {
		this.refreshing ??= this.load().finally(() => { this.refreshing = undefined; });
		return this.refreshing;
	}

	private fail(status: "missing" | "invalid" | "unavailable", error?: string): TranscriptSnapshot {
		this.parser = undefined;
		if (this.current.status === status && this.current.error === error && !this.current.version) return this.current;
		this.current = Object.freeze({ path: this.filePath, status, revision: this.current.revision + 1, promptTruncated: false,
			activity: Object.freeze([]), activityCount: 0, omittedActivityCount: 0, toolCallCount: 0, invalidLines: 0, pendingBytes: 0,
			...(error ? { error: sanitizeTranscriptText(error) } : {}) });
		return this.current;
	}

	private async read(handle: FileHandle, size: number, prefixSize: number, parser: LineParser): Promise<{ contentHash: string; prefixHash: string; bytesRead: number }> {
		const content = createHash("sha256"); const prefix = createHash("sha256");
		let position = 0;
		while (position < size) {
			const buffer = Buffer.allocUnsafe(Math.min(this.limits.chunkSize, size - position));
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
			if (!bytesRead) throw new Error("Transcript changed while reading.");
			const bytes = buffer.subarray(0, bytesRead);
			content.update(bytes);
			const prefixBytes = Math.max(0, Math.min(bytesRead, prefixSize - position));
			if (prefixBytes) prefix.update(bytes.subarray(0, prefixBytes));
			if (prefixBytes < bytesRead) parser.feed(bytes.subarray(prefixBytes));
			position += bytesRead;
		}
		return { contentHash: content.digest("hex"), prefixHash: prefix.digest("hex"), bytesRead: position };
	}

	private async load(): Promise<TranscriptSnapshot> {
		if (!this.filePath) return this.fail("missing");
		for (let attempt = 0; attempt < 3; attempt++) {
			let handle: FileHandle | undefined;
			try {
				handle = await open(this.filePath, "r");
				const before = await handle.stat({ bigint: true });
				if (!before.isFile()) return this.fail("invalid", "Transcript source is not a regular file.");
				const size = Number(before.size);
				if (!Number.isSafeInteger(size)) return this.fail("invalid", "Transcript source is too large.");
				const old = this.current.version;
				const incremental = this.parser && old && old.identity === identity(before) && size >= old.size;
				let mode: "full" | "append" | "metadata" = incremental ? size === old.size ? "metadata" : "append" : "full";
				let parser = incremental ? new LineParser(copyState(this.parser!.state), this.limits, this.parser!.parts, this.parser!.pendingBytes)
					: new LineParser(emptyState(), this.limits);
				let read = await this.read(handle, size, incremental ? old.size : 0, parser);
				let bytesRead = read.bytesRead;
				if (incremental && read.prefixHash !== old.contentHash) {
					mode = "full"; parser = new LineParser(emptyState(), this.limits);
					read = await this.read(handle, size, 0, parser); bytesRead += read.bytesRead;
				}
				const after = await handle.stat({ bigint: true });
				const atPath = await stat(this.filePath, { bigint: true });
				if (signature(before) !== signature(after) || signature(after) !== signature(atPath)) continue;
				const version: TranscriptVersion = Object.freeze({ identity: identity(after), size,
					mtimeNs: after.mtimeNs.toString(), ctimeNs: after.ctimeNs.toString(), contentHash: read.contentHash });
				if (sameVersion(this.current.version, version)) return this.current;
				const view = parser.view();
				this.parser = parser;
				this.current = Object.freeze({ path: this.filePath, status: view.invalidLines > 0 && view.validEntries === 0 ? "invalid" : "ready",
					revision: this.current.revision + 1, version, prompt: view.prompt, promptTruncated: view.promptTruncated,
					outcome: view.structuredOutcome ?? view.textOutcome, activity: Object.freeze([...view.items]), activityCount: view.activityCount,
					omittedActivityCount: view.activityCount - view.items.length, toolCallCount: view.toolCallCount,
					invalidLines: view.invalidLines, pendingBytes: parser.pendingBytes,
					load: Object.freeze({ mode, parsedLines: parser.parsedLines, bytesRead }) });
				return this.current;
			} catch (error) {
				const code = record(error) ? error.code : undefined;
				if (code === "ENOENT" || code === "ENOTDIR") return this.fail("missing");
				if (attempt === 2) return this.fail("unavailable", error instanceof Error ? error.message : "Transcript cannot be read.");
			} finally { await handle?.close().catch(() => {}); }
		}
		return this.fail("unavailable", "Transcript kept changing during refresh.");
	}
}
