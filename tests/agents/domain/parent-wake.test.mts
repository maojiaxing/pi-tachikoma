/** When a message that wakes the parent is sent, by the events of the parent's run alone. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ParentWake } from "../../../src/agents/domain/parent-wake.ts";

type Handler = (event: { toolResults: unknown[] }) => void;

/** The gate with the run events it listens for, fired by name. */
function createWake() {
	const handlers = new Map<string, Handler[]>();
	const wake = new ParentWake({ on: (name: string, handler: Handler) => { handlers.set(name, [...handlers.get(name) ?? [], handler]); return () => {}; } } as unknown as ConstructorParameters<typeof ParentWake>[0]);
	const sent: string[] = [];
	return {
		wake, sent,
		send: (label: string): void => wake.send(() => { sent.push(label); }),
		fire: (name: string, toolResults: unknown[] = []): void => { for (const handler of handlers.get(name) ?? []) handler({ toolResults }); },
	};
}

test("a message is sent at once while the parent is idle or in the middle of a run", () => {
	const gate = createWake();
	gate.send("idle");
	gate.fire("turn_start");
	gate.send("during a turn");
	gate.fire("turn_end", [{ toolName: "read" }]);
	gate.send("between tool turns");
	assert.deepEqual(gate.sent, ["idle", "during a turn", "between tool turns"]);
});

test("a message that arrives while the run is ending waits until the run has settled", () => {
	const gate = createWake();
	gate.fire("turn_start");
	gate.fire("turn_end");
	gate.send("after the last turn");
	gate.fire("agent_end");
	gate.send("after the run ended");
	assert.deepEqual(gate.sent, []);
	gate.fire("agent_settled");
	assert.deepEqual(gate.sent, ["after the last turn", "after the run ended"]);
	gate.send("idle again");
	assert.deepEqual(gate.sent, ["after the last turn", "after the run ended", "idle again"]);
});

test("a run that ended early, after a turn with tool calls, also holds messages until it has settled", () => {
	const gate = createWake();
	gate.fire("turn_start");
	gate.fire("turn_end", [{ toolName: "read" }]);
	gate.fire("agent_end");
	gate.send("late");
	assert.deepEqual(gate.sent, []);
	gate.fire("agent_settled");
	assert.deepEqual(gate.sent, ["late"]);
});

test("a run that continues after its apparent last turn takes the waiting messages at its next turn", () => {
	const gate = createWake();
	gate.fire("turn_start");
	gate.fire("turn_end");
	gate.send("held");
	gate.fire("turn_start");
	assert.deepEqual(gate.sent, ["held"]);
});

test("one failed send does not keep the others waiting, and a reset forgets what waits", () => {
	const gate = createWake();
	gate.fire("turn_end");
	gate.wake.send(() => { throw new Error("the conversation was replaced"); });
	gate.send("second");
	gate.fire("agent_settled");
	assert.deepEqual(gate.sent, ["second"]);

	gate.fire("turn_end");
	gate.send("for a conversation that is gone");
	gate.wake.reset();
	gate.fire("agent_settled");
	gate.send("new conversation");
	assert.deepEqual(gate.sent, ["second", "new conversation"]);
});
