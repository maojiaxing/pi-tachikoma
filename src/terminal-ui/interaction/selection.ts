/** Fullscreen selection columns are display cells, not indices into the styled string. */
import { CLIP_MARK, COPY_DROP_LINE, COPY_MARK_PREFIX, COPY_SKIP_START, sliceByColumn, stripAnsi, visibleWidth, WRAP_MARK } from "../render/text.ts";
export interface SelectedRow { line: string; start: number; end: number; }
function nativeText({ line, start, end }: SelectedRow): string {
	return stripAnsi(sliceByColumn(line, start, Math.max(0, end - start), true)).trimEnd();
}
function withoutDecoration(row: SelectedRow): string | undefined {
	if (row.line.includes(COPY_DROP_LINE)) return undefined;
	if (!row.line.includes(COPY_MARK_PREFIX)) return nativeText(row);
	let column = 0, cursor = 0, skip = false, result = "";
	function append(chunk: string): void {
		const plain = stripAnsi(chunk), width = visibleWidth(plain);
		const left = Math.max(0, row.start - column), right = Math.min(width, row.end - column);
		if (!skip && right > left) result += sliceByColumn(plain, left, right - left, true);
		column += width;
	}
	// Slice each run in the coordinates of the *original* row. Starting a selection halfway
	// through a gutter otherwise loses its opening marker and copies the rest of the gutter.
	for (const token of row.line.matchAll(/\x1b\]8686;[se]\x07/g)) {
		append(row.line.slice(cursor, token.index));
		skip = token[0] === COPY_SKIP_START;
		cursor = token.index + token[0].length;
	}
	append(row.line.slice(cursor));
	return result.replaceAll(WRAP_MARK, "").replaceAll(CLIP_MARK, "").trimEnd();
}
export function selectionWithoutChrome(original: string, rows: readonly SelectedRow[]): string {
	if (!rows.some(({ line }) => line.includes(COPY_MARK_PREFIX))) return original;
	// Another extension may already have transformed the selection. Only replace the payload we can account for.
	if (rows.map(nativeText).join("\n") !== original) return original;
	const clean = rows.flatMap(row => { const line = withoutDecoration(row); return line === undefined ? [] : [line]; }).join("\n");
	return clean.trim() ? clean : original;
}
