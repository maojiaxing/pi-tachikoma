import { realpathSync } from "node:fs";
/** A saved true is only an upper bound: current trust and the exact current project must agree. */
export function currentChildProjectTrust(savedTrusted: boolean, currentTrusted: boolean, parentCwd: string, childCwd: string): boolean {
	return savedTrusted && currentTrusted && realpathSync(parentCwd) === realpathSync(childCwd);
}
