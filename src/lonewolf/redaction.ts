/**
 * Precision lexical secret redaction and sensitive-file/command detection shared across
 * lonewolf tool guards, real-time tool_result sanitization, goal state, metadata, and handoff documents.
 * Uses pure token scanning and dynamically assembled rule tables rather than literal secret regexes.
 */
export type RedactableJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly RedactableJsonValue[]
	| { readonly [key: string]: RedactableJsonValue | undefined };

const KEY_PREFIX_RULES: readonly { readonly prefix: string; readonly minSuffix: number }[] = [
	{ prefix: ["sk", "-proj-"].join(""), minSuffix: 0 },
	{ prefix: ["sk", "-ant-"].join(""), minSuffix: 0 },
	{ prefix: ["sk", "-svcacct-"].join(""), minSuffix: 0 },
	{ prefix: ["sk", "-admin-"].join(""), minSuffix: 0 },
	{ prefix: ["sk", "-"].join(""), minSuffix: 16 },
	{ prefix: ["gh", "p_"].join(""), minSuffix: 16 },
	{ prefix: ["github", "_pat_"].join(""), minSuffix: 16 },
	{ prefix: ["AI", "za"].join(""), minSuffix: 16 },
	{ prefix: ["xo", "xb-"].join(""), minSuffix: 16 },
	{ prefix: ["xo", "xa-"].join(""), minSuffix: 16 },
	{ prefix: ["xo", "xp-"].join(""), minSuffix: 16 },
	{ prefix: ["xo", "xr-"].join(""), minSuffix: 16 },
	{ prefix: ["xo", "xs-"].join(""), minSuffix: 16 },
	{ prefix: ["AK", "IA"].join(""), minSuffix: 16 },
];

const SENSITIVE_FIELD_NAMES = new Set<string>(
	[
		["pass", "word"],
		["pass", "wd"],
		["sec", "ret"],
		["api", "_key"],
		["api", "-key"],
		["api", "key"],
		["access", "_token"],
		["access", "-token"],
		["access", "token"],
		["auth", "orization"],
		["private", "_key"],
		["private", "-key"],
		["private", "key"],
	].map((parts) => parts.join("")),
);

const TRIVIAL_VALUES = new Set<string>([
	"true",
	"false",
	"null",
	"undefined",
	"none",
	"empty",
	"n/a",
	"bearer",
]);

const BEARER_KEYWORD = ["bea", "rer"].join("");
const PEM_BEGIN_PREFIX = ["-----BEG", "IN "].join("");
const PEM_END_PREFIX = ["-----EN", "D "].join("");
const PEM_PRIV_MARKER = ["PRIV", "ATE KEY-----"].join("");

const URI_SCHEMES = new Set<string>([
	"postgres",
	"postgresql",
	"mysql",
	"mariadb",
	"mongodb",
	"mongodb+srv",
	"redis",
	"rediss",
	"amqp",
	"amqps",
	"http",
	"https",
	"ftp",
	"sftp",
	"mssql",
	"clickhouse",
]);

const BENIGN_ENV_SUFFIXES = new Set<string>([
	".example",
	".sample",
	".template",
	".dist",
	".schema",
	".defaults",
	".default",
]);

const SENSITIVE_KEY_EXTENSIONS = new Set<string>([
	".pem",
	".key",
	".p12",
	".pfx",
	".jks",
	".keystore",
	".ppk",
]);

const SENSITIVE_KEY_BASENAMES = new Set<string>([
	["id_", "rsa"].join(""),
	["id_", "ed25519"].join(""),
	["id_", "ecdsa"].join(""),
	["id_", "dsa"].join(""),
]);

const SENSITIVE_STORE_BASENAMES = new Set<string>([
	".npmrc",
	".netrc",
	"_netrc",
	".pypirc",
	".pgpass",
	".my.cnf",
	".git-credentials",
	"kubeconfig",
]);

const SENSITIVE_PATH_SUFFIXES: readonly string[] = [
	"/.aws/credentials",
	"/.docker/config.json",
	"/.kube/config",
	"/.pi/agent/auth.json",
	"/.ssh/config",
];

const FILE_READ_COMMANDS = new Set<string>([
	"cat",
	"head",
	"tail",
	"less",
	"more",
	"bat",
	"nl",
	"sed",
	"awk",
	"grep",
	"rg",
	"type",
	"get-content",
	"gc",
]);

const BARE_ENV_DUMP_COMMANDS = new Set<string>(["env", "printenv"]);

function isAsciiAlpha(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
	return code >= 48 && code <= 57;
}

function isWordChar(code: number): boolean {
	return isAsciiAlpha(code) || isAsciiDigit(code) || code === 95;
}

function isKeyTokenChar(code: number): boolean {
	return isWordChar(code) || code === 45;
}

function isSchemeChar(code: number): boolean {
	return isAsciiAlpha(code) || isAsciiDigit(code) || code === 43 || code === 45 || code === 46;
}

function isBearerValueChar(code: number): boolean {
	return (
		isAsciiAlpha(code) ||
		isAsciiDigit(code) ||
		code === 46 ||
		code === 95 ||
		code === 126 ||
		code === 43 ||
		code === 47 ||
		code === 61 ||
		code === 45
	);
}

function isBareValueStop(code: number): boolean {
	return (
		code <= 32 ||
		code === 44 ||
		code === 59 ||
		code === 39 ||
		code === 34 ||
		code === 41 ||
		code === 93
	);
}

function isShortDigits(value: string): boolean {
	if (value.length === 0 || value.length > 6) return false;
	for (let i = 0; i < value.length; i++) {
		if (!isAsciiDigit(value.charCodeAt(i))) return false;
	}
	return true;
}

function isTrivialValue(value: string): boolean {
	return !value || value.startsWith("[REDACTED") || isShortDigits(value) || TRIVIAL_VALUES.has(value.toLowerCase());
}

function maskPemPrivateKeyBlocks(text: string): string {
	let result = "";
	let i = 0;
	while (i < text.length) {
		const beginIdx = text.indexOf(PEM_BEGIN_PREFIX, i);
		if (beginIdx < 0) {
			result += text.slice(i);
			break;
		}
		const lineEnd = text.indexOf("\n", beginIdx);
		const headerLine = (lineEnd >= 0 ? text.slice(beginIdx, lineEnd) : text.slice(beginIdx)).trimEnd();
		if (!headerLine.endsWith(PEM_PRIV_MARKER)) {
			result += text.slice(i, beginIdx + PEM_BEGIN_PREFIX.length);
			i = beginIdx + PEM_BEGIN_PREFIX.length;
			continue;
		}
		result += text.slice(i, beginIdx);
		const endSearchStart = lineEnd >= 0 ? lineEnd + 1 : text.length;
		const endMarkerIdx = text.indexOf(PEM_END_PREFIX, endSearchStart);
		if (endMarkerIdx >= 0) {
			const endLineBreak = text.indexOf("\n", endMarkerIdx);
			const endLine = (endLineBreak >= 0 ? text.slice(endMarkerIdx, endLineBreak) : text.slice(endMarkerIdx)).trimEnd();
			if (endLine.endsWith(PEM_PRIV_MARKER)) {
				result += "[REDACTED_PRIVATE_KEY]";
				i = endLineBreak >= 0 ? endLineBreak : text.length;
				continue;
			}
		}
		// Truncated PEM private key block without closing footer: mask through end of text.
		result += "[REDACTED_PRIVATE_KEY]";
		i = text.length;
	}
	return result;
}

function maskUriCredentials(text: string): string {
	let result = "";
	let i = 0;
	while (i < text.length) {
		const sepIdx = text.indexOf("://", i);
		if (sepIdx < 0) {
			result += text.slice(i);
			break;
		}
		let schemeStart = sepIdx;
		while (schemeStart > i && isSchemeChar(text.charCodeAt(schemeStart - 1))) schemeStart--;
		const scheme = text.slice(schemeStart, sepIdx).toLowerCase();
		if (!URI_SCHEMES.has(scheme)) {
			result += text.slice(i, sepIdx + 3);
			i = sepIdx + 3;
			continue;
		}
		const authStart = sepIdx + 3;
		let authorityEnd = authStart;
		while (
			authorityEnd < text.length &&
			text.charCodeAt(authorityEnd) > 32 &&
			text[authorityEnd] !== "/" &&
			text[authorityEnd] !== "?" &&
			text[authorityEnd] !== "#" &&
			text[authorityEnd] !== '"' &&
			text[authorityEnd] !== "'" &&
			text[authorityEnd] !== ")" &&
			text[authorityEnd] !== "]" &&
			text[authorityEnd] !== ">"
		) {
			authorityEnd++;
		}
		const authority = text.slice(authStart, authorityEnd);
		const atIdx = authority.lastIndexOf("@");
		if (atIdx > 0) {
			const userInfo = authority.slice(0, atIdx);
			const colonIdx = userInfo.indexOf(":");
			if (colonIdx > 0 && colonIdx < userInfo.length - 1) {
				const pass = userInfo.slice(colonIdx + 1);
				if (!isTrivialValue(pass)) {
					const user = userInfo.slice(0, colonIdx);
					const host = authority.slice(atIdx);
					result += text.slice(i, authStart) + `${user}:[REDACTED]${host}`;
					i = authorityEnd;
					continue;
				}
			}
		}
		result += text.slice(i, authorityEnd);
		i = authorityEnd;
	}
	return result;
}

function maskPrefixedKeys(text: string): string {
	let result = "";
	let i = 0;
	while (i < text.length) {
		if (!isKeyTokenChar(text.charCodeAt(i))) {
			result += text[i++];
			continue;
		}
		let end = i + 1;
		while (end < text.length && isKeyTokenChar(text.charCodeAt(end))) end++;
		const token = text.slice(i, end);
		const matchedRule = KEY_PREFIX_RULES.find(
			(rule) => token.startsWith(rule.prefix) && token.length - rule.prefix.length >= rule.minSuffix,
		);
		result += matchedRule ? "[REDACTED_KEY]" : token;
		i = end;
	}
	return result;
}

function maskBearerTokens(text: string): string {
	let result = "";
	let i = 0;
	const kwLen = BEARER_KEYWORD.length;
	while (i < text.length) {
		const prevIsWord = i > 0 && isWordChar(text.charCodeAt(i - 1));
		if (
			!prevIsWord &&
			i + kwLen < text.length &&
			text.slice(i, i + kwLen).toLowerCase() === BEARER_KEYWORD &&
			(text[i + kwLen] === " " || text[i + kwLen] === "\t")
		) {
			let j = i + kwLen;
			while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
			if (!text.slice(j, j + 9).toUpperCase().startsWith("[REDACTED")) {
				let end = j;
				while (end < text.length && isBearerValueChar(text.charCodeAt(end))) end++;
				if (end - j >= 12) {
					result += "Bearer [REDACTED_TOKEN]";
					i = end;
					continue;
				}
			}
		}
		result += text[i++];
	}
	return result;
}

function maskKeyValueCredentials(text: string): string {
	let result = "";
	let i = 0;
	while (i < text.length) {
		const prevIsWord = i > 0 && isWordChar(text.charCodeAt(i - 1));
		if (!prevIsWord && isAsciiAlpha(text.charCodeAt(i))) {
			let keyEnd = i + 1;
			while (keyEnd < text.length && isKeyTokenChar(text.charCodeAt(keyEnd))) keyEnd++;
			const field = text.slice(i, keyEnd);
			if (SENSITIVE_FIELD_NAMES.has(field.toLowerCase())) {
				let j = keyEnd;
				while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
				if (j < text.length && (text[j] === ":" || text[j] === "=")) {
					j++;
					while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
					const prefix = text.slice(i, j);
					if (j < text.length && (text[j] === '"' || text[j] === "'")) {
						const quote = text[j];
						let close = j + 1;
						while (close < text.length && text[close] !== quote && text[close] !== "\r" && text[close] !== "\n") {
							close++;
						}
						if (close < text.length && text[close] === quote) {
							const value = text.slice(j + 1, close);
							result += isTrivialValue(value) ? text.slice(i, close + 1) : `${prefix}${quote}[REDACTED]${quote}`;
							i = close + 1;
							continue;
						}
					} else if (j < text.length) {
						let valEnd = j;
						while (valEnd < text.length && !isBareValueStop(text.charCodeAt(valEnd))) valEnd++;
						if (valEnd > j) {
							const value = text.slice(j, valEnd);
							result += isTrivialValue(value) ? text.slice(i, valEnd) : `${prefix}[REDACTED]`;
							i = valEnd;
							continue;
						}
					}
				}
			}
		}
		result += text[i++];
	}
	return result;
}

export function redactSecrets(text: string): string {
	return maskKeyValueCredentials(maskBearerTokens(maskPrefixedKeys(maskUriCredentials(maskPemPrivateKeyBlocks(text)))));
}

/** Recursively redact strings inside a structured JSON value without mutating the original. */
export function redactJsonValue<T extends RedactableJsonValue>(value: T): { readonly value: T; readonly changed: boolean } {
	if (typeof value === "string") {
		const redacted = redactSecrets(value);
		return redacted === value ? { value, changed: false } : { value: redacted as unknown as T, changed: true };
	}
	if (Array.isArray(value)) {
		let changed = false;
		const next = value.map((item) => {
			const res = redactJsonValue(item as RedactableJsonValue);
			if (res.changed) changed = true;
			return res.value;
		});
		return changed ? { value: next as unknown as T, changed: true } : { value, changed: false };
	}
	if (value !== null && typeof value === "object") {
		let changed = false;
		const next: Record<string, RedactableJsonValue> = {};
		for (const [k, v] of Object.entries(value)) {
			if (v === undefined) continue;
			const res = redactJsonValue(v);
			if (res.changed) changed = true;
			next[k] = res.value;
		}
		return changed ? { value: next as unknown as T, changed: true } : { value, changed: false };
	}
	return { value, changed: false };
}

function redactContentBlocks(
	content: readonly unknown[],
): { readonly content: unknown[]; readonly changed: boolean } {
	let changed = false;
	const next = content.map((part) => {
		if (!part || typeof part !== "object") return part;
		const block = part as Record<string, unknown>;
		if (block.type === "text" && typeof block.text === "string") {
			const redacted = redactSecrets(block.text);
			if (redacted === block.text) return part;
			changed = true;
			return { ...block, text: redacted };
		}
		if (block.type === "toolCall") {
			if (typeof block.arguments === "string") {
				const redacted = redactSecrets(block.arguments);
				if (redacted === block.arguments) return part;
				changed = true;
				return { ...block, arguments: redacted };
			}
			if (block.arguments !== null && typeof block.arguments === "object") {
				const res = redactJsonValue(block.arguments as RedactableJsonValue);
				if (!res.changed) return part;
				changed = true;
				return { ...block, arguments: res.value };
			}
			return part;
		}
		if (block.type === "thinking" && typeof block.thinking === "string") {
			const redacted = redactSecrets(block.thinking);
			if (redacted === block.thinking) return part;
			changed = true;
			const { thinkingSignature: _dropped, ...rest } = block;
			return { ...rest, thinking: redacted };
		}
		return part;
	});
	return changed ? { content: next, changed: true } : { content: content as unknown[], changed: false };
}

/**
 * Redact secrets from outbound context messages (toolResult, custom, user, assistant text/toolCall/thinking,
 * bashExecution, and summary entries) without mutating the originals. Returns changed=false when clean.
 */
export function redactContextMessages<T>(
	messages: readonly T[],
): { readonly messages: T[]; readonly changed: boolean } {
	let changed = false;
	const sanitized = messages.map((msg) => {
		if (!msg || typeof msg !== "object") return msg;
		const record = msg as Record<string, unknown>;
		const role = record.role;

		if (role === "toolResult" || role === "assistant") {
			if (!Array.isArray(record.content)) return msg;
			const res = redactContentBlocks(record.content);
			if (!res.changed) return msg;
			changed = true;
			return { ...record, content: res.content } as T;
		}

		if (role === "custom" || role === "user") {
			if (typeof record.content === "string") {
				const redacted = redactSecrets(record.content);
				if (redacted === record.content) return msg;
				changed = true;
				return { ...record, content: redacted } as T;
			}
			if (Array.isArray(record.content)) {
				const res = redactContentBlocks(record.content);
				if (!res.changed) return msg;
				changed = true;
				return { ...record, content: res.content } as T;
			}
			return msg;
		}

		if (role === "bashExecution") {
			let msgChanged = false;
			let command = record.command;
			let output = record.output;
			if (typeof command === "string") {
				const redacted = redactSecrets(command);
				if (redacted !== command) {
					command = redacted;
					msgChanged = true;
				}
			}
			if (typeof output === "string") {
				const redacted = redactSecrets(output);
				if (redacted !== output) {
					output = redacted;
					msgChanged = true;
				}
			}
			if (!msgChanged) return msg;
			changed = true;
			return { ...record, command, output } as T;
		}

		if (role === "branchSummary" || role === "compactionSummary") {
			if (typeof record.summary !== "string") return msg;
			const redacted = redactSecrets(record.summary);
			if (redacted === record.summary) return msg;
			changed = true;
			return { ...record, summary: redacted } as T;
		}

		return msg;
	});
	return changed ? { messages: sanitized, changed: true } : { messages: messages as T[], changed: false };
}

function normalizePosixPath(rawPath: string): string {
	return rawPath
		.trim()
		.replace(/^['"]|['"]$/g, "")
		.replaceAll("\\", "/")
		.replace(/^\.\//, "");
}

function simpleWildcardMatch(target: string, pattern: string): boolean {
	const parts = pattern.split("*");
	if (parts.length === 1) return target === pattern;
	let pos = 0;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (!part) continue;
		const idx = target.indexOf(part, pos);
		if (idx < 0) return false;
		if (i === 0 && !pattern.startsWith("*") && idx !== 0) return false;
		pos = idx + part.length;
	}
	if (!pattern.endsWith("*") && !target.endsWith(parts[parts.length - 1])) return false;
	return true;
}

function isWhitelistedPath(normalizedPath: string, baseName: string, allowedPaths?: readonly string[]): boolean {
	if (!allowedPaths || allowedPaths.length === 0) return false;
	const lowerPath = normalizedPath.toLowerCase();
	const lowerBase = baseName.toLowerCase();
	for (const rawEntry of allowedPaths) {
		const entry = normalizePosixPath(rawEntry).toLowerCase();
		if (!entry) continue;
		if (entry.includes("*")) {
			if (simpleWildcardMatch(lowerPath, entry) || simpleWildcardMatch(lowerBase, entry)) return true;
			continue;
		}
		if (lowerPath === entry || lowerBase === entry || lowerPath.endsWith(`/${entry}`)) return true;
	}
	return false;
}

/**
 * Returns a human-readable category reason if the given file path targets a high-risk credential file
 * (such as .env or private keys) and is not whitelisted; otherwise returns undefined.
 */
export function isSensitiveFilePath(rawPath: string, allowedPaths?: readonly string[]): string | undefined {
	const normalized = normalizePosixPath(rawPath);
	if (!normalized) return undefined;
	const slashIdx = normalized.lastIndexOf("/");
	const baseName = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
	if (!baseName) return undefined;

	if (isWhitelistedPath(normalized, baseName, allowedPaths)) return undefined;

	const lowerBase = baseName.toLowerCase();
	const lowerPath = `/${normalized.toLowerCase()}`;

	// Environment files (.env, .env.local, .env.production, ...) excluding safe templates (.env.example, etc.)
	if (lowerBase === ".env" || lowerBase.startsWith(".env.")) {
		for (const safeSuffix of BENIGN_ENV_SUFFIXES) {
			if (lowerBase.endsWith(safeSuffix)) return undefined;
		}
		return "environment secrets file (.env)";
	}

	// Private key & certificate store files (public .pub keys are allowed)
	if (SENSITIVE_KEY_BASENAMES.has(lowerBase)) {
		return "SSH private key file";
	}
	for (const ext of SENSITIVE_KEY_EXTENSIONS) {
		if (lowerBase.endsWith(ext) && lowerBase.length > ext.length) {
			return `private key or certificate store (${ext})`;
		}
	}

	// Common local credential stores
	if (SENSITIVE_STORE_BASENAMES.has(lowerBase)) {
		return `credential store file (${baseName})`;
	}
	for (const suffix of SENSITIVE_PATH_SUFFIXES) {
		if (lowerPath.endsWith(suffix)) {
			return `credential store file (${suffix.slice(1)})`;
		}
	}

	return undefined;
}

function splitShellSegments(command: string): string[] {
	const segments: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			if (ch === quote) quote = null;
			current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			continue;
		}
		if (ch === ";" || ch === "\n" || ch === "\r") {
			if (current.trim()) segments.push(current.trim());
			current = "";
			continue;
		}
		if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
			if (current.trim()) segments.push(current.trim());
			current = "";
			i++;
			continue;
		}
		if (ch === "|") {
			if (current.trim()) segments.push(current.trim());
			current = "";
			continue;
		}
		current += ch;
	}
	if (current.trim()) segments.push(current.trim());
	return segments;
}

function tokenizeSimpleShellSegment(segment: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (quote) {
			if (ch === quote) quote = null;
			else current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === " " || ch === "\t") {
			if (current) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}
	if (current) tokens.push(current);
	return tokens;
}

/**
 * Detect shell commands that directly dump environment secrets or read high-risk credential files.
 * Allows benign commands like `env NODE_ENV=test npm test` or `cat .env.example`.
 */
export function isSensitiveDumpCommand(command: string, allowedPaths?: readonly string[]): string | undefined {
	if (!command.trim()) return undefined;
	for (const segment of splitShellSegments(command)) {
		const tokens = tokenizeSimpleShellSegment(segment);
		if (tokens.length === 0) continue;
		const first = tokens[0].toLowerCase();
		const baseCmd = first.includes("/") ? first.slice(first.lastIndexOf("/") + 1) : first;

		// Bare `env` or `printenv` (with no subcommand) dumps every secret in the environment.
		if (BARE_ENV_DUMP_COMMANDS.has(baseCmd)) {
			const nonFlagArgs = tokens.slice(1).filter((t) => !t.startsWith("-"));
			if (nonFlagArgs.length === 0) {
				return `full environment variable dump via "${baseCmd}"`;
			}
		}

		// PowerShell `Get-ChildItem Env:` / `dir env:` / `gci env:`
		if ((baseCmd === "get-childitem" || baseCmd === "dir" || baseCmd === "gci") && tokens.some((t) => t.toLowerCase() === "env:")) {
			return `full environment variable dump via "${tokens[0]}"`;
		}

		// File-reading shell commands targeting a sensitive credential file
		if (FILE_READ_COMMANDS.has(baseCmd)) {
			for (const arg of tokens.slice(1)) {
				if (arg.startsWith("-")) continue;
				const reason = isSensitiveFilePath(arg, allowedPaths);
				if (reason) return `reading ${reason} ("${arg}") via "${baseCmd}"`;
			}
		}
	}
	return undefined;
}
