/** Pure terminal text/branch/copy helpers extracted from pi-claude-code-ui/index.ts. */
import { posix, win32 } from "node:path";
import { sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi };
/** Lift truecolor foregrounds without clipping a channel or changing their hue. */
export function brightenAnsi(ansi: string): string {
	const rgb = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(ansi);
	if (!rgb) return "\x1b[97m";
	const channels = rgb.slice(1).map(Number), maximum = Math.max(...channels);
	const scale = maximum === 0 ? 1 : Math.min(1.12, 255 / maximum);
	return `\x1b[38;2;${channels.map(channel => Math.round(channel * scale)).join(";")}m`;
}
export const RESET = "\x1b[0m";
export const TRANSPARENT_BG = "\x1b[49m";
export const TRANSPARENT_RESET = `${RESET}${TRANSPARENT_BG}`;
export const WRAP_MARK = "\uE000";
export const CLIP_MARK = "\uE001";
export const TRAILING_MARK = "  · ";
export const COPY_MARK_PREFIX = "\x1b]8686;";
export const COPY_SKIP_START = `${COPY_MARK_PREFIX}s\x07`;
export const COPY_SKIP_END = `${COPY_MARK_PREFIX}e\x07`;
export const COPY_DROP_LINE = `${COPY_MARK_PREFIX}d\x07`;
export const OSC133_ZONE_START = "\x1b]133;A\x07";
export const OSC133_ZONE_END = "\x1b]133;B\x07";
export const OSC133_ZONE_FINAL = "\x1b]133;C\x07";
const COPY_MARK_RE = /\x1b\]8686;[a-z]\x07/g;
const PI_CODE_BLOCK_INDENT = "  ";
const BRANCH_INDENT = "  ";

export function stripCopyMarks(text: string): string {
	return text.includes(COPY_MARK_PREFIX) ? text.replace(COPY_MARK_RE, "") : text;
}

export function stripAnsi(text: string): string {
	return stripTerminalSequences(stripCopyMarks(text));
}

/** Decoration remains visible/zero-width-marked but does not enter fullscreen selections. */
export function copySkip(text: string): string {
	return text ? `${COPY_SKIP_START}${text}${COPY_SKIP_END}` : text;
}

/** Removes marked spans while leaving style sequences for the caller to strip. */
export function removeCopySkipped(slice: string): string {
	if (!slice.includes(COPY_MARK_PREFIX)) return slice;
	let output = "";
	let skipping = false;
	let cursor = 0;
	for (const match of slice.matchAll(COPY_MARK_RE)) {
		if (!skipping) output += slice.slice(cursor, match.index);
		const kind = match[0][COPY_MARK_PREFIX.length];
		if (kind === "s") skipping = true;
		else if (kind === "e") skipping = false;
		cursor = match.index + match[0].length;
	}
	return skipping ? output : output + slice.slice(cursor);
}

export function copySkipCodeIndent(line: string): string {
	return line.startsWith(PI_CODE_BLOCK_INDENT) ? `${copySkip(PI_CODE_BLOCK_INDENT)}${line.slice(PI_CODE_BLOCK_INDENT.length)}` : line;
}

export function stripOsc133Zones(line: string): string {
	return line.replaceAll(OSC133_ZONE_START, "").replaceAll(OSC133_ZONE_END, "").replaceAll(OSC133_ZONE_FINAL, "");
}

/** Final selection payload: exclude whole decoration rows, gutters, metadata, and style escapes. */
export function copyTextForLines(lines: readonly string[]): string {
	return lines.filter((line) => !line.includes(COPY_DROP_LINE))
		.map((line) => stripAnsi(removeCopySkipped(stripOsc133Zones(line))).replaceAll(WRAP_MARK, "").replaceAll(CLIP_MARK, "").trimEnd())
		.join("\n");
}

export function isBlankLine(text: string): boolean { return stripAnsi(text).trim().length === 0; }
export function lineCount(text: string): number { return text ? text.split("\n").length : 0; }

/** Callers provide the actual terminal ceiling; pure render code never reads process.stdout. */
function widthCeiling(width: number, terminalColumns?: number): number {
	const requested = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
	return terminalColumns !== undefined && Number.isFinite(terminalColumns) && terminalColumns > 0
		? Math.min(requested, Math.floor(terminalColumns)) : requested;
}

export function clampLineWidth(line: string, width: number, terminalColumns?: number): string {
	const ceiling = widthCeiling(width, terminalColumns);
	if (ceiling === 0) return "";
	return visibleWidth(line) > ceiling ? truncateToWidth(line, ceiling) : line;
}

export function padRenderedLineToWidth(line: string, width: number, terminalColumns?: number): string {
	const ceiling = widthCeiling(width, terminalColumns);
	if (ceiling === 0) return "";
	return line + " ".repeat(Math.max(0, ceiling - visibleWidth(line)));
}

export function padToWidth(line: string, width: number, terminalColumns?: number): string {
	const ceiling = widthCeiling(width, terminalColumns);
	const clipped = clampLineWidth(line, ceiling);
	return clipped + " ".repeat(Math.max(0, ceiling - visibleWidth(clipped)));
}

/** Same relative/home shortening, but cwd/home are explicit and Windows paths work on every OS. */
export function shortPath(cwd: string, filePath: string, home = ""): string {
	if (!filePath) return "";
	const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(cwd) || /^[A-Za-z]:[\\/]|^\\\\/.test(filePath);
	const paths = windows ? win32 : posix;
	// Anchor relative tool paths to the supplied workspace, never the renderer's process cwd.
	const base = paths.isAbsolute(cwd) ? cwd : paths.join(windows ? "C:\\" : "/", cwd);
	const target = paths.isAbsolute(filePath) ? filePath : paths.join(base, filePath);
	const relative = paths.relative(base, target);
	if (!relative.startsWith("..") && !paths.isAbsolute(relative)) return relative || ".";
	if (home) {
		const homeBase = paths.isAbsolute(home) ? home : paths.join(windows ? "C:\\" : "/", home);
		const suffix = paths.relative(homeBase, target);
		if (!suffix.startsWith("..") && !paths.isAbsolute(suffix)) return suffix ? `~${paths.sep}${suffix}` : "~";
	}
	return filePath;
}

export interface BranchPalette {
	readonly branchAnsi: string;
	readonly dimAnsi?: string;
	readonly errorAnsi?: string;
}

export function branchGlyph(glyph: "├" | "└" | "│", palette: BranchPalette): string {
	return `${palette.branchAnsi}${glyph}${TRANSPARENT_RESET}`;
}

export function branchIndent(text: string, continued = false, palette: BranchPalette): string {
	const prefix = continued ? `${branchGlyph("│", palette)} ` : "  ";
	return `${BRANCH_INDENT}${prefix}${WRAP_MARK}${text}`;
}

export function branchLead(text: string, continued = false, palette: BranchPalette): string {
	return `${BRANCH_INDENT}${branchGlyph(continued ? "├" : "└", palette)} ${WRAP_MARK}${text}`;
}

/** Strip foreground SGR only, preserving background and attributes. */
export function stripForegroundAnsi(text: string): string {
	return text.replace(/\x1b\[([0-9;]*)m/g, (match, paramsText: string) => {
		if (paramsText === "") return match;
		const params = paramsText.split(";");
		const kept: string[] = [];
		for (let index = 0; index < params.length; index++) {
			const code = Number(params[index] || "0");
			if (code === 38) {
				const mode = Number(params[index + 1] || "0");
				index += mode === 2 ? 4 : mode === 5 ? 2 : 1;
				continue;
			}
			if ((code >= 30 && code <= 37) || code === 39 || (code >= 90 && code <= 97)) continue;
			kept.push(params[index]);
		}
		return kept.length ? `\x1b[${kept.join(";")}m` : "";
	});
}

export function stripOuterBackgroundAnsi(line: string): string {
	return line.replace(/^\x1b\[(?:49|4[0-7]|10[0-7]|48;5;\d+|48;2;\d+;\d+;\d+)m/, "").replace(/\x1b\[49m$/, "");
}

export function toneStatusLine(text: string, palette: BranchPalette): string {
	const dim = palette.dimAnsi;
	if (!dim || !text.trim() || (palette.errorAnsi && text.includes(palette.errorAnsi)) || text.includes("\x1b[31m")) return text;
	const body = stripForegroundAnsi(text).replace(/\x1b\[0?m/g, (reset) => `${reset}${dim}`);
	return `${dim}${body}\x1b[39m`;
}

export function withBranch(content: string, palette: BranchPalette, _isError = false, continued = false, tone = true): string {
	if (!content.trim()) return "";
	const lines = content.split("\n");
	const first = tone ? toneStatusLine(lines[0], palette) : lines[0];
	return [branchLead(first, continued, palette), ...lines.slice(1).map((line) => branchIndent(line, continued, palette))].join("\n");
}

export function withClippedBranch(content: string, palette: BranchPalette, continued = false, tone = true): string {
	return withBranch(content, palette, false, continued, tone).replaceAll(WRAP_MARK, CLIP_MARK);
}

export function withFinalBranchBlock(content: string, palette: BranchPalette, _isError = false, tone = true): string {
	if (!content.trim()) return "";
	const lines = content.split("\n");
	const first = tone ? toneStatusLine(lines[0], palette) : lines[0];
	if (lines.length === 1) return branchLead(first, false, palette);
	return [branchLead(first, true, palette), ...lines.slice(1, -1).map((line) => branchIndent(line, true, palette)), branchLead(lines[lines.length - 1], false, palette)].join("\n");
}

export function markedContinuationPrefix(prefix: string, palette: BranchPalette): string {
	const plain = stripAnsi(prefix);
	const match = /^(\s*)(│  |│ |├─ |└─ |├ |└ )/.exec(plain);
	if (!match) return " ".repeat(visibleWidth(prefix));
	const extra = Math.max(0, visibleWidth(plain) - visibleWidth(match[0]));
	if (match[2].startsWith("└")) return `${match[1]}${" ".repeat(visibleWidth(match[2]) + extra)}`;
	return `${match[1]}${branchGlyph("│", palette)}${" ".repeat(Math.max(0, visibleWidth(match[2]) - 1) + extra)}`;
}

export function alignTrailingMarkedLine(line: string, width: number): string {
	const ceiling = widthCeiling(width);
	if (!ceiling) return "";
	const index = line.indexOf(TRAILING_MARK);
	if (index === -1) return clampLineWidth(line, ceiling);
	const left = line.slice(0, index);
	const right = line.slice(index + TRAILING_MARK.length);
	const rightWidth = visibleWidth(right);
	if (rightWidth >= ceiling) return truncateToWidth(right, ceiling, "", false);
	const budget = Math.max(0, ceiling - rightWidth - 2);
	const clipped = budget ? truncateToWidth(left, budget, "…", false) : "";
	return `${clipped}${" ".repeat(Math.max(1, ceiling - visibleWidth(clipped) - rightWidth))}${right}`;
}

export function wrapMarkedLine(line: string, width: number, palette: BranchPalette): string[] {
	const ceiling = widthCeiling(width);
	if (!ceiling) return [""];
	const clip = line.indexOf(CLIP_MARK);
	if (clip !== -1) {
		const prefix = line.slice(0, clip);
		const body = line.slice(clip + CLIP_MARK.length);
		if (body.includes(TRAILING_MARK)) return [alignTrailingMarkedLine(`${prefix}${body}`, ceiling)];
		const bodyWidth = Math.max(1, ceiling - visibleWidth(prefix));
		if (visibleWidth(body) <= bodyWidth) return [clampLineWidth(`${prefix}${body}`, ceiling)];
		return [clampLineWidth(`${prefix}${truncateToWidth(body, Math.max(0, bodyWidth - 1), "", false)}…`, ceiling)];
	}
	const marker = line.indexOf(WRAP_MARK);
	if (marker === -1) return wrapTextWithAnsi(line, ceiling).map((part) => clampLineWidth(part, ceiling));
	const prefix = line.slice(0, marker);
	const body = line.slice(marker + WRAP_MARK.length);
	const bodyWidth = Math.max(1, ceiling - visibleWidth(prefix));
	const continuation = markedContinuationPrefix(prefix, palette);
	return wrapTextWithAnsi(body, bodyWidth).map((part, index) => clampLineWidth(`${index === 0 ? prefix : continuation}${part}`, ceiling));
}

export function normalizeLeadingCheckGlyph(line: string): string {
	return line.replace(/^((?:\x1b\[[0-9;]*m|[ \t]|[├└│─])*)[✓✔]((?:\x1b\[[0-9;]*m)*)(?=\s)/, "$1●$2");
}

const NF_DIR = `\x1b[38;2;100;140;220m\ue5ff\x1b[0m`;
const NF_DEFAULT = `\x1b[38;2;80;80;80m\uf15b\x1b[0m`;

const EXT_ICON: Record<string, string> = {
	ts: `\x1b[38;2;49;120;198m\ue628\x1b[0m`,
	tsx: `\x1b[38;2;49;120;198m\ue7ba\x1b[0m`,
	js: `\x1b[38;2;241;224;90m\ue74e\x1b[0m`,
	jsx: `\x1b[38;2;97;218;251m\ue7ba\x1b[0m`,
	py: `\x1b[38;2;55;118;171m\ue73c\x1b[0m`,
	rs: `\x1b[38;2;222;165;132m\ue7a8\x1b[0m`,
	go: `\x1b[38;2;0;173;216m\ue724\x1b[0m`,
	java: `\x1b[38;2;204;62;68m\ue738\x1b[0m`,
	rb: `\x1b[38;2;204;52;45m\ue739\x1b[0m`,
	swift: `\x1b[38;2;255;172;77m\ue755\x1b[0m`,
	c: `\x1b[38;2;85;154;211m\ue61e\x1b[0m`,
	cpp: `\x1b[38;2;85;154;211m\ue61d\x1b[0m`,
	html: `\x1b[38;2;228;77;38m\ue736\x1b[0m`,
	css: `\x1b[38;2;66;165;245m\ue749\x1b[0m`,
	scss: `\x1b[38;2;207;100;154m\ue749\x1b[0m`,
	vue: `\x1b[38;2;65;184;131m\ue6a0\x1b[0m`,
	svelte: `\x1b[38;2;255;62;0m\ue697\x1b[0m`,
	json: `\x1b[38;2;241;224;90m\ue60b\x1b[0m`,
	yaml: `\x1b[38;2;160;116;196m\ue6a8\x1b[0m`,
	yml: `\x1b[38;2;160;116;196m\ue6a8\x1b[0m`,
	toml: `\x1b[38;2;160;116;196m\ue6b2\x1b[0m`,
	md: `\x1b[38;2;66;165;245m\ue73e\x1b[0m`,
	sh: `\x1b[38;2;137;180;130m\ue795\x1b[0m`,
	bash: `\x1b[38;2;137;180;130m\ue795\x1b[0m`,
	zsh: `\x1b[38;2;137;180;130m\ue795\x1b[0m`,
	lua: `\x1b[38;2;81;160;207m\ue620\x1b[0m`,
	php: `\x1b[38;2;137;147;186m\ue73d\x1b[0m`,
	sql: `\x1b[38;2;218;218;218m\ue706\x1b[0m`,
	xml: `\x1b[38;2;228;77;38m\ue619\x1b[0m`,
	graphql: `\x1b[38;2;224;51;144m\ue662\x1b[0m`,
	dockerfile: `\x1b[38;2;56;152;236m\ue7b0\x1b[0m`,
	lock: `\x1b[38;2;130;130;130m\uf023\x1b[0m`,
	png: `\x1b[38;2;160;116;196m\uf1c5\x1b[0m`,
	jpg: `\x1b[38;2;160;116;196m\uf1c5\x1b[0m`,
	svg: `\x1b[38;2;255;180;50m\uf1c5\x1b[0m`,
	gif: `\x1b[38;2;160;116;196m\uf1c5\x1b[0m`,
};

const NAME_ICON: Record<string, string> = {
	"package.json": `\x1b[38;2;137;180;130m\ue71e\x1b[0m`,
	"tsconfig.json": `\x1b[38;2;49;120;198m\ue628\x1b[0m`,
	".gitignore": `\x1b[38;2;222;165;132m\ue702\x1b[0m`,
	"dockerfile": `\x1b[38;2;56;152;236m\ue7b0\x1b[0m`,
	"makefile": `\x1b[38;2;130;130;130m\ue615\x1b[0m`,
	"readme.md": `\x1b[38;2;66;165;245m\ue73e\x1b[0m`,
	"license": `\x1b[38;2;218;218;218m\ue60a\x1b[0m`,
};

export function fileIcon(fp: string): string {
	const base = fp.split(/[\\/]/).pop()?.toLowerCase() ?? '';
	if (NAME_ICON[base]) return `${NAME_ICON[base]} `;
	const ext = base.includes('.') ? base.split('.').pop() ?? '' : '';
	return EXT_ICON[ext] ? `${EXT_ICON[ext]} ` : `${NF_DEFAULT} `;
}

export function dirIcon(): string {
	return `${NF_DIR} `;
}
