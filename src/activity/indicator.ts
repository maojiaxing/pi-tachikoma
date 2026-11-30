/** Pi wiring and selective, reversible compatibility. Importing this module never patches a prototype. */
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Editor, Loader, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { isChildSessionContext } from "../shared/child-session-context.ts";
import { layoutActivityBorder } from "./presentation.ts";
import { SPINNER_INTERVAL_MS } from "./verbs.ts";

export interface ActivityScheduler {
	/** Returns cancellation, including for callbacks already queued by the host. */
	schedule(delayMs: number, callback: () => void): () => void;
}
export interface ActivityIndicatorUI {
	setWorkingMessage(message?: string): void;
	setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }): void;
	getEditorComponent?(): unknown;
	setWidget?(key: string, content: string[] | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
}
export interface ActivityIndicatorContext {
	readonly hasUI: boolean;
	readonly mode: string;
	readonly ui: ActivityIndicatorUI;
}
export interface ActivityIndicator {
	bind(ctx: ActivityIndicatorContext): boolean;
	working(message: string, frames: readonly string[]): boolean;
	completion(message: string): boolean;
	clear(): boolean;
	dispose(): void;
}
export interface ActivityIndicatorOptions {
	readonly scheduler?: ActivityScheduler;
	/** Injectable host prototypes let tests exercise exact compatibility without a live terminal. */
	readonly loaderPrototype?: object;
	readonly editorPrototypes?: readonly object[];
	readonly onDetached?: () => void;
}
interface LoaderInstance {
	frames: string[];
	currentFrame: number;
	intervalId: ReturnType<typeof setTimeout> | null;
	message: string;
	messageColorFn(text: string): string;
	getRenderedIndicator(): string;
	setText(text: string): void;
	ui?: { stopped?: boolean; requestRender(): void } | null;
}
interface EditorInstance {
	tui?: LoaderInstance["ui"];
	workingStatusIndicator?: unknown;
	embedWorkingStatus?: boolean;
	borderColor(text: string): string;
}
type LoaderMethod = (this: LoaderInstance) => void;
type BorderMethod = (this: EditorInstance, width: number, hiddenLineCount: number) => string;
interface LoaderRecord {
	original: Record<"start" | "stop" | "updateDisplay", LoaderMethod>;
	wrappers: Record<"start" | "stop" | "updateDisplay", LoaderMethod>;
	owner?: IndicatorOwner;
}
interface BorderRecord {
	original: BorderMethod;
	wrapper: BorderMethod;
	owner?: IndicatorOwner;
}
interface LoaderRun {
	generation: number;
	active: boolean;
	paused?: boolean;
	cancel?: () => void;
	lastText?: string;
}
interface IndicatorOwner {
	framesKey: string;
	scheduler: ActivityScheduler;
	runs: Map<LoaderInstance, LoaderRun>;
	lastLoader?: WeakRef<LoaderInstance>;
	tui?: LoaderInstance["ui"];
	embedded?: boolean;
	completion?: string;
	release(): void;
}
const RAW_ANSI_RE = /\x1b\[[0-9;]*m/;
const LOADER_RECORD_KEY = Symbol.for("pi.cockpit.activityLoaderCompat");
const BORDER_RECORD_KEY = Symbol.for("pi.cockpit.activityCompletionBorder");
const COMPLETION_WIDGET_KEY = "cockpit-activity-completion";

export function canUseActivityUI(ctx: ActivityIndicatorContext | undefined): boolean {
	try { return !isChildSessionContext() && ctx?.hasUI === true && ctx.mode === "tui"; }
	catch { return false; }
}
export function createActivityScheduler(): ActivityScheduler {
	return { schedule(delayMs, callback) { const timer = setTimeout(callback, delayMs); timer.unref(); return () => clearTimeout(timer); } };
}
function framesMatch(owner: IndicatorOwner, loader: LoaderInstance): boolean {
	return !isChildSessionContext() && owner.framesKey.length > 0 && Array.isArray(loader.frames) && JSON.stringify(loader.frames) === owner.framesKey;
}
function stopRun(owner: IndicatorOwner, loader: LoaderInstance): void {
	const run = owner.runs.get(loader);
	if (run) { run.active = false; run.paused = false; run.generation++; run.cancel?.(); run.cancel = undefined; }
	if (loader.intervalId !== null) {
		clearTimeout(loader.intervalId);
		clearInterval(loader.intervalId);
		loader.intervalId = null;
	}
}
function updateOwnedLoader(owner: IndicatorOwner, loader: LoaderInstance): void {
	if (loader.ui?.stopped) { stopRun(owner, loader); owner.release(); return; }
	owner.tui = loader.ui;
	owner.lastLoader = new WeakRef(loader);
	const run = owner.runs.get(loader);
	const frame = loader.getRenderedIndicator();
	const message = RAW_ANSI_RE.test(loader.message) ? loader.message : loader.messageColorFn(loader.message);
	const text = `${frame ? `${frame} ` : ""}${message}`;
	if (run?.lastText === text) return;
	if (run) run.lastText = text;
	loader.setText(text);
	try { loader.ui?.requestRender(); } catch { stopRun(owner, loader); owner.release(); }
}
function installLoaderCompatibility(prototype: object, owner: IndicatorOwner): () => void {
	let record = Reflect.get(prototype, LOADER_RECORD_KEY) as LoaderRecord | undefined;
	if (record?.owner && record.owner !== owner) {
		record.owner.release();
		record = Reflect.get(prototype, LOADER_RECORD_KEY) as LoaderRecord | undefined;
	}
	if (!record) {
		const start = Reflect.get(prototype, "start") as LoaderMethod | undefined;
		const stop = Reflect.get(prototype, "stop") as LoaderMethod | undefined;
		const updateDisplay = Reflect.get(prototype, "updateDisplay") as LoaderMethod | undefined;
		if (typeof start !== "function" || typeof stop !== "function" || typeof updateDisplay !== "function") return () => {};
		const created: LoaderRecord = { original: { start, stop, updateDisplay }, wrappers: { start, stop, updateDisplay } };
		created.wrappers = {
			start() {
				const current = created.owner;
				if (!current || !framesMatch(current, this)) { created.original.start.call(this); return; }
				created.original.stop.call(this);
				stopRun(current, this);
				// A new run object also protects restart after a deleted/retired run's callback.
				const run: LoaderRun = { generation: (current.runs.get(this)?.generation ?? 0) + 1, active: true, paused: false };
				current.runs.set(this, run);
				const generation = run.generation;
				updateOwnedLoader(current, this);
				const schedule = (): void => {
					if (!run.active || run.generation !== generation || created.owner !== current) return;
					if (this.ui?.stopped) { stopRun(current, this); current.release(); return; }
					if (this.frames.length <= 1) return;
					run.cancel = current.scheduler.schedule(SPINNER_INTERVAL_MS, () => {
						if (!run.active || run.generation !== generation || created.owner !== current) return;
						run.cancel = undefined;
						if (this.ui?.stopped) { stopRun(current, this); current.release(); return; }
						this.currentFrame = (this.currentFrame + 1) % this.frames.length;
						updateOwnedLoader(current, this);
						schedule();
					});
				};
				schedule();
			},
			stop() {
				const current = created.owner;
				if (current?.runs.has(this)) { stopRun(current, this); current.runs.delete(this); }
				created.original.stop.call(this);
			},
			updateDisplay() {
				const current = created.owner;
				if (!isChildSessionContext() && current && (current.runs.has(this) || framesMatch(current, this))) updateOwnedLoader(current, this);
				else created.original.updateDisplay.call(this);
			},
		};
		Reflect.set(prototype, LOADER_RECORD_KEY, created);
		for (const key of ["start", "stop", "updateDisplay"] as const) Reflect.set(prototype, key, created.wrappers[key]);
		record = created;
	}
	if (record.owner !== owner) record.owner?.release();
	// A later layer may have been removed since our previous disposal. Reinstall only
	// methods that are exactly the saved original; leave unknown wrappers in place.
	for (const key of ["start", "stop", "updateDisplay"] as const) {
		if (Reflect.get(prototype, key) === record.original[key]) Reflect.set(prototype, key, record.wrappers[key]);
	}
	record.owner = owner;
	const installed = record;
	return () => {
		if (installed.owner !== owner) return;
		installed.owner = undefined;
		for (const loader of owner.runs.keys()) {
			stopRun(owner, loader);
			try { installed.original.stop.call(loader); } catch { /* A stopped host must not prevent restoring methods. */ }
		}
		owner.runs.clear();
		let restored = true;
		for (const key of ["start", "stop", "updateDisplay"] as const) {
			if (Reflect.get(prototype, key) === installed.wrappers[key]) Reflect.set(prototype, key, installed.original[key]);
			else restored = false; // Never overwrite a later extension's wrapper.
		}
		if (restored && Reflect.get(prototype, LOADER_RECORD_KEY) === installed) Reflect.deleteProperty(prototype, LOADER_RECORD_KEY);
	};
}
function completionBorder(base: string, message: string, width: number, editor: EditorInstance): string {
	const plain = base.replace(/\x1b\[[0-9;]*m/g, "");
	const match = / ([\d.,]+[kM]? \([\d.]+%\)) ──$/.exec(plain);
	const meter = match ? sliceByColumn(base, visibleWidth(base) - visibleWidth(match[0]) + 1, visibleWidth(match[1])) : "";
	return layoutActivityBorder(message, meter, width, (text) => editor.borderColor(text));
}
function installCompletionBorder(prototype: object, owner: IndicatorOwner): () => void {
	let record = Object.prototype.hasOwnProperty.call(prototype, BORDER_RECORD_KEY) ? Reflect.get(prototype, BORDER_RECORD_KEY) as BorderRecord : undefined;
	if (!record) {
		const original = Reflect.get(prototype, "renderTopBorder") as BorderMethod | undefined;
		if (typeof original !== "function") return () => {};
		const created: BorderRecord = { original, wrapper: original };
		created.wrapper = function (width, hiddenLineCount) {
			const base = created.original.call(this, width, hiddenLineCount);
			const current = created.owner;
			if (isChildSessionContext() || !current || !current.tui || this.tui !== current.tui) return base;
			if ("embedWorkingStatus" in this) current.embedded = this.embedWorkingStatus !== false;
			if (!current.completion || hiddenLineCount > 0 || this.workingStatusIndicator || this.embedWorkingStatus === false) return base;
			return completionBorder(base, current.completion, width, this);
		};
		Reflect.set(prototype, BORDER_RECORD_KEY, created);
		Reflect.set(prototype, "renderTopBorder", created.wrapper);
		record = created;
	}
	if (Reflect.get(prototype, "renderTopBorder") === record.original) Reflect.set(prototype, "renderTopBorder", record.wrapper);
	record.owner = owner;
	const installed = record;
	return () => {
		if (installed.owner !== owner) return;
		installed.owner = undefined;
		if (Reflect.get(prototype, "renderTopBorder") === installed.wrapper) {
			Reflect.set(prototype, "renderTopBorder", installed.original);
			Reflect.deleteProperty(prototype, BORDER_RECORD_KEY);
		}
	};
}

export function createActivityIndicator(options: ActivityIndicatorOptions = {}): ActivityIndicator {
	let context: ActivityIndicatorContext | undefined;
	let lastMessage: string | undefined;
	let lastFrames = "";
	let uiAvailable = true;
	let widgetVisible = false;
	let widgetMessage: string | undefined;
	let releases: Array<() => void> = [];
	let disposed = false;
	const owner: IndicatorOwner = { framesKey: "", scheduler: options.scheduler ?? createActivityScheduler(), runs: new Map(), release: () => detach(true) };
	function repaint(): void { try { if (!owner.tui?.stopped) owner.tui?.requestRender(); } catch { /* Old UI may already be stopped. */ } }
	function hideWidget(): void {
		if (!widgetVisible) return;
		widgetVisible = false;
		widgetMessage = undefined;
		try { if (uiAvailable) context?.ui.setWidget?.(COMPLETION_WIDGET_KEY, undefined); } catch { /* Best effort cleanup. */ }
	}
	function detach(notify: boolean): void {
		if (disposed) return;
		disposed = true;
		const loaders = new Set(owner.runs.keys());
		const lastLoader = owner.lastLoader?.deref();
		if (lastLoader) loaders.add(lastLoader);
		owner.completion = undefined;
		hideWidget();
		if (uiAvailable && canUseActivityUI(context) && !owner.tui?.stopped) {
			try { context?.ui.setWorkingMessage(); } catch { /* The retiring context may already be stale. */ }
			try { context?.ui.setWorkingIndicator(); } catch { /* Best effort public-option restoration. */ }
		}
		// Restoring Pi's default option may restart the previously stopped active loader.
		for (const loader of loaders) { try { (Reflect.get(loader, "stop") as LoaderMethod).call(loader); } catch { /* Stopped/retired loader. */ } }
		for (const release of releases) { try { release(); } catch { /* Finish releasing other host layers even if one host method fails. */ } }
		releases = [];
		repaint();
		owner.tui = undefined;
		owner.lastLoader = undefined;
		context = undefined;
		if (notify) options.onDetached?.();
	}
	function useUI(action: (ui: ActivityIndicatorUI) => void): boolean {
		if (disposed || !canUseActivityUI(context)) { if (!disposed) { uiAvailable = false; detach(true); } return false; }
		if (owner.tui?.stopped) { uiAvailable = false; detach(true); return false; }
		try { action(context!.ui); return true; }
		catch { uiAvailable = false; detach(true); return false; }
	}
	return {
		bind(ctx) {
			if (disposed || !canUseActivityUI(ctx)) return false;
			if (context && context.ui !== ctx.ui) { lastMessage = undefined; lastFrames = ""; }
			context = ctx;
			uiAvailable = true;
			if (releases.length === 0) {
				releases.push(installLoaderCompatibility(options.loaderPrototype ?? Loader.prototype, owner));
				for (const prototype of options.editorPrototypes ?? [Editor.prototype, CustomEditor.prototype]) releases.push(installCompletionBorder(prototype, owner));
			}
			return true;
		},
		working(message, frames) {
			owner.completion = undefined;
			hideWidget();
			return useUI((ui) => {
				const key = JSON.stringify(frames);
				owner.framesKey = key;
				if (lastFrames !== key) { ui.setWorkingIndicator({ frames: [...frames], intervalMs: SPINNER_INTERVAL_MS }); lastFrames = key; }
				if (lastMessage !== message) { ui.setWorkingMessage(message); lastMessage = message; }
				for (const [loader, run] of owner.runs) {
					if (run.paused && framesMatch(owner, loader)) {
						const start = Reflect.get(loader, "start") as LoaderMethod;
						start.call(loader);
					}
				}
			});
		},
		completion(message) {
			owner.completion = message;
			const result = useUI((ui) => {
				if (lastMessage !== message) { ui.setWorkingMessage(message); lastMessage = message; }
				// The completion includes its own ✻; hide only the working glyph, never retry/compaction.
				owner.framesKey = "[]";
				if (lastFrames !== "[]") { ui.setWorkingIndicator({ frames: [] }); lastFrames = "[]"; }
				for (const [loader, run] of owner.runs) {
					if (run.active) { stopRun(owner, loader); run.paused = true; }
				}
				// Custom non-embedded editors degrade to one completion row, never a second editor/footer.
				const customEditor = ui.getEditorComponent?.();
				if ((!owner.tui || owner.embedded === false || (customEditor && owner.embedded !== true)) && ui.setWidget) {
					if (!widgetVisible || widgetMessage !== message) { ui.setWidget(COMPLETION_WIDGET_KEY, [message], { placement: "aboveEditor" }); widgetVisible = true; widgetMessage = message; }
				}
			});
			repaint();
			return result;
		},
		clear() {
			owner.completion = undefined;
			hideWidget();
			const result = useUI((ui) => {
				if (lastMessage !== undefined) ui.setWorkingMessage();
				lastMessage = undefined;
				lastFrames = "";
				for (const loader of owner.runs.keys()) stopRun(owner, loader);
				owner.runs.clear();
			});
			repaint();
			return result;
		},
		dispose() { detach(false); },
	};
}
