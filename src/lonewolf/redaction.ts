/**
 * Precision secret redaction shared across lonewolf goal state, metadata, and handoff documents.
 */

const PREFIX_SECRET_REGEX =
	/(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-)?|ghp_|github_pat_|AIza|xox[baprs]-|AKIA)[A-Za-z0-9_-]{16,}/g;
const BEARER_TOKEN_REGEX = /\bBearer\s+(?!\[REDACTED)(?:[A-Za-z0-9._~+/=-]{12,})/gi;
const KV_SECRET_REGEX =
	/(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|authorization|private[_-]?key)\b\s*[:=]\s*)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s,;'"\)\]]+))/gi;
const TRIVIAL_VALUE_REGEX = /^(?:\d{1,6}|true|false|null|undefined|none|empty|n\/a|bearer)$/i;

export function redactSecrets(text: string): string {
	let output = text.replace(PREFIX_SECRET_REGEX, "[REDACTED_KEY]");
	output = output.replace(BEARER_TOKEN_REGEX, "Bearer [REDACTED_TOKEN]");
	output = output.replace(
		KV_SECRET_REGEX,
		(match, prefix: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
			const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
			if (!value || value.startsWith("[REDACTED") || TRIVIAL_VALUE_REGEX.test(value)) {
				return match;
			}
			if (doubleQuoted !== undefined) return `${prefix}"[REDACTED]"`;
			if (singleQuoted !== undefined) return `${prefix}'[REDACTED]'`;
			return `${prefix}[REDACTED]`;
		},
	);
	return output;
}
