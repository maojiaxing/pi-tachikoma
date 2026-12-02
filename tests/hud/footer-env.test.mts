/** Regression: explicit HERDR_ENV overrides automatic Herdr Core terminal detection. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { resolve } from "node:path";
import { installFakeTimers } from "../support/fake-timers.mts";
import { createTestHarness } from "../support/harness.mts";

type FooterComponent = {
	invalidate(): void;
	dispose?(): void;
	render(width: number): string[];
};
type FooterTheme = { fg(color: string, text: string): string };
type FooterData = {
	getGitBranch(): string;
	getAvailableProviderCount(): number;
	onBranchChange(callback: () => void): () => void;
};
type FooterFactory = (
	tui: { requestRender(): void },
	theme: FooterTheme,
	footerData: FooterData,
) => FooterComponent;

async function createFixture(
	testContext: TestContext,
	environmentValue: string | undefined,
	terminalMarkers: { id?: string; socket?: string } = {},
) {
	const environment = {
		HERDR_ENV: environmentValue,
		HC_TERMINAL_ID: terminalMarkers.id,
		HC_TERMINAL_SOCKET: terminalMarkers.socket,
	};
	const previousEnvironment = Object.keys(environment).map((name) => [name, process.env[name]] as const);
	const harness = createTestHarness();
	const timers = installFakeTimers();
	let footer: FooterComponent | undefined;
	let branchSubscriptions = 0;
	let directoryReads = 0;
	let modelReads = 0;
	testContext.after(() => {
		try { footer?.dispose?.(); }
		finally {
			timers.restore();
			for (const [name, value] of previousEnvironment) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			harness.dispose();
		}
	});
	for (const [name, value] of Object.entries(environment)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}

	const theme: FooterTheme = { fg: (_color, text) => text };
	const tui = { requestRender() {} };
	const footerData: FooterData = {
		getGitBranch: () => "main",
		getAvailableProviderCount: () => 1,
		onBranchChange(_callback) {
			branchSubscriptions++;
			return () => { branchSubscriptions--; };
		},
	};
	const cwd = resolve("footer-env-fixture");
	const context = {
		hasUI: true,
		mode: "tui",
		cwd,
		get model() {
			modelReads++;
			return { id: "test-model", provider: "test-provider", reasoning: true };
		},
		thinkingLevel: "high",
		sessionManager: {
			getCwd() { directoryReads++; return cwd; },
			getSessionName: () => undefined,
		},
		ui: {
			theme,
			setFooter(factory: FooterFactory) {
				footer?.dispose?.();
				footer = factory(tui, theme, footerData);
			},
		},
	};
	type SessionHandler = (event: unknown, sessionContext: typeof context) => void;
	const handlers = new Map<string, SessionHandler>();
	const { default: extension } = await import(harness.copyExtension("footer.ts", "footer.ts"));
	extension({
		on(event: string, handler: SessionHandler) {
			handlers.set(event, handler);
		},
	});
	const startSession = () => {
		const handler = handlers.get("session_start");
		assert.ok(handler, "footer must register session_start");
		handler({}, context);
	};
	startSession();
	return {
		timers,
		startSession,
		render(width = 120) {
			assert.ok(footer, "footer must be installed");
			return footer.render(width);
		},
		branchSubscriptionCount: () => branchSubscriptions,
		directoryReadCount: () => directoryReads,
		modelReadCount: () => modelReads,
	};
}

for (const value of [undefined, "", "0", "2", "true", "01"]) {
	test(`footer stays visible when HERDR_ENV is ${value === undefined ? "unset" : JSON.stringify(value)}`, async (testContext) => {
		const fixture = await createFixture(testContext, value);
		const lines = fixture.render();
		assert.equal(lines.length, 1);
		assert.match(lines[0], /footer-env-fixture \(main\)/);
		assert.doesNotMatch(lines[0], /test-model/, "model and thinking level moved to the top border HUD");
		assert.equal(fixture.timers.active.size, 1);
		assert.equal(fixture.branchSubscriptionCount(), 1);
		assert.doesNotThrow(() => fixture.timers.tick());
	});
}

test("HERDR_ENV=1 removes the footer without blank rows, polling or metadata reads", async (testContext) => {
	const fixture = await createFixture(testContext, "1");
	for (let width = 1; width <= 160; width++) {
		assert.deepEqual(fixture.render(width), [], `hidden footer width ${width}`);
	}
	assert.equal(fixture.timers.active.size, 0);
	assert.equal(fixture.branchSubscriptionCount(), 0);
	assert.equal(fixture.directoryReadCount(), 0);
	assert.equal(fixture.modelReadCount(), 0);
});

test("session recreation rechecks HERDR_ENV and disposes the previous visible footer", async (testContext) => {
	const fixture = await createFixture(testContext, "1");
	assert.deepEqual(fixture.render(), []);
	process.env.HERDR_ENV = "0";
	fixture.startSession();
	assert.match(fixture.render()[0], /footer-env-fixture \(main\)/);
	assert.equal(fixture.timers.active.size, 1);
	assert.equal(fixture.branchSubscriptionCount(), 1);
	process.env.HERDR_ENV = "1";
	fixture.startSession();
	assert.deepEqual(fixture.render(), []);
	assert.equal(fixture.timers.active.size, 0);
	assert.equal(fixture.branchSubscriptionCount(), 0);
});

for (const value of ["", "0", "2", "true", "01"]) {
	test(`explicit HERDR_ENV=${JSON.stringify(value)} keeps the footer visible inside Herdr Core`, async (testContext) => {
		const fixture = await createFixture(testContext, value, { id: "t12", socket: "test-core-socket" });
		const lines = fixture.render();
		assert.equal(lines.length, 1);
		assert.match(lines[0], /footer-env-fixture \(main\)/);
		assert.doesNotMatch(lines[0], /test-model/);
		assert.equal(fixture.timers.active.size, 1);
		assert.equal(fixture.branchSubscriptionCount(), 1);
	});
}

for (const terminalMarkers of [
	{ id: "t12" },
	{ socket: "test-core-socket" },
	{ id: "", socket: "test-core-socket" },
	{ id: "t12", socket: "" },
	{ id: "", socket: "" },
]) {
	test(`incomplete Herdr Core markers keep the footer visible: ${JSON.stringify(terminalMarkers)}`, async (testContext) => {
		const fixture = await createFixture(testContext, undefined, terminalMarkers);
		const lines = fixture.render();
		assert.equal(lines.length, 1);
		assert.match(lines[0], /footer-env-fixture \(main\)/);
		assert.equal(fixture.timers.active.size, 1);
		assert.equal(fixture.branchSubscriptionCount(), 1);
	});
}

test("both Herdr Core markers automatically hide the footer when HERDR_ENV is unset", async (testContext) => {
	const fixture = await createFixture(testContext, undefined, { id: "t12", socket: "test-core-socket" });
	for (let width = 1; width <= 160; width++) {
		assert.deepEqual(fixture.render(width), [], `automatically hidden footer width ${width}`);
	}
	assert.equal(fixture.timers.active.size, 0);
	assert.equal(fixture.branchSubscriptionCount(), 0);
	assert.equal(fixture.directoryReadCount(), 0);
	assert.equal(fixture.modelReadCount(), 0);
});

test("session recreation rechecks Herdr Core markers and disposes the visible footer", async (testContext) => {
	const fixture = await createFixture(testContext, undefined, { id: "t12", socket: "test-core-socket" });
	assert.deepEqual(fixture.render(), []);
	delete process.env.HC_TERMINAL_SOCKET;
	fixture.startSession();
	assert.match(fixture.render()[0], /footer-env-fixture \(main\)/);
	assert.equal(fixture.timers.active.size, 1);
	assert.equal(fixture.branchSubscriptionCount(), 1);
	process.env.HC_TERMINAL_SOCKET = "test-core-socket";
	fixture.startSession();
	assert.deepEqual(fixture.render(), []);
	assert.equal(fixture.timers.active.size, 0);
	assert.equal(fixture.branchSubscriptionCount(), 0);
});
