/** Unit tests for lexical secret redaction (PEM keys, URIs, structured JSON) and sensitive file/command guards. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isSensitiveDumpCommand,
	isSensitiveFilePath,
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
