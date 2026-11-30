/** Observe the directories, not settings.json's inode: editors and Pi replace it atomically. */
import { statSync, watch, type FSWatcher } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

/** Also sees a .pi directory created after startup. Never creates a missing settings directory. */
export function watchPreferences(files: readonly string[], changed: () => void): () => void {
	const targets = [...new Set(files.map((file) => resolve(file)))];
	const watches: FSWatcher[] = [];
	let pending: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	function rearm(): void {
		for (const watcher of watches.splice(0)) watcher.close();
		const directories = new Map<string, Set<string>>();
		for (const target of targets) {
			let dir = dirname(target);
			while (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
				const parent = dirname(dir);
				if (dir === parent) break;
				dir = parent;
			}
			const names = directories.get(dir) ?? new Set<string>();
			names.add(relative(dir, target).split(sep)[0]);
			directories.set(dir, names);
		}
		for (const [dir, names] of directories) {
			try {
				const watcher = watch(dir, { persistent: false }, (_event, name) => {
					if (!name || names.has(name)) schedule();
				});
				watcher.on("error", schedule);
				watches.push(watcher);
			} catch { /* No watch support: the next activity event still checks the normal TTL. */ }
		}
	}
	function schedule(): void {
		if (closed || pending) return;
		pending = setTimeout(() => {
			pending = undefined;
			if (closed) return;
			safeRearm();
			changed();
		}, 40);
		pending.unref();
	}
	function safeRearm(): void { try { rearm(); } catch { /* Permission or directory replacement race; TTL is independent. */ } }
	safeRearm();
	return () => {
		closed = true;
		clearTimeout(pending);
		for (const watcher of watches.splice(0)) watcher.close();
	};
}
