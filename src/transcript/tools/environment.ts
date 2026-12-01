/** Display-only capabilities of one root TUI. Never read files, start a session or execute a tool to draw a row. */
import type { LocalIntents } from "../bash/intent.ts";
import type { HighlightCache } from "../diff/highlight.ts";
import type { PreferencesSnapshot } from "../preferences.ts";
import type { BlinkController } from "../render/tool-text.ts";
import type { PaletteSnapshot } from "../theme/palette.ts";

export interface ToolRenderEnvironment {
	readonly preferences: PreferencesSnapshot;
	readonly palette: PaletteSnapshot;
	readonly blink: BlinkController;
	readonly highlights: HighlightCache;
	readonly localIntents?: LocalIntents;
	readonly signal: AbortSignal;
	rtkRewrite(callId: string): { original: string; rewritten: string } | undefined;
}
