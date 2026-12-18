/** Tool grouping, sentence rendering and chat reordering; all ownership is explicit. */
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { buildBashCommandPresentation } from "../bash/command.ts";
import { isSkillReadArgs } from "../tools/call-label.ts";
import {
	alignTrailingMarkedLine, branchGlyph, brightenAnsi, clampLineWidth, CLIP_MARK, copySkip, isBlankLine,
	shortPath, stripAnsi, TRAILING_MARK, TRANSPARENT_RESET, truncateToWidth, visibleWidth, WRAP_MARK, type BranchPalette,
} from "../render/text.ts";
import { formatElapsedSeconds, paintStatusDot, STATUS_ERROR_ANSI, STATUS_RUNNING_ANSI, STATUS_SUCCESS_ANSI, toolOutputDetailHint, type DetailHintOptions, type ToolRenderState } from "../render/tool-text.ts";
import type { ToolBackgroundMode } from "../preferences.ts";

export const TOOL_GROUP_MARKER = Symbol.for("pi.tachikoma.toolGroup");
/** Private host adapters can brand a Spacer/empty separator without relying on a class from an old reload. */
export const TOOL_SEPARATOR_MARKER = Symbol.for("pi.tachikoma.toolSeparator");
export type ToolStatus = "pending" | "success" | "error" | "cancelled";
export interface GroupToolResult {
	isError?: boolean;
	cancelled?: boolean;
	content?: readonly unknown[];
	details?: unknown;
}
export interface GroupTool extends Component {
	toolName: string;
	toolCallId: string;
	args?: Readonly<Record<string, unknown>>;
	argsComplete?: boolean;
	executionStarted?: boolean;
	isPartial?: boolean;
	result?: GroupToolResult;
	expanded?: boolean;
	setExpanded?: (expanded: boolean) => void;
	state?: ToolRenderState;
	rendererState?: ToolRenderState;
	callRendererComponent?: unknown;
	ui?: { requestRender?: () => void };
}
export interface GroupContainer { children: Component[]; }
export interface GroupPalette extends BranchPalette {
	readonly successAnsi?: string;
	readonly pendingAnsi?: string;
	readonly hoverAnsi?: string;
}
const DEFAULT_PALETTE: GroupPalette = {
	branchAnsi: "\x1b[90m", dimAnsi: "\x1b[90m", errorAnsi: STATUS_ERROR_ANSI, successAnsi: STATUS_SUCCESS_ANSI, pendingAnsi: "\x1b[90m", hoverAnsi: "\x1b[1m",
};
export interface GroupRenderSnapshot extends DetailHintOptions {
	nowMs?: number;
	workInFlight?: boolean;
	palette?: GroupPalette;
	paletteRevision?: string | number;
	toolBackground?: ToolBackgroundMode;
	blinkOn?: boolean;
	blinkPhaseIndex?: number;
	cwd?: string;
	home?: string;
}
/** The host owns hover, click-reveal and row-cache callbacks. Grouping imports none of those modules. */
export interface GroupHostCallbacks {
	setToolHover?: (tool: GroupTool, hovered: boolean) => boolean | void;
	clearToolRenderCache?: (tool: GroupTool) => void;
	clearHoveredClickTarget?: (owner: object) => void;
	claimClickHover?: (owner: object, clear: () => void) => void;
	releaseClickHover?: (owner: object) => void;
	beforeToggle?: (group: ToolGroupComponent, expanded: boolean, event?: TuiMouseEvent) => void;
	requestRender?: (component: Component) => void;
}
export interface GroupComponentOptions {
	now?: () => number;
	snapshot?: () => GroupRenderSnapshot;
	onMembershipChange?: (group: ToolGroupComponent, active: boolean) => void;
	onToolParentChange?: (tool: GroupTool, parent: GroupContainer | ToolGroupComponent | undefined) => void;
}

function record(value: unknown): value is Record<PropertyKey, unknown> { return !!value && typeof value === "object"; }
function nameOf(tool: Pick<GroupTool, "toolName">): string { return tool.toolName || "tool"; }
function agentFamily(name: string): boolean { return ["Agent", "Agents", "get_subagent_result", "steer_subagent"].includes(name); }
function displayName(name: string): string {
	const directName = /^mcp__(.+?)__(.+)$/.exec(name)?.[2] ?? name;
	return directName.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").split(/\s+/)
		.filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}
function widthOf(width: number): number { return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0; }
export function isToolGroupComponent(value: unknown): value is ToolGroupComponent {
	return record(value) && value[TOOL_GROUP_MARKER] === true && typeof value.getTools === "function"
		&& typeof value.releaseTools === "function" && typeof value.render === "function" && typeof value.invalidate === "function";
}
export function getToolStatusForGroup(tool: GroupTool, snapshot: GroupRenderSnapshot = {}): ToolStatus {
	const explicit = tool.state?._toolStatus ?? tool.rendererState?._toolStatus;
	const details = record(tool.result?.details) ? tool.result.details : undefined;
	const detailStatus = details?.status;
	if (tool.result?.cancelled === true || [explicit, detailStatus].some((status) => ["cancelled", "canceled", "stopped"].includes(String(status)))) return "cancelled";
	if (tool.result?.isError || [explicit, detailStatus].some((status) => ["error", "failed", "aborted"].includes(String(status)))) return "error";
	if (tool.result && tool.isPartial !== true) return "success";
	if (tool.isPartial === true && tool.executionStarted === true && snapshot.workInFlight === true) return "pending";
	// Interrupted historical rows are static, even if Pi reconstructed them with isPartial=true.
	return "success";
}
export function countToolStatuses(tools: readonly GroupTool[], snapshot: GroupRenderSnapshot = {}): Record<ToolStatus, number> {
	const counts = { pending: 0, success: 0, error: 0, cancelled: 0 };
	for (const tool of tools) counts[getToolStatusForGroup(tool, snapshot)]++;
	return counts;
}
export function formatToolGroupCounts(tools: readonly GroupTool[], snapshot: GroupRenderSnapshot = {}): string {
	const counts = countToolStatuses(tools, snapshot);
	const palette = snapshot.palette ?? DEFAULT_PALETTE;
	const parts: string[] = [];
	for (const status of ["pending", "success", "error", "cancelled"] as const) {
		const count = counts[status];
		if (!count) continue;
		const color = status === "success" ? palette.successAnsi : status === "error" ? palette.errorAnsi : status === "pending" ? palette.pendingAnsi : palette.dimAnsi;
		parts.push(`${color ?? ""}${count}${TRANSPARENT_RESET} ${status === "success" ? "done" : status === "error" ? "failed" : status === "pending" ? "running" : "cancelled"}`);
	}
	return parts.join(`${TRANSPARENT_RESET} · `);
}
function groupedName(tools: readonly GroupTool[]): string | undefined {
	return tools.length && tools.every((tool) => nameOf(tool) === nameOf(tools[0])) ? nameOf(tools[0]) : undefined;
}
export function getToolGroupLabel(tools: readonly GroupTool[]): string {
	const name = groupedName(tools);
	return name ? displayName(name) : "Multiple Tools";
}
export function getToolGroupOverallStatus(tools: readonly GroupTool[], snapshot: GroupRenderSnapshot = {}): ToolStatus {
	const counts = countToolStatuses(tools, snapshot);
	return counts.error ? "error" : counts.pending ? "pending" : counts.cancelled ? "cancelled" : "success";
}
const GROUP_VERBS: Readonly<Record<string, readonly [string, string, string, string]>> = {
	read: ["read", "reading", "file", "files"], bash: ["ran", "running", "shell command", "shell commands"],
	grep: ["searched", "searching", "pattern", "patterns"], find: ["searched", "searching", "pattern", "patterns"],
	ls: ["listed", "listing", "directory", "directories"], Agent: ["launched", "launching", "agent", "agents"],
};
export function groupSentence(tools: readonly GroupTool[], running: boolean): string {
	const counts = new Map<string, number>();
	const called = new Map<string, number>();
	for (const tool of tools) {
		const name = nameOf(tool);
		if (GROUP_VERBS[name]) { const key = name === "find" ? "grep" : name; counts.set(key, (counts.get(key) ?? 0) + 1); }
		else { if (!counts.has("call")) counts.set("call", 0); const label = displayName(name); called.set(label, (called.get(label) ?? 0) + 1); }
	}
	const text = [...counts].map(([key, count]) => {
		if (key === "call") return `${running ? "calling" : "called"} ${[...called].map(([label, n]) => n > 1 ? `${label} ×${n}` : label).join(", ")}`;
		const [done, active, one, many] = GROUP_VERBS[key];
		return `${running ? active : done} ${count} ${count === 1 ? one : many}`;
	}).join(", ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}
function trimAnsiLeft(text: string, count = Infinity): string {
	let current = text;
	for (let index = 0; index < count; index++) {
		const next = current.replace(/^((?:\x1b\[[0-9;]*m)*)[ \t]/, "$1");
		if (next === current) return current;
		current = next;
	}
	return current;
}
function stripLeadingToolStatus(line: string): string {
	return line.replace(/^((?:\x1b\[[0-9;]*m|[ \t]|[├└│─])*)(?:\x1b\[[0-9;]*m)*(?:[●○◌✓✔✗✘■⬤•·]| )(?:\x1b\[[0-9;]*m)*\s+/, "$1");
}
function removeGroupedToolPrefix(line: string, label?: string): string {
	let content = trimAnsiLeft(stripLeadingToolStatus(line));
	if (label) {
		const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		content = content.replace(new RegExp(`^((?:\\x1b\\[[0-9;]*m)*)${escaped}((?:\\x1b\\[[0-9;]*m)*)\\s+`), "$1$2");
	}
	return trimAnsiLeft(content);
}
function summarize(value: string, limit: number): string { return truncateToWidth(value.replace(/\s+/g, " ").trim(), limit, "…", false); }
function argSummary(tool: GroupTool, snapshot: GroupRenderSnapshot): string {
	const args = tool.args ?? {};
	const name = nameOf(tool);
	if (name === "read") {
		const path = typeof args.path === "string" ? shortPath(snapshot.cwd ?? "", args.path, snapshot.home) : "";
		const range = [args.offset ? `offset=${args.offset}` : "", args.limit ? `limit=${args.limit}` : ""].filter(Boolean);
		return `${path}${range.length ? ` (${range.join(", ")})` : ""}`;
	}
	if (name === "bash") return buildBashCommandPresentation(typeof args.command === "string" ? args.command : "").headline;
	if (name === "grep" || name === "find") return `"${summarize(String(args.pattern ?? ""), 40)}"${args.path ? ` in ${args.path}` : ""}`;
	if (name === "ls") return shortPath(snapshot.cwd ?? "", String(args.path ?? "."), snapshot.home);
	for (const key of ["path", "file_path", "url", "query", "name", "subject", "tool", "description", "prompt"]) if (typeof args[key] === "string" && args[key]) return summarize(args[key], 72);
	const first = Object.values(args).find((value) => typeof value === "string" && value.trim());
	return typeof first === "string" ? summarize(first, 72) : "";
}
function callLine(tool: GroupTool, snapshot: GroupRenderSnapshot): string {
	const renderer = tool.callRendererComponent;
	const value = record(renderer) ? (typeof renderer.getText === "function" ? renderer.getText() : renderer.value) : undefined;
	if (typeof value === "string" && value.trim()) return (value.split("\n").find((line) => stripAnsi(line).trim()) ?? value).replaceAll(WRAP_MARK, "").replaceAll(CLIP_MARK, "");
	const summary = argSummary(tool, snapshot);
	return `${displayName(nameOf(tool))}${summary ? ` ${summary}` : ""}`;
}
export function getCompactToolLine(tool: GroupTool, width: number, label?: string, showTrailing = true, snapshot: GroupRenderSnapshot = {}): string {
	let content = removeGroupedToolPrefix(callLine(tool, snapshot), label);
	if (!showTrailing) content = content.split(TRAILING_MARK, 1)[0] ?? content;
	return alignTrailingMarkedLine(content || nameOf(tool), width);
}
export interface CollapsedToolEntry { tools: readonly GroupTool[]; name: string; subject: string; }
export function getCollapsedToolEntryLine(entry: CollapsedToolEntry, width: number, label?: string, snapshot: GroupRenderSnapshot = {}): string {
	if (entry.tools.length === 1) return getCompactToolLine(entry.tools[0], width, label, true, snapshot);
	const counts = countToolStatuses(entry.tools, snapshot);
	const palette = snapshot.palette ?? DEFAULT_PALETTE;
	const attention = counts.pending || counts.error || counts.cancelled ? ` · ${formatToolGroupCounts(entry.tools, snapshot)}` : "";
	const suffix = ` ${palette.dimAnsi ?? ""}×${entry.tools.length}${TRANSPARENT_RESET}${attention}`;
	const first = getCompactToolLine(entry.tools[0], Math.max(0, widthOf(width) - visibleWidth(suffix)), label, false, snapshot);
	const shared = entry.name === "read" ? first.replace(/\s+(?:\x1b\[[0-9;]*m)*\((?:offset|limit)=\d+(?:,\s*(?:offset|limit)=\d+)*\)(?=(?:\x1b\[[0-9;]*m)*$)/, "") : first;
	return clampLineWidth(`${shared}${suffix}`, width);
}
function isImageLine(line: string): boolean { return line.includes("\x1b_G") || line.includes("\x1b]1337;File="); }
function chromeOnly(line: string): boolean { const plain = stripAnsi(line).trim(); return !plain || /^[─━╭╮╰╯┌┐└┘│├┤┬┴┼\s]+$/.test(plain); }
export function getExpandedToolGroupLines(tool: GroupTool, width: number, label?: string): string[] {
	const rendered = tool.render(widthOf(width)).filter((line) => isImageLine(line) || !chromeOnly(line));
	const childPad = Math.max(0, (/^[ ●•·]*/.exec(stripAnsi(rendered[0] ?? ""))?.[0].length ?? 0) - 2);
	const lines = rendered.map((line, index) => isImageLine(line) ? line : index === 0 ? removeGroupedToolPrefix(line, label) : trimAnsiLeft(line, childPad));
	return lines.length ? lines : [nameOf(tool)];
}
function statusLight(status: ToolStatus, snapshot: GroupRenderSnapshot, breathe = false): string {
	const palette = snapshot.palette ?? DEFAULT_PALETTE;
	if (status === "pending") {
		if (breathe) {
			const glyphs = ["●", "•", "·", " ", "·", "•"];
			const index = snapshot.blinkPhaseIndex ?? 0;
			const glyph = glyphs[((Math.floor(index) % glyphs.length) + glyphs.length) % glyphs.length];
			return glyph === " " ? " " : `${STATUS_RUNNING_ANSI}${glyph === "●" ? "\x1b[1m" : ""}${glyph}${TRANSPARENT_RESET}`;
		}
		return snapshot.blinkOn === false ? " " : paintStatusDot(STATUS_RUNNING_ANSI);
	}
	return paintStatusDot(status === "error" ? palette.errorAnsi ?? STATUS_ERROR_ANSI : status === "cancelled" ? palette.dimAnsi ?? "\x1b[90m" : palette.successAnsi ?? STATUS_SUCCESS_ANSI);
}
function branchStatusGlyph(status: ToolStatus, snapshot: GroupRenderSnapshot, breathe = false): string {
	if (status === "pending") return statusLight(status, snapshot, breathe);
	const palette = snapshot.palette ?? DEFAULT_PALETTE;
	if (status === "error") return `${palette.errorAnsi ?? STATUS_ERROR_ANSI}✗${TRANSPARENT_RESET}`;
	if (status === "cancelled") return `${palette.dimAnsi ?? "\x1b[90m"}○${TRANSPARENT_RESET}`;
	return `${palette.successAnsi ?? STATUS_SUCCESS_ANSI}✔${TRANSPARENT_RESET}`;
}
export interface BranchedToolOptions extends GroupRenderSnapshot { agentBreathe?: boolean; }
export function formatBranchedToolLines(lines: readonly string[], index: number, total: number, width: number, status: ToolStatus, options: BranchedToolOptions = {}): string[] {
	const content = lines.filter((line) => isImageLine(line) || !isBlankLine(line));
	const safeContent = content.length ? content : [""];
	const palette = options.palette ?? DEFAULT_PALETTE;
	const last = index === total - 1;
	return safeContent.map((line, lineIndex) => {
		if (isImageLine(line)) return line;
		const prefix = lineIndex === 0 ? `   ${branchGlyph(last ? "└" : "├", palette)} ${branchStatusGlyph(status, options, options.agentBreathe)} ` : last ? "     " : `   ${branchGlyph("│", palette)} `;
		return clampLineWidth(`${copySkip(prefix)}${lineIndex === 0 ? removeGroupedToolPrefix(line) : line}`, width);
	});
}
function repeatedSubject(tools: readonly GroupTool[], name: string | undefined, snapshot: GroupRenderSnapshot): string {
	if (!name || !tools.length) return "";
	if (name === "read") {
		const paths = tools.map((tool) => String(tool.args?.path ?? ""));
		if (paths[0] && paths.every((path) => path === paths[0])) return shortPath(snapshot.cwd ?? "", paths[0], snapshot.home);
	}
	const summaries = tools.map((tool) => argSummary(tool, snapshot));
	return summaries[0] && summaries.every((summary) => summary === summaries[0]) ? summaries[0] : "";
}
interface ToolSnapshot {
	tool: GroupTool; result: unknown; args: unknown; argValues: readonly [string, unknown][]; flags: string;
	content: unknown; blocks: { block: unknown; text: unknown }[]; callText: unknown; generation: unknown;
}
function toolSnapshot(tool: GroupTool): ToolSnapshot {
	const renderer = tool.callRendererComponent;
	const content = tool.result?.content;
	return {
		tool, result: tool.result, args: tool.args, argValues: Object.entries(tool.args ?? {}),
		flags: `${tool.expanded}:${tool.isPartial}:${tool.executionStarted}:${tool.argsComplete}:${tool.result?.isError}:${tool.result?.cancelled}:${tool.state?._toolStatus ?? tool.rendererState?._toolStatus}`,
		content, blocks: Array.isArray(content) ? content.map((block: unknown) => ({ block, text: record(block) ? block.text : undefined })) : [],
		callText: record(renderer) ? (typeof renderer.getText === "function" ? renderer.getText() : renderer.value) : undefined,
		generation: tool.state?.generation ?? tool.rendererState?.generation,
	};
}
function sameToolSnapshot(first: ToolSnapshot, next: ToolSnapshot): boolean {
	return first.tool === next.tool && first.result === next.result && first.args === next.args && first.flags === next.flags && first.content === next.content
		&& first.callText === next.callText && first.generation === next.generation && first.argValues.length === next.argValues.length
		&& first.argValues.every(([key, value], index) => key === next.argValues[index][0] && value === next.argValues[index][1])
		&& first.blocks.length === next.blocks.length && first.blocks.every((block, index) => block.block === next.blocks[index].block && block.text === next.blocks[index].text);
}
interface MouseLayoutEntry { top: number; height: number; title: number; }

export class ToolGroupComponent implements Component {
	readonly [TOOL_GROUP_MARKER] = true;
	expanded = false;
	private members: GroupTool[] = [];
	private host: GroupHostCallbacks;
	private options: GroupComponentOptions;
	private parent?: GroupContainer;
	private cachedWidth?: number;
	private cachedKey?: string;
	private cachedTools?: ToolSnapshot[];
	private cachedLines?: readonly string[];
	private renderedPaletteKey?: string;
	private mouseLayout: MouseLayoutEntry[] = [];
	private layoutWidth = 0;
	private layoutHeight = 0;
	private hoveredTop: number | undefined;
	private runStartedAt?: number;
	private disposed = false;

	constructor(host: GroupHostCallbacks = {}, options: GroupComponentOptions = {}) {
		this.host = { ...host };
		this.options = { ...options };
	}
	get tools(): readonly GroupTool[] { return this.members; }
	getTools(): readonly GroupTool[] { return this.members; }
	getParent(): GroupContainer | undefined { return this.parent; }
	setParent(parent: GroupContainer | undefined): void { this.parent = parent; }
	private snapshot(): GroupRenderSnapshot {
		const snapshot = this.options.snapshot?.() ?? {};
		return { ...snapshot, nowMs: snapshot.nowMs ?? this.options.now?.() ?? Date.now() };
	}
	addTool(tool: GroupTool): void {
		if (this.disposed || this.members.includes(tool)) return;
		this.members.push(tool);
		const changed = this.host.setToolHover?.(tool, false);
		if (changed === true) this.host.clearToolRenderCache?.(tool);
		this.host.clearHoveredClickTarget?.(tool);
		this.options.onToolParentChange?.(tool, this);
		this.options.onMembershipChange?.(this, true);
		const snapshot = this.snapshot();
		if (getToolStatusForGroup(tool, snapshot) === "pending") this.runStartedAt ??= snapshot.nowMs;
		this.invalidate();
	}
	releaseTools(): GroupTool[] {
		const tools = this.members;
		this.members = [];
		for (const tool of tools) this.options.onToolParentChange?.(tool, this.parent);
		this.options.onMembershipChange?.(this, false);
		this.host.releaseClickHover?.(this);
		this.hoveredTop = undefined;
		this.mouseLayout = [];
		this.layoutHeight = 0;
		this.runStartedAt = undefined;
		this.invalidate();
		return tools;
	}
	setExpanded(expanded: boolean): void {
		if (this.disposed || this.expanded === expanded && this.members.every((tool) => tool.expanded === expanded)) return;
		this.expanded = expanded;
		for (const tool of this.members) tool.setExpanded?.(expanded);
		this.invalidate();
	}
	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedKey = undefined;
		this.cachedTools = undefined;
		this.cachedLines = undefined;
	}
	private requestRender(): void {
		if (this.disposed) return;
		if (this.host.requestRender) this.host.requestRender(this);
		else this.members.find((tool) => tool.ui?.requestRender)?.ui?.requestRender?.();
	}
	private clearHover(): void {
		if (this.disposed || this.hoveredTop === undefined) return;
		this.hoveredTop = undefined;
		this.requestRender();
	}
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (this.disposed) return undefined;
		const inBounds = event.x >= 0 && event.x < this.layoutWidth && event.y >= 0 && event.y < this.layoutHeight;
		const target = inBounds ? this.mouseLayout.find(entry => event.y >= entry.top && event.y < entry.top + entry.height) : undefined;
		if (event.type === "move") {
			if (target) this.host.claimClickHover?.(this, () => this.clearHover());
			if (this.hoveredTop === target?.top) return undefined;
			this.hoveredTop = target?.top;
			return { handled: true, render: true };
		}
		if (event.type !== "click" || event.button !== "left" || (event.clickCount ?? 1) !== 1 || !target) return undefined;
		const togglable = this.members.filter((tool) => typeof tool.setExpanded === "function");
		if (!togglable.length) return undefined;
		const expanded = !togglable.some((tool) => tool.expanded === true);
		this.host.beforeToggle?.(this, expanded, event);
		this.setExpanded(expanded);
		this.requestRender();
		return { handled: true, render: true };
	}
	private withHover(lines: readonly string[]): readonly string[] {
		if (this.hoveredTop === undefined) return lines;
		const target = this.mouseLayout.find(entry => entry.top === this.hoveredTop);
		if (!target || target.title >= lines.length) return lines;
		const copy = [...lines];
		copy[target.title] = copy[target.title].replace(/\x1b\[38;2;\d+;\d+;\d+m/g, brightenAnsi);
		return copy;
	}
	render(width: number): readonly string[] {
		const safeWidth = widthOf(width);
		if (this.disposed || !this.members.length || !safeWidth) {
			this.mouseLayout = [];
			this.layoutWidth = safeWidth;
			this.layoutHeight = 0;
			this.invalidate();
			return [];
		}
		const snapshot = this.snapshot();
		const palette = snapshot.palette ?? DEFAULT_PALETTE;
		const paletteKey = JSON.stringify([snapshot.paletteRevision, snapshot.toolBackground, palette.branchAnsi, palette.dimAnsi, palette.errorAnsi, palette.successAnsi]);
		if (this.renderedPaletteKey !== paletteKey) {
			const changed = this.renderedPaletteKey !== undefined;
			// Record before invoking children: their host invalidation may re-enter this group.
			this.renderedPaletteKey = paletteKey;
			if (changed) for (const tool of this.members) tool.invalidate();
			this.invalidate();
		}
		const counts = countToolStatuses(this.members, snapshot);
		const running = counts.pending > 0;
		const cacheKey = JSON.stringify([snapshot.paletteRevision, snapshot.toolBackground, snapshot.extraToolOutputExpanded,
			snapshot.expandKey, snapshot.detailKey, snapshot.cwd, snapshot.home, palette.branchAnsi, palette.dimAnsi, palette.errorAnsi, palette.successAnsi, this.expanded, counts]);
		// Expanded images belong to Pi's image renderer: width, capability and showImages may change
		// without a new result. Do not retain terminal graphics commands in the group's text cache.
		const cacheable = !running && !(this.expanded && this.members.some(tool =>
			tool.result?.content?.some(block => record(block) && block.type === "image")));
		const tools = cacheable ? this.members.map(toolSnapshot) : undefined;
		if (tools && this.cachedLines && this.cachedWidth === safeWidth && this.cachedKey === cacheKey && this.cachedTools?.length === tools.length
			&& this.cachedTools.every((tool, index) => sameToolSnapshot(tool, tools[index]))) return this.withHover(this.cachedLines);
		const overall = getToolGroupOverallStatus(this.members, snapshot);
		const pending = this.members.filter((tool) => getToolStatusForGroup(tool, snapshot) === "pending");
		const light = statusLight(overall, snapshot, pending.length > 0 && pending.every((tool) => agentFamily(nameOf(tool))));
		if (running) this.runStartedAt ??= snapshot.nowMs;
		else this.runStartedAt = undefined;
		const sameName = groupedName(this.members);
		const subject = this.expanded ? "" : repeatedSubject(this.members, sameName, snapshot);
		const lines: string[] = [];
		this.mouseLayout = [];
		const recordLines = (row: readonly string[], titleOffset = 0): void => {
			this.mouseLayout.push({ top: lines.length, title: lines.length + titleOffset, height: row.length }); lines.push(...row);
		};
		const detailHint = (expanded: boolean): string => {
			const raw = toolOutputDetailHint(undefined, expanded, true, snapshot);
			return palette.dimAnsi ? ` ${palette.dimAnsi}${raw.trimStart()}${TRANSPARENT_RESET}` : raw;
		};
		if (!this.expanded && sameName && subject) {
			const entryLine = getCollapsedToolEntryLine({ tools: this.members, name: sameName, subject }, Math.max(0, safeWidth - 3), undefined, snapshot);
			recordLines([" ".repeat(safeWidth), clampLineWidth(`${copySkip(` ${light} `)}${entryLine}${detailHint(false)}`, safeWidth)], 1);
		} else {
			const elapsed = running && this.runStartedAt !== undefined ? ` ${palette.dimAnsi ?? ""}· ${formatElapsedSeconds((snapshot.nowMs ?? 0) - this.runStartedAt)}${TRANSPARENT_RESET}` : "";
			const failed = counts.error ? ` ${palette.errorAnsi ?? ""}· ${counts.error} failed${TRANSPARENT_RESET}` : "";
			const cancelled = counts.cancelled ? ` ${palette.dimAnsi ?? ""}· ${counts.cancelled} cancelled${TRANSPARENT_RESET}` : "";
			const summary = `${copySkip(` ${light} `)}${groupSentence(this.members, running)}${running ? "…" : ""}${elapsed}${failed}${cancelled}${detailHint(this.expanded)}`;
			const header = [" ".repeat(safeWidth), clampLineWidth(summary, safeWidth)];
			if (running && !this.expanded && pending.length) {
				const activeLine = stripAnsi(getCompactToolLine(pending[pending.length - 1], Math.max(0, safeWidth - 5), undefined, false, snapshot)).trim().replace(/\s+\(\d+ lines?\)$/, "");
				header.push(clampLineWidth(`${copySkip(`   ${branchGlyph("└", palette)} `)}${palette.dimAnsi ?? ""}${activeLine}${TRANSPARENT_RESET}`, safeWidth));
			}
			recordLines(header, 1);
			if (this.expanded) for (let index = 0; index < this.members.length; index++) {
				const tool = this.members[index];
				recordLines(formatBranchedToolLines(getExpandedToolGroupLines(tool, Math.max(0, safeWidth - 7), sameName ? getToolGroupLabel(this.members) : undefined), index, this.members.length, safeWidth, getToolStatusForGroup(tool, snapshot), { ...snapshot, agentBreathe: agentFamily(nameOf(tool)) }));
			}
		}
		this.layoutWidth = safeWidth;
		this.layoutHeight = lines.length;
		if (tools) { this.cachedWidth = safeWidth; this.cachedKey = cacheKey; this.cachedTools = tools; this.cachedLines = lines; }
		else this.invalidate();
		return this.withHover(lines);
	}
	dispose(): void {
		if (this.disposed) return;
		this.releaseTools();
		this.disposed = true;
		this.parent = undefined;
		this.host = {};
		this.options = {};
		this.mouseLayout = [];
		this.renderedPaletteKey = undefined;
		this.invalidate();
	}
}

export interface GroupManagerOptions extends Pick<GroupComponentOptions, "now" | "snapshot"> {
	enabled?: () => boolean;
	excludedTools?: ReadonlySet<string>;
	/** Host policy, e.g. do not replace a package-owned conversation card with a compact group. */
	ownsCard?: (name: string) => boolean;
	isIgnorableSeparator?: (component: Component) => boolean;
	afterGroup?: (parent: GroupContainer) => void;
}
function defaultIgnorableSeparator(component: Component): boolean {
	if (!record(component)) return false;
	if (component[TOOL_SEPARATOR_MARKER] === true) return true;
	const contentContainer = component.contentContainer;
	const message = component.lastMessage;
	return record(message) && message.role === "assistant" && record(contentContainer) && Array.isArray(contentContainer.children)
		&& contentContainer.children.every((child: unknown) => record(child) && child[TOOL_SEPARATOR_MARKER] === true);
}
/** Owns group membership, parent indexing and reorder callbacks for one root TUI. */
export class GroupManager {
	readonly activeGroups = new Set<ToolGroupComponent>();
	private parents = new WeakMap<Component, GroupContainer | ToolGroupComponent>();
	private host: GroupHostCallbacks;
	private options: GroupManagerOptions;
	private disposed = false;
	constructor(host: GroupHostCallbacks = {}, options: GroupManagerOptions = {}) { this.host = { ...host }; this.options = { ...options }; }
	isGroupableTool(component: unknown, excludedTools: ReadonlySet<string> = this.options.excludedTools ?? new Set()): component is GroupTool {
		if (this.disposed || !record(component) || isToolGroupComponent(component) || typeof component.toolName !== "string"
			|| typeof component.toolCallId !== "string" || typeof component.render !== "function" || typeof component.invalidate !== "function") return false;
		const tool = component as unknown as GroupTool;
		if (nameOf(tool) === "read" && isSkillReadArgs(tool.args)) return false;
		return !["bash", "codemode", "Workflow", "edit", "write", "apply_patch"].includes(nameOf(tool)) && !excludedTools.has(nameOf(tool))
			&& !this.options.ownsCard?.(nameOf(tool));
	}
	setParent(component: Component, parent: GroupContainer | ToolGroupComponent | undefined): void {
		if (parent) this.parents.set(component, parent); else this.parents.delete(component);
		if (isToolGroupComponent(component)) component.setParent(parent && !isToolGroupComponent(parent) ? parent : undefined);
	}
	getParent(component: Component): GroupContainer | ToolGroupComponent | undefined { return this.parents.get(component) ?? (isToolGroupComponent(component) ? component.getParent() : undefined); }
	private ignorable(component: Component): boolean { return (this.options.isIgnorableSeparator ?? defaultIgnorableSeparator)(component); }
	private previous(children: readonly Component[], start: number): { child: Component; index: number } | undefined {
		for (let index = start; index >= 0; index--) if (!this.ignorable(children[index])) return { child: children[index], index };
		return undefined;
	}
	private createGroup(parent: GroupContainer, tools: readonly GroupTool[], expanded: boolean): ToolGroupComponent {
		const group = new ToolGroupComponent(this.host, {
			now: this.options.now, snapshot: this.options.snapshot,
			onMembershipChange: (owner, active) => { if (active) this.activeGroups.add(owner); else this.activeGroups.delete(owner); },
			onToolParentChange: (tool, owner) => this.setParent(tool, owner),
		});
		this.setParent(group, parent);
		group.expanded = expanded;
		for (const tool of tools) group.addTool(tool);
		return group;
	}
	maybeGroupToolComponent(parent: GroupContainer, component: Component): ToolGroupComponent | undefined {
		if (this.disposed || this.options.enabled?.() === false || !this.isGroupableTool(component) || isToolGroupComponent(parent)) return undefined;
		const children = parent.children;
		this.setParent(component, parent);
		const index = children.indexOf(component);
		if (index <= 0) return undefined;
		const previous = this.previous(children, index - 1);
		if (!previous) return undefined;
		let group: ToolGroupComponent;
		if (isToolGroupComponent(previous.child)) {
			group = previous.child;
			group.expanded ||= component.expanded === true;
			group.addTool(component);
			this.setParent(component, group);
			this.activeGroups.add(group);
		} else if (this.isGroupableTool(previous.child)) {
			group = this.createGroup(parent, [previous.child, component], previous.child.expanded === true || component.expanded === true);
			children[previous.index] = group;
		} else return undefined;
		children.splice(index, 1);
		this.options.afterGroup?.(parent);
		return group;
	}
	ungroupActiveToolGroups(): void {
		for (const group of [...this.activeGroups]) {
			const parent = this.getParent(group);
			const index = parent && !isToolGroupComponent(parent) ? parent.children.indexOf(group) : -1;
			const tools = group.releaseTools();
			if (parent && !isToolGroupComponent(parent) && index >= 0) {
				for (const tool of tools) this.setParent(tool, parent);
				parent.children.splice(index, 1, ...tools);
			} else for (const tool of tools) this.setParent(tool, undefined);
			this.activeGroups.delete(group);
			this.parents.delete(group);
			group.dispose();
		}
	}
	ejectToolFromGroup(tool: GroupTool): void {
		const group = this.getParent(tool);
		if (!isToolGroupComponent(group)) return;
		const parent = this.getParent(group);
		if (!parent || isToolGroupComponent(parent)) return;
		const index = parent.children.indexOf(group);
		const at = group.getTools().indexOf(tool);
		if (index < 0 || at < 0) return;
		const expanded = group.expanded;
		const tools = group.releaseTools();
		this.activeGroups.delete(group);
		this.parents.delete(group);
		group.dispose();
		const piece = (members: GroupTool[]): Component[] => {
			if (members.length > 1) return [this.createGroup(parent, members, expanded)];
			for (const member of members) this.setParent(member, parent);
			return members;
		};
		this.setParent(tool, parent);
		parent.children.splice(index, 1, ...piece(tools.slice(0, at)), tool, ...piece(tools.slice(at + 1)));
		this.host.requestRender?.(tool);
		if (!this.host.requestRender) tool.ui?.requestRender?.();
	}
	mergeToolRowsAcross(parent: GroupContainer, separator: Component, isIgnorable?: (component: Component) => boolean): ToolGroupComponent | undefined {
		if (this.disposed || this.options.enabled?.() === false) return undefined;
		const children = parent.children;
		const predicate = isIgnorable ?? ((component: Component) => this.ignorable(component));
		const index = children.indexOf(separator);
		if (index < 0 || !predicate(separator)) return undefined;
		let previousIndex = index - 1;
		while (previousIndex >= 0 && predicate(children[previousIndex])) previousIndex--;
		let nextIndex = index + 1;
		while (nextIndex < children.length && predicate(children[nextIndex])) nextIndex++;
		if (previousIndex < 0 || nextIndex >= children.length) return undefined;
		const previous = children[previousIndex];
		const next = children[nextIndex];
		const groupable = (component: Component): component is ToolGroupComponent | GroupTool => isToolGroupComponent(component) || this.isGroupableTool(component);
		if (!groupable(previous) || !groupable(next)) return undefined;
		const incoming = isToolGroupComponent(next) ? next.releaseTools() : [next];
		if (isToolGroupComponent(next)) { this.activeGroups.delete(next); this.parents.delete(next); next.dispose(); }
		const group = isToolGroupComponent(previous) ? previous : this.createGroup(parent, [previous], previous.expanded === true);
		group.expanded ||= incoming.some((tool) => tool.expanded === true);
		for (const tool of incoming) { group.addTool(tool); this.setParent(tool, group); }
		this.activeGroups.add(group);
		children[previousIndex] = group;
		children.splice(nextIndex, 1);
		return group;
	}
	dispose(): void {
		if (this.disposed) return;
		this.ungroupActiveToolGroups();
		this.disposed = true;
		this.activeGroups.clear();
		this.parents = new WeakMap();
		this.host = {};
		this.options = {};
	}
}
