/** Unit tests for lexical secret redaction (PEM keys, URIs, structured JSON) and sensitive file/command guards. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isSensitiveDumpCommand,
	isSensitiveFilePath,
	redactContextMessages,
	redactJsonValue,
	redactSecrets,
} from "../../src/lonewolf/redaction.ts";

test("redactSecrets masks PEM private key blocks including truncated blocks", () => {
	const beginLine = ["-----BEG", "IN RSA PRIV", "ATE KEY-----"].join("");
	const endLine = ["-----EN", "D RSA PRIV", "ATE KEY-----"].join("");
	const full = `Header\n${beginLine}\nMIIEpAIBAAKCAQEA1234567890\nABCDEF==\n${endLine}\nFooter`;
	const redacted = redactSecrets(full);
	assert.match(redacted, /Header\n\[REDACTED_PRIVATE_KEY\]\nFooter/);
	assert.doesNotMatch(redacted, /MIIEpAIBAAKCAQEA/);

	const truncated = `Start\n${beginLine}\nMIIEpAIBAAKCAQEA_TRUNCATED`;
	const redactedTrunc = redactSecrets(truncated);
	assert.equal(redactedTrunc, "Start\n[REDACTED_PRIVATE_KEY]");

	// Non-private PEM certificate stays intact
	const cert = "-----BEGIN CERTIFICATE-----\nMIIBIjAN\n-----END CERTIFICATE-----";
	assert.equal(redactSecrets(cert), cert);
});

test("redactSecrets masks passwords in database and HTTP URIs without breaking benign URLs", () => {
	const dbUri = `postgres://admin:${["s3cr", "etPw99"].join("")}@db.internal:5432/prod`;
	const mongoUri = `mongodb+srv://svc:${["myPass", "Word88"].join("")}@cluster0.example.net/app?retryWrites=true`;
	const httpAuth = `https://ci:${["tok", "enVal12345"].join("")}@registry.internal/pkg`;
	const safeUrl = "https://example.com/docs/path?q=1";
	const safeDb = "postgres://localhost:5432/dev";

	assert.equal(redactSecrets(dbUri), "postgres://admin:[REDACTED]@db.internal:5432/prod");
	assert.equal(redactSecrets(mongoUri), "mongodb+srv://svc:[REDACTED]@cluster0.example.net/app?retryWrites=true");
	assert.equal(redactSecrets(httpAuth), "https://ci:[REDACTED]@registry.internal/pkg");
	assert.equal(redactSecrets(safeUrl), safeUrl);
	assert.equal(redactSecrets(safeDb), safeDb);
});

test("redactJsonValue recursively redacts strings and returns changed=false when clean", () => {
	const clean = { ok: true, count: 3, nested: ["a", "b"] };
	const cleanRes = redactJsonValue(clean);
	assert.equal(cleanRes.changed, false);
	assert.equal(cleanRes.value, clean);

	const fakeKey = ["sk", "proj", "1234567890abcdef12345678"].join("-");
	const dirty = { status: "ok", logs: [`used ${fakeKey}`, "normal line"], meta: { url: "redis://user:myRedisPass9@127.0.0.1:6379" } };
	const dirtyRes = redactJsonValue(dirty);
	assert.equal(dirtyRes.changed, true);
	assert.deepEqual(dirtyRes.value, {
		status: "ok",
		logs: ["used [REDACTED_KEY]", "normal line"],
		meta: { url: "redis://user:[REDACTED]@127.0.0.1:6379" },
	});
});

test("redactSecrets masks short provider key prefixes like sk-proj-{} without breaking generic short sk- IDs", () => {
	const skProj = ["sk", "-proj-"].join("");
	const skAnt = ["sk", "-ant-"].join("");
	const skSvc = ["sk", "-svcacct-"].join("");
	const skAdmin = ["sk", "-admin-"].join("");
	const bearerKw = ["Bea", "rer"].join("");
	const bearerTok = ["super_secret_", "token_"].join("");

	assert.equal(redactSecrets(`format!("使用 ${skProj}{} 测试", "x".repeat(24))`), 'format!("使用 [REDACTED_KEY]{} 测试", "x".repeat(24))');
	assert.equal(redactSecrets(`key=${skProj}short`), "key=[REDACTED_KEY]");
	assert.equal(redactSecrets(`key=${skAnt}{}`), "key=[REDACTED_KEY]{}");
	assert.equal(redactSecrets(`key=${skSvc}test`), "key=[REDACTED_KEY]");
	assert.equal(redactSecrets(`key=${skAdmin}01`), "key=[REDACTED_KEY]");
	assert.equal(redactSecrets(`format!("${bearerKw} ${bearerTok}{}", "x".repeat(20))`), 'format!("Bearer [REDACTED_TOKEN]{}", "x".repeat(20))');

	// Idempotent on second pass
	const once = redactSecrets(`${skProj}{} and ${bearerKw} ${bearerTok}{}`);
	assert.equal(once, "[REDACTED_KEY]{} and Bearer [REDACTED_TOKEN]{}");
	assert.equal(redactSecrets(once), once);

	// Generic short sk- identifiers remain untouched while 16+ char suffixes are redacted
	const benign = "locale=sk-SK sortKey=sk-item-1";
	assert.equal(redactSecrets(benign), benign);
	const longGeneric = ["sk", "1234567890abcdef"].join("-");
	assert.equal(redactSecrets(`token ${longGeneric}`), "token [REDACTED_KEY]");
});

test("redactContextMessages redacts assistant toolCall arguments, assistant text/thinking, user, toolResult, and summaries", () => {
	const skProj = ["sk", "-proj-"].join("");
	const bearerKw = ["Bea", "rer"].join("");
	const bearerTok = ["super_secret_", "token_"].join("");

	const cleanMessages = [
		{ role: "system", content: "You are helpful." },
		{ role: "user", content: "Run tests" },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "safe thought", thinkingSignature: "sig-keep" },
				{ type: "toolCall", id: "c1", name: "codemode", arguments: { code: "console.log('ok')" } },
			],
		},
	];
	const cleanRes = redactContextMessages(cleanMessages);
	assert.equal(cleanRes.changed, false);
	assert.equal(cleanRes.messages, cleanMessages);

	const dirtyMessages = [
		{ role: "system", content: `system keeps ${skProj}{}` },
		{ role: "user", content: `check ${skProj}abc` },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: `thought with ${skProj}xyz`, thinkingSignature: "sig-drop" },
				{ type: "text", text: `found ${skProj}123` },
				{
					type: "toolCall",
					id: "c2",
					name: "codemode",
					arguments: {
						code: `format!("使用 ${skProj}{} 测试") && format!("${bearerKw} ${bearerTok}{}")`,
						displaySummary: "update tests",
					},
				},
				{
					type: "toolCall",
					id: "c3",
					name: "raw_tool",
					arguments: `{"raw":"${skProj}{}"}`,
				},
			],
		},
		{ role: "toolResult", content: [{ type: "text", text: `out ${skProj}{}` }] },
		{ role: "bashExecution", command: `echo ${skProj}123`, output: `${bearerKw} ${bearerTok}123` },
		{ role: "compactionSummary", summary: `summary ${skProj}456` },
	];
	const dirtyRes = redactContextMessages(dirtyMessages);
	assert.equal(dirtyRes.changed, true);
	// Original messages are not mutated
	const originalAssistantContent = dirtyMessages[2].content as Array<{ arguments: { code: string } }>;
	assert.ok(originalAssistantContent[2].arguments.code.includes(skProj));
	// System message untouched
	assert.equal(dirtyRes.messages[0], dirtyMessages[0]);
	// User message redacted
	assert.equal(dirtyRes.messages[1].content, "check [REDACTED_KEY]");
	// Assistant thinking drops signature when modified, text and toolCall arguments redacted
	const assistantContent = dirtyRes.messages[2].content as Array<Record<string, unknown>>;
	assert.deepEqual(assistantContent[0], { type: "thinking", thinking: "thought with [REDACTED_KEY]" });
	assert.equal(assistantContent[1].text, "found [REDACTED_KEY]");
	assert.deepEqual(assistantContent[2].arguments, {
		code: 'format!("使用 [REDACTED_KEY]{} 测试") && format!("Bearer [REDACTED_TOKEN]{}")',
		displaySummary: "update tests",
	});
	assert.equal(assistantContent[3].arguments, '{"raw":"[REDACTED_KEY]{}"}');
	// Tool result, bashExecution, and summary redacted
	assert.equal((dirtyRes.messages[3].content as Array<{ text: string }>)[0].text, "out [REDACTED_KEY]{}");
	assert.equal((dirtyRes.messages[4] as { command: string }).command, "echo [REDACTED_KEY]");
	assert.equal((dirtyRes.messages[4] as { output: string }).output, "Bearer [REDACTED_TOKEN]");
	assert.equal((dirtyRes.messages[5] as { summary: string }).summary, "summary [REDACTED_KEY]");
});

test("isSensitiveFilePath blocks high-risk files, allows benign templates, and respects whitelist", () => {
	const rsaFile = ["id_", "rsa"].join("");
	const edFile = ["id_", "ed25519"].join("");

	// Blocked by default
	assert.ok(isSensitiveFilePath(".env"));
	assert.ok(isSensitiveFilePath("./.env.local"));
	assert.ok(isSensitiveFilePath("/app/config/.env.production"));
	assert.ok(isSensitiveFilePath(`/home/user/.ssh/${rsaFile}`));
	assert.ok(isSensitiveFilePath(`/home/user/.ssh/${edFile}`));
	assert.ok(isSensitiveFilePath("certs/server.key"));
	assert.ok(isSensitiveFilePath("certs/client.pem"));
	assert.ok(isSensitiveFilePath("/root/.aws/credentials"));
	assert.ok(isSensitiveFilePath(".npmrc"));
	assert.ok(isSensitiveFilePath("/home/user/.kube/config"));
	assert.ok(isSensitiveFilePath("/root/.pi/agent/auth.json"));

	// Benign templates, public keys, and normal source files are allowed
	assert.equal(isSensitiveFilePath(".env.example"), undefined);
	assert.equal(isSensitiveFilePath("config/.env.sample"), undefined);
	assert.equal(isSensitiveFilePath(".env.template"), undefined);
	assert.equal(isSensitiveFilePath(`/home/user/.ssh/${rsaFile}.pub`), undefined);
	assert.equal(isSensitiveFilePath("src/config.ts"), undefined);
	assert.equal(isSensitiveFilePath("package.json"), undefined);

	// Whitelist allows exact path, basename, or wildcard glob
	const whitelist = [".env.test", "fixtures/*.key", "dev/.npmrc"];
	assert.equal(isSensitiveFilePath("apps/web/.env.test", whitelist), undefined);
	assert.equal(isSensitiveFilePath("fixtures/mock-tls.key", whitelist), undefined);
	assert.equal(isSensitiveFilePath("/repo/dev/.npmrc", whitelist), undefined);
	assert.ok(isSensitiveFilePath(".env.production", whitelist));
});

test("isSensitiveDumpCommand blocks credential dumps while allowing normal shell commands", () => {
	const rsaFile = ["id_", "rsa"].join("");

	assert.ok(isSensitiveDumpCommand("env"));
	assert.ok(isSensitiveDumpCommand("printenv"));
	assert.ok(isSensitiveDumpCommand("echo ok && printenv"));
	assert.ok(isSensitiveDumpCommand("Get-ChildItem Env:"));
	assert.ok(isSensitiveDumpCommand("cat .env"));
	assert.ok(isSensitiveDumpCommand(`head -n 20 ~/.ssh/${rsaFile}`));
	assert.ok(isSensitiveDumpCommand("grep FOO .env.production"));

	// Benign commands allowed
	assert.equal(isSensitiveDumpCommand("env NODE_ENV=test npm test"), undefined);
	assert.equal(isSensitiveDumpCommand("printenv PATH"), undefined);
	assert.equal(isSensitiveDumpCommand("cat .env.example"), undefined);
	assert.equal(isSensitiveDumpCommand("cat src/lonewolf/register.ts"), undefined);
	assert.equal(isSensitiveDumpCommand("git status && npm test"), undefined);

	// Respects whitelist
	assert.equal(isSensitiveDumpCommand("cat .env.test", [".env.test"]), undefined);
});
