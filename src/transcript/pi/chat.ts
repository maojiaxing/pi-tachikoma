/** Group and decorate only the conversation container mounted by this root interactive session. */
import { homedir } from "node:os";
import type { Component } from "@earendil-works/pi-tui";
import { GroupManager, isToolGroupComponent, type GroupTool } from "../groups/tool-group.ts";
import type { PreferencesSnapshot } from "../preferences.ts";
import type { PaletteSnapshot } from "../theme/palette.ts";
import { ThinkingController, type ThinkingEvent } from "../thinking/state.ts";
import type { ToolRendererRowLifecycle } from "../tools/renderers.ts";
import { isSkillReadArgs } from "../tools/call-label.ts";
import type { ChatContainer } from "./chat-root.ts";
import { bindGroupedImageSettings } from "./grouped-image-settings.ts";
import { aroundInstanceMethod, replaceInstanceMember } from "./instance-method.ts";
import { bindMessageRow, type MessageRowBinding } from "./message-row.ts";
import { bindReadImages } from "./read-images.ts";
import { bindToolPointer, type RowPointerHost } from "./row-pointer.ts";

export interface ChatOptions {
	preferences(): PreferencesSnapshot;
	palette(): PaletteSnapshot;
	owns(name: string): boolean;
	blink?: { isBlinkOn(): boolean; getPhaseIndex(): number };
	rendererRows?: ToolRendererRowLifecycle;
	cwd: string;
	requestRender(): void;
	syncScreen?(): void;
	beforeExpand?: RowPointerHost["beforeExpand"];
	editorSlot?: ChatContainer;
}
export interface ChatBinding { track(event: ThinkingEvent, cwd: string): void; refresh(): void; beginMove(): void; endMove(): void; clearHover(): void; dispose(): void; }
const CHAT_OWNER = Symbol.for("pi.tachikoma.chat-owner.v1");
const inactive: ChatBinding = { track() {}, refresh() {}, beginMove() {}, endMove() {}, clearHover() {}, dispose() {} };
function spacer(row: Component): boolean { return row.constructor?.name === "Spacer"; }
function assistant(row: Component): boolean {
	return typeof Reflect.get(row, "updateContent") === "function" && !!Reflect.get(row, "contentContainer") && "hideThinkingBlock" in row;
}
function separator(row: Component): boolean {
	if (spacer(row)) return true;
	if (!assistant(row)) return false;
	// Inspect native framing, not rendered text. A visible thought or error is a real group boundary.
	const children: unknown = Reflect.get(row, "contentContainer")?.children;
	return Array.isArray(children) && children.every(spacer);
}
function tool(row: Component): row is GroupTool {
	return typeof Reflect.get(row, "toolName") === "string" && typeof Reflect.get(row, "toolCallId") === "string";
}

export function bindChat(chat: ChatContainer, options: ChatOptions): ChatBinding {
	// /reload can bind the same mounted chat before the old shutdown runs. Restore originals first;
	// the old handle is then inert. An unrelated root's chat is never involved.
	const prior: unknown = Reflect.get(chat, CHAT_OWNER);
	if (typeof prior === "function") prior();
	let active = true, cwd = options.cwd, working = false;
	const home = homedir();
	let hover: { owner: object; clear(): void } | undefined, claimed = false;
	let groupMode = options.preferences().groupToolCalls, thoughtMode = options.preferences().thinkingMode;
	const rows = new Map<Component, { message?: MessageRowBinding; remove?: () => void; unbindPointer?: () => void; rendererState?: object }>();
	const releases: Array<() => void> = [];
	const repaint = () => { if (active) options.requestRender(); };
	function clearHover(): void { const previous = hover; hover = undefined; previous?.clear(); }
	const pointer: RowPointerHost = {
		requestRender: repaint, beforeExpand: options.beforeExpand,
		claimHover(owner, clear) { claimed = true; if (hover?.owner !== owner) { clearHover(); hover = { owner, clear }; } },
		releaseHover(owner) { if (hover?.owner === owner) clearHover(); },
	};
	const groups = new GroupManager({
		requestRender: repaint,
		claimClickHover: pointer.claimHover, releaseClickHover: pointer.releaseHover, clearHoveredClickTarget: pointer.releaseHover,
		beforeToggle(group, expanded, event) { if (expanded && event) options.beforeExpand?.(group, event); },
	}, {
		enabled: () => groupMode, ownsCard: options.owns, isIgnorableSeparator: separator,
		snapshot() {
			const prefs = options.preferences(), p = options.palette();
			return { cwd, home, workInFlight: working, blinkOn: options.blink?.isBlinkOn(), blinkPhaseIndex: options.blink?.getPhaseIndex(),
				toolBackground: prefs.toolBackground, extraToolOutputExpanded: prefs.extraToolOutputExpanded, paletteRevision: p.revision,
				palette: { branchAnsi: p.branchAnsi, dimAnsi: p.fgSafeMuted, errorAnsi: p.statusError, successAnsi: p.statusSuccess,
					pendingAnsi: p.statusPending, hoverAnsi: p.fgLnum } };
		},
	});
	const thinking = new ThinkingController({ preferences: options.preferences,
		theme: () => ({ dimAnsi: options.palette().fgSafeMuted, revision: options.palette().revision }),
		grouping: { isSpacer: spacer, setParent: (row, parent) => groups.setParent(row, parent),
			releaseTools(row) {
				if (!isToolGroupComponent(row)) return;
				const members = row.releaseTools();
				groups.setParent(row, undefined); row.dispose();
				return members;
			},
			groupToolComponent: (parent, row) => groups.maybeGroupToolComponent(parent, row),
			mergeToolRowsAcross: (parent, row) => groups.mergeToolRowsAcross(parent, row),
		},
	});
	function mergeTail(): void {
		let i = chat.children.length - 1;
		while (i > 0 && spacer(chat.children[i])) i--;
		i--;
		while (i > 0 && spacer(chat.children[i])) i--;
		thinking.maybeMergeConsecutiveThinkingMessages(chat, Math.max(0, i));
	}
	function mount(row: Component): void {
		thinking.registerComponent(chat, row);
		const message = bindMessageRow(row, { preferences: options.preferences, palette: options.palette, thinking, pointer });
		let remove: (() => void) | undefined, unbindPointer: (() => void) | undefined, rendererState: object | undefined;
		let resumed = false;
		if (tool(row)) {
			groups.setParent(row, chat);
			if (!options.owns(row.toolName)) unbindPointer = bindToolPointer(row, pointer);
			if (options.rendererRows && !options.owns(row.toolName) && row.rendererState) {
				rendererState = row.rendererState;
				resumed = options.rendererRows.mountRow(rendererState);
			}
			if (row.toolName === "read" && !options.owns(row.toolName)) {
				const unbindImages = bindReadImages(row);
				const ejectSkill = () => { if (active && isSkillReadArgs(row.args)) groups.ejectToolFromGroup(row); };
				const unbindArgs = aroundInstanceMethod<[unknown], void>(row, "updateArgs", (next, args) => { next(args); ejectSkill(); });
				const unbindComplete = aroundInstanceMethod<[], void>(row, "setArgsComplete", (next) => { next(); ejectSkill(); });
				remove = () => { unbindComplete?.(); unbindArgs?.(); unbindImages?.(); };
			}
		} else if (assistant(row)) {
			// The SDK inserts an empty assistant, then streams into that same object. A settled
			// thinking-only row may now merge; ordinary text deltas must not rescan the chat.
			remove = aroundInstanceMethod<unknown[], void>(row, "updateContent", (next, ...args) => {
				const wasStreaming = Reflect.get(row, "isStreaming") === true;
				next(...args);
				if (active && wasStreaming && Reflect.get(row, "isStreaming") === false) mergeTail();
			});
		}
		if (message || remove || tool(row)) rows.set(row, { message, remove, unbindPointer, rendererState });
		if (resumed) row.invalidate(); // Late native results were saved while the row was not mounted.
		groups.maybeGroupToolComponent(chat, row);
		if (assistant(row)) thinking.supersedeEarlierAssistantMessages(chat, row);
		mergeTail();
	}
	function releaseRow(row: Component): void {
		const attached = rows.get(row);
		rows.delete(row); groups.setParent(row, undefined);
		try { if (attached?.rendererState) options.rendererRows?.releaseRow(attached.rendererState); }
		finally { try { attached?.unbindPointer?.(); attached?.remove?.(); } finally { attached?.message?.dispose(); } }
	}
	function refresh(): void {
		if (!active) return;
		const prefs = options.preferences();
		if (groupMode !== prefs.groupToolCalls || thoughtMode !== prefs.thinkingMode) {
			groupMode = prefs.groupToolCalls; thoughtMode = prefs.thinkingMode;
			thinking.applyThinkingModeToChats();
			thinking.maybeMergeConsecutiveThinkingMessages(chat);
		}
		for (const [row, binding] of rows) {
			if (binding.message) binding.message.refresh();
			else if (tool(row) && !options.owns(row.toolName)) row.invalidate();
		}
		for (const group of groups.activeGroups) group.invalidate();
		repaint();
	}
	function dispose(): void {
		if (!active) return;
		active = false; clearHover();
		try { thinking.applyThinkingModeToChats(false); } finally {
			for (const undo of releases.reverse()) undo();
			for (const row of rows.keys()) releaseRow(row);
			groups.dispose(); thinking.dispose();
		}
	}
	const hooks = [
		aroundInstanceMethod<[Component], void>(chat, "addChild", (next, row) => { next(row); if (active) mount(row); }),
		aroundInstanceMethod<[Component], void>(chat, "removeChild", (next, row) => {
			// Native callers can retain a row that is currently folded into a group or a merged thought.
			const removed = isToolGroupComponent(row) ? [...row.getTools()] : [row];
			thinking.applyThinkingModeToChats(false);
			for (const item of removed) { next(item); releaseRow(item); }
			thinking.applyThinkingModeToChats(); thinking.maybeMergeConsecutiveThinkingMessages(chat);
		}),
		aroundInstanceMethod<[], void>(chat, "clear", next => {
			thinking.applyThinkingModeToChats(false);
			for (const row of rows.keys()) releaseRow(row);
			clearHover();
			next();
		}),
		// Pi remounts this chat unchanged, then invalidates it when it swaps regular/fullscreen renderers.
		aroundInstanceMethod<[], void>(chat, "invalidate", next => { options.syncScreen?.(); next(); }),
		replaceInstanceMember(chat, CHAT_OWNER, dispose),
	];
	for (const undo of hooks) if (undo) releases.push(undo);
	if (releases.length !== hooks.length) { dispose(); return inactive; }
	const history = [...chat.children];
	try {
		if (options.editorSlot) releases.push(bindGroupedImageSettings(options.editorSlot, chat));
		// Replay only the presentation order, not Pi's addChild or any tool executor.
		chat.children.length = 0;
		for (const row of history) { chat.children.push(row); mount(row); }
	} catch (error) {
		try { dispose(); } finally { chat.children.length = 0; for (const row of history) chat.children.push(row); }
		throw error;
	}
	return { refresh, dispose, clearHover, beginMove() { claimed = false; }, endMove() { if (!claimed) clearHover(); }, track(event, currentCwd) {
		if (!active) return;
		cwd = currentCwd;
		if (event.type === "agent_end" || event.type === "agent_settled") working = false;
		else if (["agent_start", "before_agent_start", "tool_execution_start"].includes(event.type)) working = true;
		// One host per session_start. Resetting here *after* mounting history would lose its row order and merge records.
		if (event.type !== "session_start") thinking.trackEvent(event, { ui: { requestRender: repaint } });
	} };
}
