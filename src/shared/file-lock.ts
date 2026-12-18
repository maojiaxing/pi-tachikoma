/** Serialize short JSON file transactions across Pi processes. SQLite holds the OS file lock
 * for the duration of the callback. The OS releases it even if a writer exits mid-update. */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
export function withFileLock<T>(file: string, change: () => T): T {
	const directory = dirname(file);
	mkdirSync(directory, { recursive: true });
	const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
	const db = new DatabaseSync(join(directory, ".tachikoma-lock.sqlite"));
	try {
		db.exec("PRAGMA busy_timeout = 5000");
		db.exec("BEGIN IMMEDIATE");
		return change();
	} finally { db.close(); }
}
