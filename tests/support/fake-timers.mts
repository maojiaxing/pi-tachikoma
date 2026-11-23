/** Deterministic polling: tests advance timers instead of waiting in real time. */
export function installFakeTimers() {
	const originalSetInterval = globalThis.setInterval;
	const originalClearInterval = globalThis.clearInterval;
	const active = new Map<any, () => void>();
	let nextId = 0;
	globalThis.setInterval = ((callback: () => void) => {
		const id = ++nextId;
		active.set(id, callback);
		return id;
	}) as any;
	globalThis.clearInterval = ((id: any) => { active.delete(id); }) as any;
	return {
		active,
		tick(): void {
			for (const callback of [...active.values()]) callback();
		},
		restore(): void {
			globalThis.setInterval = originalSetInterval;
			globalThis.clearInterval = originalClearInterval;
			active.clear();
		},
	};
}
