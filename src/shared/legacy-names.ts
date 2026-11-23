/**
 * Names written into sessions, terminal labels, environments and the global scope before the
 * package was renamed to pi-cockpit. Running children and saved sessions still carry them, so
 * they stay as they are. New names use the pi-cockpit prefixes instead.
 */

/** Environment of a Core child: its launch artifact, one-use runtime credential, and their shared prefix. */
export const CHILD_LAUNCH_ENV = "PI_CONTEXT_METER_CORE_CHILD";
export const CHILD_RUNTIME_AUTH_ENV = "PI_CONTEXT_METER_CORE_RUNTIME_AUTH";
export const CHILD_ENV_PREFIX = "PI_CONTEXT_METER_CORE_";

/** Core terminal label holding the launch id that owns the terminal. */
export const TERMINAL_OWNER_LABEL = "pi_context_meter_owner";
/** Windows named-pipe prefix of the credential bootstrap channel. */
export const BOOTSTRAP_PIPE_PREFIX = "pi-context-meter-";

/** Session entry types. */
export const CORE_RESULT_MESSAGE_TYPE = "pi-context-meter:core-result";
export const REFRESH_ERROR_ENTRY_TYPE = "pi-context-meter:refresh-error";

/** Widget key of the child list an older load drew above the editor; cleared on session start. */
export const FORMER_AGENT_WIDGET_KEY = "pi-context-meter-core-agents";
/** System prompt section describing the selected agent backend. */
export const AGENT_PROMPT_SECTION = "pi_context_meter_agents";
/** Global symbol marking an editor class whose top border is already patched. */
export const EDITOR_PATCH_SYMBOL_KEY = "pi-context-meter:patched-editor-top-border";

/** globalThis properties that carry state across /reload. */
export const RUNTIMES_GLOBAL_KEY = "__piContextMeterCoreRuntimes";
export const CHILD_HEADERS_GLOBAL_KEY = "__piContextMeterCoreChildHeaders";

/** Package names this package and its Herdr compatibility entry were published under earlier. */
export const FORMER_PACKAGE_NAME = "pi-context-meter";
export const FORMER_COMPAT_PACKAGE_NAME = "pi-context-meter-herdr-compat";
