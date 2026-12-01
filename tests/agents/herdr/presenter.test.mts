/** Desktop panels are external; the Core backend can only ask to open an agent it owns. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createHerdrPresenter } from "../../../src/agents/backends/herdr/presenter.ts";
import type { AgentHandle, SuiteActions, SuiteSnapshot } from "../../../src/agents/contracts.ts";
import { releaseSuiteState, suiteStateFor } from "../../../src/agents/core/registry.ts";

test("only an explicit open of this session's Core terminal reaches the external desktop plugin", async (t) => {
	const id = randomUUID(), state = suiteStateFor(id);
	const ctx = { sessionManager: { getSessionId: () => id } } as ExtensionContext;
	const otherId = randomUUID(), otherCtx = { sessionManager: { getSessionId: () => otherId } } as ExtensionContext;
	const handle: AgentHandle & { terminalAddress: string } = { id: "worker", terminalAddress: "t27",
		async deliver() {}, async stop() {}, async interrupt() {}, onEvent: () => () => {}, settled: Promise.resolve({ status: "completed", text: "ok" }) };
	state.handles.set(handle.id, handle);
	t.after(() => { state.handles.delete(handle.id); releaseSuiteState(id); releaseSuiteState(otherId); });
	const requests: string[] = [];
	const presenter = createHerdrPresenter(async terminal => { requests.push(terminal); return true; });
	const snapshot: SuiteSnapshot = { agents: [] }, actions = {} as SuiteActions;
	presenter.update(snapshot, ctx);
	assert.equal(await presenter.open({ list: "tasks" }, snapshot, actions, ctx), false);
	assert.equal(await presenter.open({ agent: handle.id }, snapshot, actions, otherCtx), false);
	assert.deepEqual(requests, []);
	assert.equal(await presenter.open({ agent: handle.id }, snapshot, actions, ctx), true);
	presenter.dispose();
	assert.deepEqual(requests, ["t27"]);
	for (const unavailable of [async () => false, async () => { throw new Error("Unknown desktop command"); }]) {
		const optional = createHerdrPresenter(unavailable);
		assert.equal(await optional.open({ agent: handle.id }, snapshot, actions, ctx), false);
		optional.dispose();
	}
	assert.equal(state.handles.get(handle.id), handle, "failed navigation leaves the running handle alone");
});
