/** Deterministic CC-04 cases; no prototype patches, settings writes, or account/model access. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Markdown } from "@earendil-works/pi-tui";
import type { ContextEvent, MessageEndEvent, MessageStartEvent, MessageUpdateEvent } from "@earendil-works/pi-coding-agent";
import {
	applyThinkingModeToChats, formatSessionTotal, formatThoughtDuration, formatWorkedDuration,
	getMessageThinkingDurationMs, hasWorkedDurationLine, HiddenThinkingSummary, HIDDEN_THINKING_SUMMARY_BRAND,
	isAssistantThinkingComplete, isLiveThinkingMessage, isThinkingOnlyAssistantComponent, isWorkedDurationLine,
	maybeMergeConsecutiveThinkingMessages, replaceHiddenThinkingPlaceholders, stripWorkedDurationLine,
	supersedeEarlierAssistantMessages, ThinkingController, ThinkingParagraph, THINKING_PARAGRAPH_BRAND,
	trackEvent, workedDurationText,
	type AssistantThinkingComponent, type ThinkingComponent, type ThinkingContainer, type ThinkingContentBlock,
	type ThinkingContext, type ThinkingEvent, type ThinkingMessage, type ThinkingMode, type ThinkingTheme,
} from "../../src/terminal-ui/thinking/state.ts";
import { copyTextForLines, stripAnsi, visibleWidth } from "../../src/terminal-ui/render/text.ts";

function clock(start = 1_000) {
	let time = start;
	return { now: () => time, advance: (ms: number) => { time += ms; } };
}
function message(thought = "Check the evidence.", extra: ThinkingContentBlock[] = [], stopReason = "stop"): ThinkingMessage & { readonly content: readonly ThinkingContentBlock[] } {
	return { role: "assistant", content: [{ type: "thinking", thinking: thought }, ...extra], stopReason };
}
function blocks(entry: ThinkingMessage | undefined): readonly ThinkingContentBlock[] {
	return entry?.content !== undefined && typeof entry.content !== "string" ? entry.content : [];
}
function update(controller: ThinkingController, entry: ThinkingMessage, type: string, ctx?: ThinkingContext): void {
	trackEvent(controller, { type: "message_update", message: entry, assistantMessageEvent: { type } }, ctx);
}
function begin(controller: ThinkingController, entry: ThinkingMessage): void {
	controller.trackEvent({ type: "agent_start" });
	controller.trackEvent({ type: "message_start", message: entry });
	update(controller, entry, "thinking_start");
}
function plain(component: ThinkingComponent, width = 100): string { return component.render(width).map(stripAnsi).join("\n"); }
class AssistantRow implements AssistantThinkingComponent {
	lastMessage: ThinkingMessage;
	isStreaming = false;
	hideThinkingBlock = true;
	thinkingVisibilityOverrides = new Map<number, boolean>();
	invalidations = 0;
	private readonly controller: ThinkingController;
	constructor(controller: ThinkingController, entry: ThinkingMessage) { this.controller = controller; this.lastMessage = entry; }
	updateContent(entry: ThinkingMessage, streaming = false): void { this.lastMessage = entry; this.isStreaming = streaming; }
	invalidate(): void { this.invalidations++; }
	render(width: number): readonly string[] {
		const entry = this.lastMessage;
		const visibility = this.controller.thinkingVisibility(this, entry);
		const thinking = blocks(entry).filter((block) => block.type === "thinking").map((block) => block.thinking ?? "").join("\n");
		const lines: string[] = [];
		if (thinking.trim() && visibility === "expanded") lines.push(...new ThinkingParagraph(thinking).render(width));
		if (thinking.trim() && visibility === "summary") lines.push(...new HiddenThinkingSummary(this.controller.hiddenThinkingSummaryForMessage(entry, this)).render(width));
		for (const block of blocks(entry)) if (block.type === "text") lines.push(block.text ?? "");
		return lines;
	}
}
class SpacerRow implements ThinkingComponent {
	lines = 1;
	invalidate(): void {}
	render(): string[] { return [""]; }
}
class ToolRow implements ThinkingComponent {
	readonly path: string;
	constructor(path: string) { this.path = path; }
	invalidate(): void {}
	render(): string[] { return [`Read ${this.path}`]; }
}
class ToolGroup implements ThinkingComponent {
	readonly tools: ThinkingComponent[];
	constructor(tools: ThinkingComponent[]) { this.tools = tools; }
	invalidate(): void {}
	render(): string[] { return [`Read ${this.tools.length} files`]; }
}

for (const mode of ["live", "full", "latest"] satisfies ThinkingMode[]) {
	test(`CC-04 ${mode}: active, completed, and explicit expanded/collapsed visibility`, () => {
		const timer = clock();
		const controller = new ThinkingController({ now: timer.now, preferences: () => ({ thinkingMode: mode }) });
		const entry = message();
		const row = new AssistantRow(controller, entry);
		begin(controller, entry);
		assert.equal(isLiveThinkingMessage(controller, row, entry), true);
		assert.equal(isAssistantThinkingComplete(controller, row, entry), false);
		assert.equal(controller.thinkingVisibility(row, entry), mode === "full" ? "summary" : "expanded");
		assert.match(plain(row), mode === "full" ? /Thinking…/ : /Check the evidence/);
		row.thinkingVisibilityOverrides.set(0, true);
		assert.equal(controller.thinkingVisibility(row, entry), "summary");
		row.thinkingVisibilityOverrides.set(0, false);
		assert.equal(controller.thinkingVisibility(row, entry), "expanded");
		row.thinkingVisibilityOverrides.clear();
		timer.advance(2_600);
		update(controller, entry, "thinking_end");
		assert.equal(controller.thinkingVisibility(row, entry), "summary");
		assert.match(plain(row), /Thought for 3s/);
		row.hideThinkingBlock = false;
		assert.equal(controller.thinkingVisibility(row, entry), "expanded");
		assert.match(plain(row), /Check the evidence/);
		controller.dispose();
	});
}

test("early finish_reason stop and fresh Pi shallow partials use content identity and real elapsed time", () => {
	const timer = clock(0);
	const controller = new ThinkingController({ now: timer.now });
	const thinking = { type: "thinking", thinking: "Checking primes. ".repeat(180) };
	const content: ThinkingContentBlock[] = [thinking];
	const partial = { role: "assistant", content, stopReason: "stop" };
	controller.trackEvent({ type: "message_start", message: { ...partial } });
	update(controller, { ...partial }, "thinking_start");
	timer.advance(250);
	update(controller, { ...partial }, "thinking_delta");
	assert.equal(isLiveThinkingMessage(controller, undefined, { ...partial }), true);
	assert.equal(isAssistantThinkingComplete(controller, undefined, { ...partial }), false);
	assert.equal(controller.messageMetadata.get(content)?.streaming, true);
	content.push({ type: "text", text: "" });
	update(controller, { ...partial }, "text_start");
	assert.equal(controller.thinkingBlockInFlight, false);
	assert.equal(getMessageThinkingDurationMs(controller, { ...partial }), 250);
	assert.equal(controller.hiddenThinkingSummaryForMessage({ ...partial }), "Thought for 1s");
	assert.equal(isLiveThinkingMessage(controller, undefined, { ...partial }), false);
	timer.advance(300);
	controller.trackEvent({ type: "message_end", message: partial });
	assert.equal(getMessageThinkingDurationMs(controller, partial), 250);
	assert.deepEqual(controller.getWorkedDurationMetadata(partial), { duration: 550, sessionTotal: undefined, turns: undefined });
	controller.dispose();
});

for (const stopEvent of ["text_start", "text_delta", "toolcall_start", "toolcall_end", "message_end", "agent_end"]) {
	test(`missing thinking_end settles on ${stopEvent} without sticky live history`, () => {
		const timer = clock();
		const controller = new ThinkingController({ now: timer.now });
		const entry = message("Thinking only.", [], "pending");
		begin(controller, entry);
		timer.advance(1_650);
		if (stopEvent === "message_end" || stopEvent === "agent_end") controller.trackEvent({ type: stopEvent, message: entry });
		else update(controller, entry, stopEvent);
		assert.equal(controller.thinkingBlockInFlight, false);
		assert.equal(controller.thinkingBlockStartMs, 0);
		assert.equal(controller.hiddenThinkingSummaryForMessage(entry), "Thought for 2s");
		assert.equal(getMessageThinkingDurationMs(controller, entry), 1_650);
		controller.dispose();
	});
}

test("repeated thinking_start/end and late end events do not reset time or settle a newer stream", () => {
	const timer = clock();
	const controller = new ThinkingController({ now: timer.now });
	const first = message("First");
	begin(controller, first);
	timer.advance(500);
	update(controller, first, "thinking_start");
	timer.advance(500);
	update(controller, first, "thinking_end");
	timer.advance(1_000);
	update(controller, first, "thinking_end");
	assert.equal(getMessageThinkingDurationMs(controller, first), 1_000);
	const second = message("Second", [], "deferred");
	controller.trackEvent({ type: "message_start", message: second });
	update(controller, second, "thinking_start");
	update(controller, first, "thinking_end");
	controller.trackEvent({ type: "message_end", message: first });
	assert.equal(controller.thinkingBlockInFlight, true);
	assert.equal(controller.isLiveThinkingMessage(undefined, second), true);
	timer.advance(600);
	controller.trackEvent({ type: "agent_end" });
	assert.equal(getMessageThinkingDurationMs(controller, second), 600);
	controller.dispose();
});

test("an empty thinking block is live on thinking_start and a zero-ms completion is retained", () => {
	const timer = clock(0);
	const controller = new ThinkingController({ now: timer.now });
	const entry = message("", [], "pending");
	begin(controller, entry);
	assert.equal(controller.isLiveThinkingMessage(undefined, entry), true);
	update(controller, entry, "thinking_end");
	assert.equal(controller.getThinkingDurationMetadata(entry), 0);
	assert.equal(controller.isAssistantThinkingComplete(undefined, entry), true);
	assert.equal(controller.hiddenThinkingSummaryForMessage(entry), "Thought for 1s");
	controller.dispose();
});

test("duration formatting matches upstream rounding, carries, invalid input, singular/plural totals", () => {
	for (const [ms, expected] of [[0, "0s"], [-1, "0s"], [NaN, "0s"], [Infinity, "0s"], [59_999, "59s"],
		[60_000, "1m 0s"], [119_600, "2m 0s"], [3_599_600, "1h 0m 0s"], [86_399_600, "1d 0h 0m"], [90_061_000, "1d 1h 1m"]] satisfies [number, string][]) {
		assert.equal(formatWorkedDuration(ms), expected);
	}
	assert.equal(formatThoughtDuration(0), "1s");
	assert.equal(formatThoughtDuration(NaN), "1s");
	assert.equal(formatThoughtDuration(1_500), "2s");
	assert.equal(formatThoughtDuration(59_600), "60s");
	assert.equal(formatSessionTotal(59_999), "59s");
	assert.equal(formatSessionTotal(750_000), "12m 30s");
	assert.equal(formatSessionTotal(4_350_000), "1h 12m 30s");
	assert.equal(formatSessionTotal(NaN), "0s");
	assert.match(stripAnsi(workedDurationText(3_000, 60_000, 1)), /^✻ Turn took 3s \(Total time 1m 0s · 1 turn\)$/);
	assert.match(stripAnsi(workedDurationText(3_000, 60_000, 2)), /2 turns\)/);
	assert.equal(stripAnsi(workedDurationText(3_000, 60_000, 0)), "✻ Turn took 3s");
});

test("worked lines are stripped only from display copies, not prose or canonical content", () => {
	const line = workedDurationText(9_000, 99_000, 2);
	const entry = message("Thought", [{ type: "text", text: `Answer.\r\n${line}\r\n\r\n\r\nNext.` }]);
	assert.equal(hasWorkedDurationLine(entry), true);
	assert.equal(isWorkedDurationLine(`  ${line}  `), true);
	assert.equal(isWorkedDurationLine("A sentence about Turn took 9s"), false);
	assert.equal(isWorkedDurationLine("✻ Turn took 9s\nnot one line"), false);
	assert.equal(stripWorkedDurationLine(entry.content?.[1].text ?? ""), "Answer.\n\nNext.");
	assert.equal(stripWorkedDurationLine("Ordinary\r\ntext"), "Ordinary\r\ntext");
	assert.ok(entry.content?.[1].text?.includes(line));
});

test("historical recovery seeds session totals, reads legacy timings and never mutates frozen model history", () => {
	const timer = clock(20_000);
	const controller = new ThinkingController({ now: timer.now });
	const thought = Object.freeze({ type: "thinking", thinking: "§12§ Thinking: canonical original thought" });
	const history = Object.freeze([
		Object.freeze({ role: "user", timestamp: 2_000, content: Object.freeze([{ type: "text", text: "One" }]) }),
		Object.freeze({ ...message(""), content: Object.freeze([thought]), timestamp: 2_500, stopReason: "pending", _piClaudeStyleThinkingActive: true }),
		Object.freeze({ role: "user", timestamp: 8_000, content: Object.freeze([{ type: "text", text: "Two" }]) }),
	]);
	const before = JSON.stringify(history);
	controller.trackEvent({ type: "context", messages: history });
	controller.trackEvent({ type: "context", messages: history });
	assert.equal(controller.sessionStartMs, 2_000);
	assert.equal(controller.userTurnCount, 2);
	const old = history[1];
	assert.equal(controller.isLiveThinkingMessage(undefined, old), false);
	assert.equal(controller.isAssistantThinkingComplete(undefined, old), true);
	assert.equal(controller.getMessageThinkingDurationMs(old), 1_000);
	const legacy = { ...old, _piClaudeStyleThinkingDurationMs: 4_400, _piClaudeStyleWorkedDurationMs: 8_000,
		_piClaudeStyleWorkedSessionTotalMs: 12_000, _piClaudeStyleWorkedTurns: 2 };
	assert.equal(controller.getMessageThinkingDurationMs(legacy), 4_400);
	assert.deepEqual(controller.getWorkedDurationMetadata(legacy), { duration: 8_000, sessionTotal: 12_000, turns: 2 });
	for (const invalid of [-1, NaN, Infinity, 86_400_001]) {
		const invalidLegacy = { ...old, _piClaudeStyleThinkingDurationMs: invalid };
		assert.equal(controller.getMessageThinkingDurationMs(invalidLegacy), 1_000);
	}
	new ThinkingParagraph(thought.thinking).render(80);
	controller.trackEvent({ type: "agent_start" });
	assert.equal(controller.isLiveThinkingMessage(undefined, old), false);
	const final = Object.freeze(message("Final", [{ type: "text", text: "Answer" }]));
	controller.trackEvent({ type: "message_start", message: final });
	timer.advance(3_000);
	controller.trackEvent({ type: "message_end", message: final });
	assert.deepEqual(controller.getWorkedDurationMetadata(final), { duration: 3_000, sessionTotal: 21_000, turns: 2 });
	assert.equal(JSON.stringify(history), before);
	assert.equal(final.content?.length, 2);
	controller.trackEvent({ type: "session_start" });
	assert.equal(controller.sessionStartMs, undefined);
	assert.equal(controller.userTurnCount, 0);
	assert.equal(controller.currentAgentWorkStartMs, undefined);
	controller.dispose();
});

test("worked timer spans tool-use messages and steering; duplicate final ends preserve metadata", () => {
	const timer = clock();
	const controller = new ThinkingController({ now: timer.now });
	controller.trackEvent({ type: "before_agent_start" });
	timer.advance(1_000);
	controller.trackEvent({ type: "agent_start" });
	const toolUse = message("Call a tool", [{ type: "toolCall" }], "toolUse");
	controller.trackEvent({ type: "message_start", message: toolUse });
	timer.advance(2_000);
	controller.trackEvent({ type: "message_end", message: toolUse });
	assert.equal(controller.getWorkedDurationMetadata(toolUse), undefined);
	controller.trackEvent({ type: "before_agent_start" });
	const final = message("Answer");
	controller.trackEvent({ type: "message_start", message: final });
	timer.advance(3_000);
	controller.trackEvent({ type: "message_end", message: final });
	assert.equal(controller.getWorkedDurationMetadata(final)?.duration, 6_000);
	timer.advance(5_000);
	controller.trackEvent({ type: "message_end", message: { ...final } });
	assert.equal(controller.getWorkedDurationMetadata(final)?.duration, 6_000);
	controller.dispose();
});

test("hidden placeholders including wrappers and cross-reload brands collapse to one summary", () => {
	const controller = new ThinkingController();
	const text = { text: "∴ Thinking...", render: () => ["∴ Thinking..."], invalidate() {} };
	const wrapper = { child: text as ThinkingComponent, render: () => [""], invalidate() {} };
	const reloadSummary = { [HIDDEN_THINKING_SUMMARY_BRAND]: true, body: "Old", setSummary(body: string) { this.body = body; }, render() { return [this.body]; }, invalidate() {} };
	const container = { children: [reloadSummary, wrapper, { text: "Thought for 2s", render: () => [""], invalidate() {} }, new ToolRow("a.ts")] };
	replaceHiddenThinkingPlaceholders(controller, container, message());
	assert.equal(container.children.length, 2);
	assert.equal(reloadSummary.body, "Thought for 1s");
	assert.equal(container.children[0], reloadSummary);
	const wrapped = { children: [wrapper] };
	replaceHiddenThinkingPlaceholders(controller, wrapped, message());
	assert.equal((wrapper.child as HiddenThinkingSummary)[HIDDEN_THINKING_SUMMARY_BRAND], true);
	assert.match(plain(wrapper.child), /Thought for 1s/);
	controller.dispose();
});

test("ThinkingParagraph accepts actual Pi readonly Markdown output, preserves width and copy payload", () => {
	const paragraph = new ThinkingParagraph("§12§ \x1b[31mThinking: Thinking: **你好** world\x1b[0m");
	assert.equal(paragraph[THINKING_PARAGRAPH_BRAND], true);
	const rendered = paragraph.render(50);
	assert.match(plain(paragraph), /∴ Thinking: 你好 world/);
	assert.equal(copyTextForLines(rendered), "你好 world");
	for (const width of [0, 1, 2, 3, 4, 10, 40, NaN, Infinity]) assert.ok(paragraph.render(width).every((line) => visibleWidth(line) <= (Number.isFinite(width) ? width : 0)));
	let readonlyLines: readonly string[] = [];
	const adapter = new ThinkingParagraph("Read-only Markdown", undefined, undefined, undefined, { createMarkdown(text, theme, style, options) {
		const md = new Markdown(text, 0, 0, theme, style, options);
		return { invalidate: () => md.invalidate(), render(width) { readonlyLines = Object.freeze([...md.render(width)]); return readonlyLines; } };
	} });
	assert.match(plain(adapter), /Read-only Markdown/);
	assert.equal(Object.isFrozen(readonlyLines), true);
});

test("summary/paragraph caches react to hover and in-place theme revisions", () => {
	const theme: { dimAnsi: string; hoverAnsi: string; revision: number } = { dimAnsi: "\x1b[38;2;100;100;100m", hoverAnsi: "\x1b[97m", revision: 0 };
	const summary = new HiddenThinkingSummary("Thought for 1s", () => theme);
	const paragraph = new ThinkingParagraph("Thought", undefined, undefined, undefined, { theme: () => theme });
	for (const component of [summary, paragraph]) {
		const old = component.render(80);
		assert.equal(component.render(80), old);
		component.setHovered(true);
		assert.match(component.render(80).join(""), /\x1b\[97m/);
		component.setHovered(false);
		theme.dimAnsi = "\x1b[38;2;50;60;70m";
		theme.revision++;
		assert.match(component.render(80).join(""), /\x1b\[38;2;50;60;70m/);
	}
	assert.equal(visibleWidth(new HiddenThinkingSummary("Long summary").render(4)[0]), 4);
});

test("consecutive thinking-only messages merge across spacers without altering canonical content and restore on mode change", () => {
	const controller = new ThinkingController();
	const entries = [message("One"), message("Two"), message("Three")];
	const rows = entries.map((entry) => new AssistantRow(controller, entry));
	const spacer = new SpacerRow();
	const chat = { children: [rows[0], spacer, rows[1], rows[2]] };
	const original = JSON.stringify(entries);
	for (const row of rows) assert.equal(isThinkingOnlyAssistantComponent(controller, row), true);
	maybeMergeConsecutiveThinkingMessages(controller, chat);
	assert.deepEqual(chat.children, [rows[0]]);
	assert.equal(rows[0].lastMessage.content?.length, 3);
	assert.equal(getMessageThinkingDurationMs(controller, rows[0].lastMessage), 3_000);
	assert.notEqual(rows[0].lastMessage, entries[0]);
	assert.equal(JSON.stringify(entries), original);
	assert.equal(Object.hasOwn(rows[0].lastMessage, "_piClaudeStyleThinkingDurationMs"), false);
	assert.match(plain(rows[0]), /Thought for 3s/);
	applyThinkingModeToChats(controller);
	assert.deepEqual(chat.children, [rows[0], spacer, rows[1], rows[2]]);
	assert.equal(rows[0].lastMessage, entries[0]);
	controller.dispose();
});

test("merging excludes text, toolcalls, active streams and stops at non-spacer rows", () => {
	const controller = new ThinkingController();
	for (const extra of [[{ type: "text", text: "Answer" }], [{ type: "toolCall" }]] satisfies ThinkingContentBlock[][]) {
		assert.equal(isThinkingOnlyAssistantComponent(controller, new AssistantRow(controller, message("Thought", extra))), false);
	}
	const active = new AssistantRow(controller, message("Active"));
	begin(controller, active.lastMessage);
	assert.equal(isThinkingOnlyAssistantComponent(controller, active), false);
	controller.trackEvent({ type: "agent_end" });
	active.isStreaming = true;
	assert.equal(isThinkingOnlyAssistantComponent(controller, active), false);
	const chat = { children: [new AssistantRow(controller, message("One")), new ToolRow("a.ts"), new AssistantRow(controller, message("Two"))] };
	maybeMergeConsecutiveThinkingMessages(controller, chat);
	assert.equal(chat.children.length, 3);
	controller.dispose();
});

test("latest hides earlier thinking, preserves text separators, regroups tools and restores chronological order", () => {
	let mode: ThinkingMode = "latest";
	let controller: ThinkingController;
	const mergeAcross = (parent: ThinkingContainer, separator: AssistantThinkingComponent) => {
		if (blocks(separator.lastMessage).some((block) => block.type === "text" && block.text?.trim())) return;
		const index = parent.children.indexOf(separator);
		const before = parent.children[index - 1];
		const after = parent.children[index + 1];
		if ((before instanceof ToolRow || before instanceof ToolGroup) && after instanceof ToolRow) {
			parent.children[index - 1] = new ToolGroup([...(before instanceof ToolGroup ? before.tools : [before]), after]);
			parent.children.splice(index + 1, 1);
		}
	};
	controller = new ThinkingController({ preferences: () => ({ thinkingMode: mode }), grouping: {
		releaseTools: (child) => child instanceof ToolGroup ? child.tools : undefined,
		mergeToolRowsAcross: mergeAcross,
		groupToolComponent: (parent, child) => {
			if (!(child instanceof ToolRow)) return;
			const index = parent.children.indexOf(child);
			let prior = index - 1;
			while (prior >= 0) {
				const candidate = parent.children[prior];
				if (candidate instanceof AssistantRow && controller.hidesSupersededThinking(candidate, candidate.lastMessage)
					&& !blocks(candidate.lastMessage).some((block) => block.type === "text" && block.text?.trim())) { prior--; continue; }
				break;
			}
			const before = parent.children[prior];
			if (before instanceof ToolRow || before instanceof ToolGroup) {
				parent.children[prior] = new ToolGroup([...(before instanceof ToolGroup ? before.tools : [before]), child]);
				parent.children.splice(index, 1);
			}
		},
	} });
	const call = [{ type: "toolCall" }];
	const a = new AssistantRow(controller, message("First", call));
	const b = new AssistantRow(controller, message("Second", call));
	const final = new AssistantRow(controller, message("Final", [{ type: "text", text: "Answer." }]));
	const ta = new ToolRow("a.ts");
	const tb = new ToolRow("b.ts");
	const chat: ThinkingContainer = { children: [a, ta, b, tb, final] };
	const canonical = JSON.stringify([a.lastMessage, b.lastMessage, final.lastMessage]);
	supersedeEarlierAssistantMessages(controller, chat, final);
	assert.equal(controller.thinkingVisibility(a, a.lastMessage), "hidden");
	assert.equal(controller.thinkingVisibility(final, final.lastMessage), "summary");
	let text = chat.children.map((child) => plain(child)).join("\n");
	assert.equal((text.match(/Thought for/g) ?? []).length, 1);
	assert.match(text, /Read 2 files/);
	mode = "live";
	applyThinkingModeToChats(controller);
	assert.deepEqual(chat.children, [a, ta, b, tb, final]);
	text = chat.children.map((child) => plain(child)).join("\n");
	assert.equal((text.match(/Thought for/g) ?? []).length, 3);
	mode = "latest";
	applyThinkingModeToChats(controller);
	assert.match(chat.children.map((child) => plain(child)).join("\n"), /Read 2 files/);
	assert.equal(JSON.stringify([a.lastMessage, b.lastMessage, final.lastMessage]), canonical);
	mode = "live";
	applyThinkingModeToChats(controller);
	b.updateContent(message("Second", [{ type: "text", text: "Checking b.ts next." }, ...call]));
	mode = "latest";
	applyThinkingModeToChats(controller);
	assert.deepEqual(chat.children, [a, ta, b, tb, final]);
	assert.match(plain(b), /Checking b.ts next/);
	assert.doesNotMatch(plain(b), /Thought for/);
	controller.dispose();
});

test("deferred redraws belong to the session/controller and dispose cancels them idempotently", () => {
	const callbacks = new Set<() => void>();
	let renders = 0;
	const ctx = { ui: { invalidate() {}, requestRender() { renders++; } } };
	const controller = new ThinkingController({ defer(callback) { callbacks.add(callback); return () => { callbacks.delete(callback); }; } });
	const entry = message();
	controller.trackEvent({ type: "message_start", message: entry });
	update(controller, entry, "thinking_start", ctx);
	assert.equal(renders, 1);
	assert.equal(callbacks.size, 1);
	const stale = [...callbacks];
	controller.trackEvent({ type: "session_start" });
	assert.equal(callbacks.size, 0);
	stale.forEach((callback) => callback());
	assert.equal(renders, 1);
	assert.equal(controller.messageMetadata.get(entry.content ?? entry), undefined);
	controller.trackEvent({ type: "message_start", message: entry });
	update(controller, entry, "thinking_start", ctx);
	controller.dispose();
	controller.dispose();
	assert.equal(callbacks.size, 0);
	const previousRenders = renders;
	stale.forEach((callback) => callback());
	controller.trackEvent({ type: "agent_start" }, ctx);
	assert.equal(renders, previousRenders);
	assert.equal(controller.currentAgentWorkStartMs, undefined);
	assert.equal(controller.thinkingBlockInFlight, false);
});

test("two controllers share no mutable session state and reject detached UI errors", () => {
	const timer = clock();
	const first = new ThinkingController({ now: timer.now, defer: (callback) => { callback(); return () => {}; } });
	const second = new ThinkingController({ now: timer.now });
	const entry = message();
	first.trackEvent({ type: "message_start", message: entry });
	const event: ThinkingEvent = { type: "message_update", message: entry, assistantMessageEvent: { type: "thinking_start" } };
	assert.doesNotThrow(() => first.trackEvent(event, { ui: { invalidate() { throw new Error("detached"); } } }));
	assert.equal(first.isLiveThinkingMessage(undefined, entry), true);
	assert.equal(second.isLiveThinkingMessage(undefined, entry), false);
	assert.equal(second.thinkingBlockInFlight, false);
	first.dispose();
	second.dispose();
});

for (const language of ["ts", "text"]) {
	test(`fenced ${language} thinking preserves source indentation and excludes code chrome from copying`, () => {
		const thought = `Check this code:\n\n\`\`\`${language}\nconst x = 1;\n  console.log(x);\n\`\`\``;
		const entry = Object.freeze(message(thought));
		const before = JSON.stringify(entry);
		let markdownLines: readonly string[] = [];
		const theme = { dimAnsi: "\x1b[38;2;70;80;90m" };
		const paragraph = new ThinkingParagraph(thought, undefined, undefined, undefined, {
			theme: () => theme,
			createMarkdown(text, markdownTheme, style, options) {
				const markdown = new Markdown(text, 0, 0, markdownTheme, style, options);
				return { invalidate: () => markdown.invalidate(), render(width) { markdownLines = Object.freeze([...markdown.render(width)]); return markdownLines; } };
			},
		});
		const lines = paragraph.render(60);
		const visible = lines.map(stripAnsi).join("\n");
		assert.equal(copyTextForLines(lines), "Check this code:\n\nconst x = 1;\n  console.log(x);");
		assert.equal(Object.isFrozen(markdownLines), true);
		assert.ok(lines.every((line) => visibleWidth(line) <= 60));
		assert.doesNotMatch(visible, /```/);
		if (language === "ts") {
			assert.match(visible, /╭· ts .*╮/);
			assert.match(visible, /│.*console\.log\(x\);.*│/);
			assert.match(lines.join("\n"), /\x1b\[38;2;70;80;90m/);
		} else assert.doesNotMatch(visible, /[╭╰│]/);
		assert.equal(JSON.stringify(entry), before);
		paragraph.dispose();
	});
}

test("controller options are owned copies and disposal releases every session-bound callback", () => {
	let reads = 0;
	const options = {
		now: () => { reads++; return 1_000; },
		preferences: () => { reads++; return { thinkingMode: "latest" as ThinkingMode }; },
		theme: () => { reads++; return { dimAnsi: "\x1b[31m" }; },
		grouping: { groupToolComponent() { reads++; } },
		defer: (callback: () => void) => { reads++; callback(); return () => {}; },
	};
	const controller = new ThinkingController(options);
	const originalGrouping = options.grouping;
	options.preferences = () => { throw new Error("caller replaced preferences"); };
	originalGrouping.groupToolComponent = () => { throw new Error("caller replaced grouping callback"); };
	assert.equal(controller.mode, "latest");
	const parent = { children: [new ToolRow("a.ts")] };
	controller.registerChat(parent);
	controller.applyThinkingModeToChats();
	begin(controller, message());
	controller.dispose();
	controller.dispose();
	const count = reads;
	assert.equal(controller.mode, "live");
	assert.doesNotThrow(() => controller.workedDurationText(1_000));
	controller.trackEvent({ type: "agent_start" });
	controller.registerChat(parent);
	controller.applyThinkingModeToChats();
	assert.equal(reads, count);
	// Verify references are dropped, not just hidden behind disposed guards.
	assert.deepEqual(Reflect.get(controller, "options"), {});
});

test("disposed summary and paragraph are inert and release hover/cache/theme/Markdown references", () => {
	let calls = 0;
	const theme = () => { calls++; return { dimAnsi: "\x1b[31m" }; };
	const summary = new HiddenThinkingSummary("Thought for 1s", theme);
	const paragraph = new ThinkingParagraph("Thought", undefined, undefined, { transform: (text) => { calls++; return text; } }, {
		theme,
		createMarkdown(text, markdownTheme, style, options) { calls++; return new Markdown(text, 0, 0, markdownTheme, style, options); },
	});
	for (const component of [summary, paragraph]) {
		component.setHovered(true);
		component.render(80);
		component.dispose();
		component.dispose();
		const before = calls;
		component.setHovered(true);
		component.invalidate();
		assert.deepEqual(component.render(80), []);
		assert.deepEqual(component.render(0), []);
		assert.equal(calls, before);
		assert.equal(Reflect.get(component, "hovered"), false);
		assert.equal(Reflect.get(component, "cache"), undefined);
	}
	summary.setSummary("Should stay disposed");
	assert.deepEqual(summary.render(80), []);
	assert.equal(Reflect.get(summary, "themeSource"), undefined);
	assert.deepEqual(Reflect.get(paragraph, "options"), {});
	assert.equal(Reflect.get(paragraph, "markdownOptions"), undefined);
});

test("public Pi message/context events accept canonical string user/custom content directly", () => {
	const timer = clock(10_000);
	const controller = new ThinkingController({ now: timer.now });
	// Annotating the events with Pi's public types checks the entire AgentMessage union,
	// not merely the inferred shape of our string-content fixtures.
	const start: MessageStartEvent = { type: "message_start", message: { role: "user", content: "Canonical prompt", timestamp: 2_000 } };
	const end: MessageEndEvent = { type: "message_end", message: start.message };
	const context: ContextEvent = { type: "context", messages: [
		start.message,
		{ role: "custom", customType: "notice", content: "Canonical custom notice", display: true, details: {}, timestamp: 3_000 },
		{ role: "user", content: [{ type: "text", text: "Block-array prompt" }], timestamp: 5_000 },
		{ role: "branchSummary", summary: "Recovered branch", fromId: null, timestamp: 1_000 },
	] };
	for (const entry of context.messages) Object.freeze(entry);
	Object.freeze(context.messages);
	const before = JSON.stringify(context.messages);
	controller.trackEvent(context);
	controller.trackEvent(start);
	controller.trackEvent(end);
	assert.equal(controller.sessionStartMs, 1_000);
	assert.equal(controller.userTurnCount, 2);
	assert.equal(controller.currentAgentWorkStartMs, 10_000);
	for (const entry of context.messages) {
		assert.equal(controller.isLiveThinkingMessage(undefined, entry), false);
		assert.equal(controller.getMessageThinkingDurationMs(entry), 1_000);
		assert.equal(hasWorkedDurationLine(entry), false);
		assert.equal(controller.getWorkedDurationMetadata(entry), undefined);
		assert.equal(controller.isThinkingOnlyAssistantComponent(new AssistantRow(controller, entry)), false);
	}
	assert.equal(JSON.stringify(context.messages), before);
	controller.dispose();
});

/** Compile-only public stream-event compatibility; this does not execute or import Pi internals. */
function acceptPublicPiThinkingEvents(
	controller: ThinkingController, start: MessageStartEvent, updateEvent: MessageUpdateEvent,
	end: MessageEndEvent, context: ContextEvent,
): void {
	controller.trackEvent(start);
	controller.trackEvent(updateEvent);
	controller.trackEvent(end);
	controller.trackEvent(context);
}
void acceptPublicPiThinkingEvents;