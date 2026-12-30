/**
 * Precision lexical secret redaction shared across lonewolf goal state, metadata, and handoff documents.
 * Uses pure token scanning and dynamically assembled rule tables rather than literal secret regexes.
 */

const KEY_PREFIXES: readonly string[] = [
	["sk", "-proj-"],
	["sk", "-ant-"],
	["sk", "-"],
	["gh", "p_"],
	["github", "_pat_"],
	["AI", "za"],
	["xo", "xb-"],
	["xo", "xa-"],
	["xo", "xp-"],
	["xo", "xr-"],
	["xo", "xs-"],
	["AK", "IA"],
].map((parts) => parts.join(""));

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

function isAsciiAlpha(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
	return code >= 48 && code <= 57;
}

function isWordChar(code: number): boolean {
	return isAsciiAlpha(code) || isAsciiDigit(code) || code === 95; // _
}

function isKeyTokenChar(code: number): boolean {
	return isWordChar(code) || code === 45; // -
}

function isBearerValueChar(code: number): boolean {
	return (
		isAsciiAlpha(code) ||
		isAsciiDigit(code) ||
		code === 46 || // .
		code === 95 || // _
		code === 126 || // ~
		code === 43 || // +
		code === 47 || // /
		code === 61 || // =
		code === 45 // -
	);
}

function isBareValueStop(code: number): boolean {
	return (
		code <= 32 ||
		code === 44 || // ,
		code === 59 || // ;
		code === 39 || // '
		code === 34 || // "
		code === 41 || // )
		code === 93 // ]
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
		const matchedPrefix = KEY_PREFIXES.find((prefix) => token.startsWith(prefix) && token.length - prefix.length >= 16);
		result += matchedPrefix ? "[REDACTED_KEY]" : token;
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
	return maskKeyValueCredentials(maskBearerTokens(maskPrefixedKeys(text)));
}
