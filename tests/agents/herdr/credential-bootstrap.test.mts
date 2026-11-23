/** Bootstrap transport is one-use and keeps parent identities out of a new Core child. */
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createCredentialBootstrap, readCredentialBootstrap } from "../../../src/agents/backends/herdr/credential-bootstrap.ts";

test("Core bootstrap forwards caller auth without inheriting parent terminal or agent ownership", async (testContext) => {
	const id = randomUUID();
	const auth = { provider: "fixture", apiKey: "disposable-" + randomUUID() };
	const channel = await createCredentialBootstrap(id, {
		CALLER_ONLY: "caller 中文", OPENAI_API_KEY: auth.apiKey, HC_TERMINAL_ID: "t9", HC_TERMINAL_SOCKET: "parent-endpoint",
		HC_SOCKET: "parent-socket", HERDR_ENV: "1", PI_SESSION_ID: "parent-pi", PI_PROVIDER: "parent-provider", TERM: "parent-term", COLORTERM: "parent-color",
		PI_CONTEXT_METER_CORE_CHILD: "parent.json", PI_SUBAGENT_ID: "another-host-parent", PI_SUBAGENT_ACTIVITY_FILE: "foreign.json",
		PI_HERDR_AGENTS_SESSION: "foreign-session", PI_DENY_TOOLS: "parent-only", PI_ENTRYPOINT: "foreign-entry",
	}, auth);
	testContext.after(() => channel.close());
	const forwarded = await readCredentialBootstrap(channel.socket, id);
	assert.deepEqual(forwarded.environment, { CALLER_ONLY: "caller 中文", OPENAI_API_KEY: auth.apiKey });
	assert.equal(forwarded.runtimeAuth?.apiKey === auth.apiKey, true);
	await assert.rejects(readCredentialBootstrap(channel.socket, id), "a credential channel must not be replayed");
});

test("a wrong launch nonce cannot acquire or consume the Core bootstrap", async (testContext) => {
	const id = randomUUID();
	const channel = await createCredentialBootstrap(id, { CALLER_ONLY: "fixture" });
	testContext.after(() => channel.close());
	await assert.rejects(readCredentialBootstrap(channel.socket, randomUUID()));
	assert.equal((await readCredentialBootstrap(channel.socket, id)).environment.CALLER_ONLY, "fixture");
});

test("closing a bootstrap destroys idle clients as well as its listener", async () => {
	const channel = await createCredentialBootstrap(randomUUID(), { CALLER_ONLY: "fixture" });
	const client = createConnection(channel.socket);
	client.on("error", () => {});
	await new Promise<void>((resolve) => client.once("connect", resolve));
	channel.close();
	await new Promise<void>((resolve) => client.once("close", () => resolve()));
	assert.equal(client.destroyed, true);
});
