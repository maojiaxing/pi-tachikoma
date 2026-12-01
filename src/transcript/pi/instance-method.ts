/** Own a property on one mounted Pi object, never its class. Restore the exact descriptor. */
export function replaceInstanceMember(target: object, key: PropertyKey, value: unknown): (() => boolean) | undefined {
	const saved = Object.getOwnPropertyDescriptor(target, key);
	if (saved && (!("value" in saved) || (!saved.configurable && !saved.writable))) return undefined;
	try {
		Object.defineProperty(target, key, saved ? { ...saved, value } : { configurable: true, writable: true, value });
	} catch { return undefined; } // Frozen third-party components keep their native behavior.
	return () => {
		if (Reflect.get(target, key) !== value) return false;
		if (saved) Object.defineProperty(target, key, saved);
		else Reflect.deleteProperty(target, key);
		return true;
	};
}
/** If another extension wraps this method later, its saved delegate becomes a plain pass-through on disposal. */
export function aroundInstanceMethod<A extends unknown[], R>(target: object, key: PropertyKey,
	around: (next: (...args: A) => R, ...args: A) => R): (() => void) | undefined {
	const original: unknown = Reflect.get(target, key);
	if (typeof original !== "function") return undefined;
	let handler: typeof around | undefined = around;
	const restore = replaceInstanceMember(target, key, function (this: object, ...args: A): R {
		if (!handler) return Reflect.apply(original, this, args);
		return handler((...forwarded) => Reflect.apply(original, this, forwarded), ...args);
	});
	if (restore) return () => { handler = undefined; restore(); };
}
