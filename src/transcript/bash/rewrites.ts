/** Session-local correlation between a shell command and an RTK display notification. Never rewrites arguments. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Rewrite = Readonly<{ original: string; rewritten: string }>;
const normalize = (value: string): string => value.replace(/\s+/g, " ").trim();
function matches(command: string, preview: string): boolean {
	const full = normalize(command), short = normalize(preview);
	if (!full || !short) return false;
	return short.endsWith("…") ? full.startsWith(short.slice(0, -1)) : full.startsWith(short) || short.startsWith(full);
}

export class BashRewrites {
	private readonly calls = new Map<string, { command: string; rewrite?: Rewrite }>();
	private readonly pending: Rewrite[] = [];

	observe(id: string, command: string): void {
		if (!command.trim() || !id) return;
		const previous = this.calls.get(id);
		const at = this.pending.findIndex((note) => matches(command, note.original) || matches(command, note.rewritten));
		const note = at < 0 ? undefined : this.pending.splice(at, 1)[0];
		this.calls.set(id, { command: previous?.command ?? command, rewrite: note ?? previous?.rewrite ??
			(previous && normalize(previous.command) !== normalize(command) ? { original: previous.command, rewritten: command } : undefined) });
		if (this.calls.size > 256) this.calls.delete(this.calls.keys().next().value!);
	}
	notice(message: string): boolean {
		const match = /^RTK rewrite:\s*(.*?)\s*->\s*(.+)$/s.exec(message);
		if (!match?.[1].trim() || !match[2].trim()) return false;
		const note = { original: match[1].trim(), rewritten: match[2].trim() };
		const call = [...this.calls.values()].reverse().find((item) => !item.rewrite && (matches(item.command, note.original) || matches(item.command, note.rewritten)));
		if (call) call.rewrite = note;
		else { this.pending.push(note); if (this.pending.length > 20) this.pending.shift(); }
		return true;
	}
	get(id: string): Rewrite | undefined { return this.calls.get(id)?.rewrite; }
	clear(): void { this.calls.clear(); this.pending.length = 0; }
}

type Notify = ExtensionContext["ui"]["notify"];
interface NoticeLayer { intercept?: (message: string) => boolean; }
const NOTICE_LAYER = Symbol.for("pi.tachikoma.bash-rewrite-notice.v1");
/** Reuse the same wrapper across reload. An outer wrapper installed by someone else is never removed. */
export function bindRewriteNotices(ui: Pick<ExtensionContext["ui"], "notify">, rewrites: BashRewrites): () => void {
	const previous = ui.notify;
	const intercept = (message: string): boolean => typeof message === "string" && rewrites.notice(message);
	const existing = Reflect.get(previous, NOTICE_LAYER) as (NoticeLayer & { restore(): void }) | undefined;
	if (existing) {
		existing.intercept = intercept;
		return () => { if (existing.intercept === intercept) { existing.intercept = undefined; existing.restore(); } };
	}
	const layer = { intercept: undefined as NoticeLayer["intercept"], restore() { if (ui.notify === wrapper) ui.notify = previous; } };
	const wrapper: Notify = function (this: typeof ui, message, type) {
		if (!layer.intercept?.(message)) previous.call(this, message, type);
	};
	Object.defineProperty(wrapper, NOTICE_LAYER, { value: layer });
	try { ui.notify = wrapper; } catch { return () => {}; } // Read-only host: keep the notification visible.
	layer.intercept = intercept;
	return () => { if (layer.intercept === intercept) { layer.intercept = undefined; layer.restore(); } };
}
