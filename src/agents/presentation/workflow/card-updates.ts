/** Mode-aware invalidation only. The composition root supplies subscriptions and elapsed-time ticks. */
import { WORKFLOW_TICK_MS } from "./card.ts";

interface WorkflowCardHandle {
	invalidate: () => void;
	lastAt?: number;
	timer?: ReturnType<typeof setTimeout>;
}
export class WorkflowCardRedraws {
	private readonly cards = new Map<string, WorkflowCardHandle>();
	private readonly isLive: () => boolean;
	private readonly tickMs: number;
	private disposed = false;

	constructor(isLive: () => boolean, tickMs = WORKFLOW_TICK_MS) {
		this.isLive = isLive;
		this.tickMs = Number.isFinite(tickMs) ? Math.max(0, tickMs) : WORKFLOW_TICK_MS;
	}
	/** A rebuilt component replaces the callback, including for an already pending redraw. */
	track(id: string, invalidate: () => void): void {
		if (this.disposed) return;
		const card = this.cards.get(id);
		if (card) card.invalidate = invalidate;
		else this.cards.set(id, { invalidate });
	}
	/** Regular mode ignores old/offscreen cards; fullscreen coalesces changes to one per window. */
	request(id: string): void {
		const card = this.cards.get(id);
		if (this.disposed || !card || !this.isLive() || card.timer !== undefined) return;
		const fire = (): void => {
			card.timer = undefined;
			// The mode may have changed since this timer was scheduled. Never redraw regular history.
			if (this.disposed || this.cards.get(id) !== card || !this.isLive()) return;
			card.lastAt = Date.now();
			card.invalidate();
		};
		const wait = card.lastAt === undefined ? 0 : card.lastAt + this.tickMs - Date.now();
		if (wait <= 0) fire();
		else {
			card.timer = setTimeout(fire, wait);
			card.timer.unref?.();
		}
	}
	/** Completion forces exactly one final redraw in either mode, then releases the handle. */
	flush(id: string): void {
		const card = this.cards.get(id);
		if (!card || this.disposed) return;
		clearTimeout(card.timer);
		card.timer = undefined;
		// Release first: reentrant/repeated flushes cannot invalidate a finished card twice.
		this.cards.delete(id);
		card.invalidate();
	}
	/** Explicit mode transitions redraw tracked cards once, unlike regular background requests. */
	redrawAll(): void {
		if (this.disposed) return;
		for (const [id, card] of [...this.cards]) {
			if (this.cards.get(id) !== card) continue;
			clearTimeout(card.timer);
			card.timer = undefined;
			card.lastAt = Date.now();
			card.invalidate();
		}
	}
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const card of this.cards.values()) clearTimeout(card.timer);
		this.cards.clear();
	}
}
