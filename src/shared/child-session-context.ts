/**
 * Marks the construction of an agent's session inside the parent process. Pi loads the usual
 * extensions into that session, and this package's own entries must stay out of it.
 * The storage sits on globalThis so every loaded copy of this module sees the same mark.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const CHILD_SESSION_GLOBAL_KEY = "__piTachikomaChildSessionContext";
const globalState = globalThis as typeof globalThis & { [CHILD_SESSION_GLOBAL_KEY]?: AsyncLocalStorage<true> };
const storage = globalState[CHILD_SESSION_GLOBAL_KEY] ??= new AsyncLocalStorage<true>();

export function isChildSessionContext(): boolean {
	return storage.getStore() === true;
}

export function runInChildSessionContext<Result>(run: () => Promise<Result>): Promise<Result> {
	return storage.run(true, run);
}
