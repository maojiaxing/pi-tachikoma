/** Durable tool/entry cards share the same live snapshots and redraw policy. */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { WorkflowSuite } from "../../workflow-suite.ts";
import { isWorkflowFinished, type WorkflowRecord } from "../../core/workflow/run-record.ts";
import { buildWorkflowView, type WorkflowView } from "./view-model.ts";
import { renderWorkflowCard, renderWorkflowEntryCard, WORKFLOW_ENTRY_TYPE, WORKFLOW_TICK_MS, type WorkflowEntryData } from "./card.ts";
import { WorkflowCardRedraws } from "./card-updates.ts";

const MODE_WIDGET_KEY = "pi-tachikoma:workflow-card-mode";
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object"; }
function workflowRecord(value: unknown): value is WorkflowRecord {
	return object(value) && value.version === 1 && typeof value.id === "string" && typeof value.state === "string" && object(value.meta)
		&& typeof value.meta.name === "string" && typeof value.meta.description === "string" && Array.isArray(value.meta.phases)
		&& Array.isArray(value.agents) && Array.isArray(value.logs) && typeof value.startedAt === "number";
}

export class WorkflowCardBindings {
	private readonly api: ExtensionAPI;
	private readonly suite: WorkflowSuite | undefined;
	private readonly views = new Map<string, WorkflowView>();
	/** Published only on allowed invalidation; unrelated regular-mode redraws must not change old rows. */
	private readonly displayedViews = new Map<string, { view: WorkflowView; frame: number }>();
	private readonly active = new Set<string>();
	private redraws: WorkflowCardRedraws;
	private unsubscribe: (() => void) | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private frame = 0;
	private tui: TUI | undefined;
	private modeUi: ExtensionContext["ui"] | undefined;
	private modeWidget: object | undefined;
	private initialSetting: unknown;
	private settingChanged = false;
	private lastMode: boolean | undefined;
	private disposed = false;

	constructor(api: ExtensionAPI, suite?: WorkflowSuite) {
		this.api = api; this.suite = suite;
		this.redraws = new WorkflowCardRedraws(() => this.isLive());
		api.registerEntryRenderer<WorkflowEntryData>(WORKFLOW_ENTRY_TYPE, (entry, options, theme) => {
			if (!entry.data || !workflowRecord(entry.data.record)) return undefined;
			const view = this.resolve(entry.data.runId, entry.data.record);
			this.track(view, () => this.tui?.requestRender());
			return this.component(view, theme, options.expanded, true);
		});
		api.on("session_start", (_event, context) => {
			this.dispose(); this.disposed = false;
			this.redraws = new WorkflowCardRedraws(() => this.isLive());
			this.views.clear(); this.displayedViews.clear(); this.active.clear(); this.frame = 0; this.settingChanged = false; this.lastMode = undefined;
			this.initialSetting = api.getSettings().tuiMode;
			if (!context.hasUI || context.mode !== "tui") return;
			this.modeUi = context.ui;
			this.unsubscribe = suite?.subscribe(() => this.refresh());
			this.refresh();
		});
		api.on("session_shutdown", () => this.dispose());
	}
	private setModeProbe(needed: boolean): void {
		const ui = this.modeUi;
		if (!ui || needed === !!this.modeWidget) return;
		if (!needed) { this.modeWidget = undefined; this.tui = undefined; ui.setWidget(MODE_WIDGET_KEY, undefined); return; }
		const token = {}; this.modeWidget = token;
		// Only live workflows need the actual renderer (which includes CLI mode overrides).
		// Install in a suite update, never during rendering or in an otherwise sidebar-only session.
		try {
			ui.setWidget(MODE_WIDGET_KEY, tui => {
				if (this.modeWidget === token) this.tui = tui;
				return { render: () => [], invalidate() {} };
			}, { placement: "belowEditor" });
		} catch (error) { this.modeWidget = undefined; this.tui = undefined; throw error; }
	}
	private isLive(): boolean {
		const setting = this.api.getSettings().tuiMode;
		if (setting !== this.initialSetting) this.settingChanged = true;
		return this.settingChanged ? setting !== "regular" : this.tui ? this.tui.mode === "fullscreen" : setting !== "regular";
	}
	private resolve(runId: string, fallback?: WorkflowRecord): WorkflowView | undefined {
		// list() and the persisted record are in-memory only; no journal/transcript loading at render time.
		// Prefer an authoritative journal even when an entry was first built before session_start.
		const record = this.suite?.list().find((run) => run.id === runId);
		const cached = this.views.get(runId);
		if (!record && cached) return cached;
		const source = record ?? fallback;
		if (!source) return undefined;
		const view = buildWorkflowView(source, Date.now(), { live: !!this.suite?.find(runId) });
		this.views.set(runId, view); return view;
	}
	private track(view: WorkflowView | undefined, invalidate: () => void): void {
		if (!view || this.disposed || !this.modeUi || isWorkflowFinished(view.state) || !this.suite?.find(view.id)) return;
		this.redraws.track(view.id, () => {
			this.displayedViews.set(view.id, { view: this.views.get(view.id) ?? view, frame: this.frame });
			invalidate();
		}); this.active.add(view.id);
		if (!this.timer) {
			this.timer = setInterval(() => { this.frame++; this.refresh(); }, WORKFLOW_TICK_MS);
			this.timer.unref?.();
		}
	}
	private component(initial: WorkflowView | undefined, theme: Theme, expanded: boolean, standalone: boolean, outputPad = 0): Component | undefined {
		if (!initial) return undefined;
		// A rebuild is explicit (opening/expanding/history navigation), so it takes a fresh frame.
		this.displayedViews.set(initial.id, { view: initial, frame: 0 });
		const pad = Number.isFinite(outputPad) ? Math.max(0, Math.floor(outputPad)) : 0;
		return {
			render: (width) => {
				const displayed = this.displayedViews.get(initial.id) ?? { view: initial, frame: 0 };
				const effectivePad = pad > 0 && width > pad ? pad : 0;
				const innerWidth = Math.max(1, width - effectivePad);
				const lines = (standalone ? renderWorkflowEntryCard(displayed.view, theme, { expanded, width: innerWidth, frame: displayed.frame })
					: renderWorkflowCard(displayed.view, theme, { expanded, width: innerWidth, frame: displayed.frame }))?.render(innerWidth) ?? [];
				return effectivePad ? lines.map((line) => `${" ".repeat(effectivePad)}${line}`) : lines;
			},
			invalidate() {},
		};
	}
	toolResult(details: unknown, theme: Theme, expanded: boolean, invalidate: () => void, outputPad = 0): Component | undefined {
		if (!object(details) || typeof details.runId !== "string") return undefined;
		const fallback = workflowRecord(details.record) ? details.record : undefined;
		const view = this.resolve(details.runId, fallback);
		this.track(view, invalidate);
		return this.component(view, theme, expanded, false, outputPad);
	}
	refresh(): void {
		if (this.disposed) return;
		const records = this.suite?.list() ?? [];
		const needsMode = records.some(record => !isWorkflowFinished(record.state) && !!this.suite?.find(record.id));
		if (needsMode) this.setModeProbe(true);
		const liveMode = this.isLive();
		if (this.lastMode !== undefined && liveMode !== this.lastMode) this.redraws.redrawAll();
		this.lastMode = liveMode;
		for (const id of this.active) if (!records.some((record) => record.id === id)) { this.active.delete(id); this.redraws.flush(id); }
		for (const record of records) {
			if (!this.active.has(record.id) && !this.views.has(record.id)) continue;
			this.views.set(record.id, buildWorkflowView(record, Date.now(), { live: !!this.suite?.find(record.id) }));
			if (isWorkflowFinished(record.state)) { this.active.delete(record.id); this.redraws.flush(record.id); }
			else this.redraws.request(record.id);
		}
		if (!this.active.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
		if (!needsMode) this.setModeProbe(false); // Keep the real renderer until the final flush.
	}
	dispose(): void {
		this.disposed = true;
		this.unsubscribe?.(); this.unsubscribe = undefined;
		if (this.timer) clearInterval(this.timer); this.timer = undefined;
		this.redraws.dispose(); this.active.clear();
		try { this.setModeProbe(false); } finally { this.tui = undefined; this.modeUi = undefined; }
	}
}
