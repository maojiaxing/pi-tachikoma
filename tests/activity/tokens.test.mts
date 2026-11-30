/** SP-01: the counter follows all output blocks and reconciles usage once per message. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceTokenCount, beginTokenMessage, createTokenState, easeTokenCount, finishTokenMessage, messageOutputTokens, updateTokenStream } from "../../src/activity/tokens.ts";

test("text, thinking and parallel tool-call argument deltas share one output count", () => {
	let state = beginTokenMessage(createTokenState(), "m1");
	state = updateTokenStream(state, "m1", { type: "thinking_delta", contentIndex: 0, delta: "x".repeat(400) });
	state = updateTokenStream(state, "m1", { type: "toolcall_delta", contentIndex: 1, delta: "y".repeat(200) });
	state = updateTokenStream(state, "m1", { type: "toolcall_delta", contentIndex: 2, delta: "z".repeat(80) });
	state = updateTokenStream(state, "m1", { type: "text_delta", contentIndex: 3, delta: "a".repeat(40) });
	assert.equal(state.actual, 180);
	state = finishTokenMessage(state, "m1", { usage: { output: 331 }, content: [] });
	assert.equal(state.actual, 331, "real usage replaces, rather than adds to, the estimate");
	state = beginTokenMessage(state, "m2");
	state = updateTokenStream(state, "m2", { type: "text_delta", contentIndex: 0, delta: "z".repeat(80) });
	assert.equal(state.actual, 351, "subsequent messages retain this request's usage");
	state = finishTokenMessage(state, "m2", { content: [{ type: "text", text: "z".repeat(80) }] });
	assert.equal(state.actual, 351);
});

test("block ends, repeated starts and final-message repeats cannot double-count deltas", () => {
	let state = beginTokenMessage(createTokenState(), "m");
	state = updateTokenStream(state, "m", { type: "text_delta", contentIndex: 0, delta: "x".repeat(80) });
	state = updateTokenStream(state, "m", { type: "text_start", contentIndex: 0 });
	state = updateTokenStream(state, "m", { type: "text_end", contentIndex: 0, content: "x".repeat(80) });
	state = updateTokenStream(state, "m", { type: "text_end", contentIndex: 0, content: "x".repeat(80) });
	state = updateTokenStream(state, "m", { type: "text_delta", contentIndex: 0, delta: "late" });
	assert.equal(state.actual, 20);
	const final = { usage: { output: 44 }, content: [] };
	state = finishTokenMessage(state, "m", final);
	assert.equal(finishTokenMessage(state, "m", final), state);
	assert.equal(finishTokenMessage(state, "m", { content: [{ type: "text", text: "x".repeat(80) }] }), state, "a late fallback cannot replace real usage");
	assert.equal(updateTokenStream(state, "m", { type: "thinking_delta", contentIndex: 1, delta: "late" }), state);
	assert.equal(state.actual, 44);
});

test("repeated provider identities and partial snapshots are idempotent without dropping legitimate identical chunks", () => {
	let state = createTokenState();
	const update = { type: "text_delta", contentIndex: 0, delta: "abcdefgh", partial: { content: [{ type: "text", text: "abcdefgh" }] } };
	state = updateTokenStream(state, "m", update);
	state = updateTokenStream(state, "m", update);
	assert.equal(state.actual, 2, "the snapshot, not delta addition, describes the current block");
	state = updateTokenStream(state, "m", { ...update, partial: { content: [{ type: "text", text: "abcdefghijklmnop" }] } });
	assert.equal(state.actual, 4);
	state = updateTokenStream(state, "m", { type: "thinking_delta", contentIndex: 1, delta: "abcdefgh", eventId: "provider-1" });
	state = updateTokenStream(state, "m", { type: "thinking_delta", contentIndex: 1, delta: "abcdefgh", eventId: "provider-1" });
	assert.equal(state.actual, 6);
	state = updateTokenStream(state, "m", { type: "thinking_delta", contentIndex: 1, delta: "abcdefgh", eventId: "provider-2" });
	assert.equal(state.actual, 8, "two genuine identical chunks must both count");
});

test("toolcall raw snapshots and end replacements count once even with duplicate deltas", () => {
	let state = createTokenState();
	const snapshot = { content: [{ type: "toolCall", partialJson: "x".repeat(200), arguments: {} }] };
	const delta = { type: "toolcall_delta", contentIndex: 0, delta: "x".repeat(200), partial: snapshot };
	state = updateTokenStream(state, "m", delta);
	state = updateTokenStream(state, "m", delta);
	assert.equal(state.actual, 50);
	state = updateTokenStream(state, "m", { type: "toolcall_end", contentIndex: 0, toolCall: { arguments: { command: "npm test" } } });
	state = updateTokenStream(state, "m", { type: "toolcall_end", contentIndex: 0, toolCall: { arguments: { command: "npm test" } } });
	assert.equal(state.actual, 50, "end replaces the block, not its contribution");
	state = finishTokenMessage(state, "m", { usage: { output: 66 } });
	assert.equal(state.actual, 66);
});

test("downward reconciliation never regresses the visible count and never adds estimate debt to later messages", () => {
	let state = updateTokenStream(createTokenState(), "m1", { type: "text_delta", contentIndex: 0, delta: "x".repeat(800) });
	state = advanceTokenCount(state, 5_000);
	assert.equal(state.shown, 200);
	state = finishTokenMessage(state, "m1", { usage: { output: 100 }, content: [] });
	assert.equal(state.actual, 100, "authoritative accounting is corrected, not clamped");
	assert.equal(state.target, 200);
	state = advanceTokenCount(state, 50);
	assert.equal(state.shown, 200);
	state = updateTokenStream(state, "m2", { type: "text_delta", contentIndex: 0, delta: "x".repeat(80) });
	assert.equal(state.actual, 120, "there is no retained 100-token estimate to add twice");
	state = finishTokenMessage(state, "m2", { usage: { output: 150 } });
	assert.equal(state.actual, 250);
	state = advanceTokenCount(state, 50);
	assert.ok(state.shown > 200 && state.shown < 250);
	state = advanceTokenCount(state, 5_000);
	assert.equal(state.shown, 250);
});

test("real usage replaces an unseen over-estimate instead of easing toward stale estimated output", () => {
	let state = updateTokenStream(createTokenState(), "m", { type: "text_delta", contentIndex: 0, delta: "x".repeat(4_000) });
	state = advanceTokenCount(state, 50);
	assert.equal(state.shown, 283);
	state = finishTokenMessage(state, "m", { usage: { output: 400 }, content: [] });
	assert.equal(state.target, 400, "only already-visible output is a high-water mark");
	state = advanceTokenCount(state, 5_000);
	assert.equal(state.shown, 400, "do not finish easing to the discarded 1,000-token estimate");
});

test("parallel message streams and late usage updates reconcile only their own contribution", () => {
	let state = updateTokenStream(createTokenState(), "a", { type: "thinking_delta", contentIndex: 0, delta: "x".repeat(400) });
	state = updateTokenStream(state, "b", { type: "toolcall_delta", contentIndex: 0, delta: "y".repeat(200) });
	assert.equal(state.actual, 150);
	state = finishTokenMessage(state, "b", { content: [{ type: "toolCall", arguments: { command: "npm test" } }] });
	assert.equal(state.actual, 106);
	state = finishTokenMessage(state, "b", { usage: { output: 40 } });
	assert.equal(state.actual, 140);
	state = finishTokenMessage(state, "a", { usage: { output: 331 } });
	assert.equal(state.actual, 371);
});

test("invalid/absent usage falls back to output characters and ignores image/tool-result data", () => {
	const content = [{ type: "text", text: "x".repeat(40) }, { type: "thinking", thinking: "y".repeat(80) }, { type: "toolCall", arguments: { n: 1 } }, { type: "image", data: "z".repeat(1_000) }, { type: "toolResult", text: "z".repeat(1_000) }];
	for (const output of [undefined, 0, -1, NaN, Infinity, "100"]) assert.equal(messageOutputTokens({ usage: { output }, content }), 32);
	assert.equal(messageOutputTokens({ usage: { output: 123 }, content }), 123);
	const circular: { self?: unknown } = {}; circular.self = circular;
	assert.equal(messageOutputTokens({ content: [{ type: "toolCall", arguments: circular }] }), 0);
	assert.equal(updateTokenStream(createTokenState(), "m", { type: "text_delta", contentIndex: -1, delta: "xxxx" }).actual, 0);
});

test("easing matches the upstream cadence", () => {
	assert.equal(easeTokenCount(0, 1_000, 50), 283);
	assert.equal(easeTokenCount(997, 1_000, 50), 998);
	assert.equal(easeTokenCount(999, 1_000, 5_000), 1_000);
	assert.equal(easeTokenCount(500, 400, 50), 472);
	assert.equal(easeTokenCount(42, 42, 50), 42);
});
