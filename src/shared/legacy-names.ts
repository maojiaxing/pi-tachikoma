/**
 * Earlier releases wrote these names into sessions, environments and the global scope.
 * Keep them stable across package renames for saved sessions and compatibility checks.
 */

/** Session entry type recorded on context-meter refresh failure. */
export const REFRESH_ERROR_ENTRY_TYPE = "pi-context-meter:refresh-error";

/** Global symbol marking an editor class whose top border is already patched. */
export const EDITOR_PATCH_SYMBOL_KEY = "pi-context-meter:patched-editor-top-border";

/** Former package identities still present in saved tool provenance. */
export const FORMER_PACKAGE_NAMES: readonly string[] = ["pi-cockpit", "pi-context-meter"];

/**
 * Names of the entry that loaded pi-herdr-agents outside Windows Core, which earlier versions shipped.
 * A copy a user's settings still load registers that package's tools under these names.
 */
export const FORMER_COMPAT_PACKAGE_NAMES: readonly string[] = ["pi-cockpit-herdr-compat", "pi-context-meter-herdr-compat"];
