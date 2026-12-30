import { keyHint, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import type { TUI } from "@earendil-works/pi-tui";
import { Box, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { basename } from "node:path";
import { Type } from "typebox";
import {
	boundedField,
	completeWorkflow,
	continuationContent,
	createContinuationQueue,
	finalAssistantStopReason,
	FOCUS_MODE_DISPLAY,
	focusScope,
	MAX_ORCHESTRATION_BLOCKER,
	MAX_ORCHESTRATION_GATES,
	MAX_ORCHESTRATION_NOTE,
	MAX_ORCHESTRATION_TITLE,
	MAX_ORCHESTRATION_TICKETS,
	ORCHESTRATION_PR_STATES,
	ORCHESTRATION_STATES,
	parkedAttention,
	positionalMarker,
	setOrchestration,
	recoverFocus,
	setWorkflowActivity,
	closePlanQuestion,
	restoreReachedDone,
	MAX_STEP_ITEM_TEXT,
	MAX_STEP_ITEMS,
	STEP_ITEM_STATES,
	setWorkflowTicketState,
	shouldNormalizeWorkflowDefinition,
	startWorkflowStep,
	tracksParentStep,
	transition,
	unlinkWorkflowTicketState,
	withWorkflowDefinition,
	WORKFLOW_ACTIVITIES,
	WORKFLOW_DEFINITION,
	type RuntimeEffect,
	type StepName,
	type WorkflowState,
} from "./core.ts";
import {
	CONTEXT_ENTRY_TYPE,
	MAX_ATTENTION,
	MAX_HAND_OFF_TITLE,
	MAX_GOAL,
	MAX_RECOMMENDATION,
	MAX_REMAINING,
	MAX_REMAINING_DETAIL,
	MAX_REPLY,
	REMAINING_LABELS,
	contextSnapshot,
	effectiveProjectCwd,
	handOffAttention,
	normalizeText,
	parseContextSnapshot,
	questionAttention,
	readTicketContext,
	stableRequestId,
	type PiAgentHubContextV1,
	type RemainingItem,
	type RemainingKind,
	type SessionAttention,
	type TicketContext,
} from "./session-context.ts";
import { applyPlanWidget } from "./plan-widget.ts";
import { baselines, closeoutKinds, mergeCommits, newCommits, runsGitCommit, workspaceRepos, type RepoBaseline, type WorkspaceRepo } from "./commit-facts.ts";
import { planReadback, readWorkflowPlan } from "./workflow-plan.ts";
import { brokenWorktreeSnapshot, clearedWorktreeSnapshot, projectWorktreeSnapshot, readWorktreeBinding, type WorktreeLifecycleSnapshot } from "./worktree-context.ts";
import { TodoPanel, TODO_PANEL_OVERLAY_OPTIONS, TODO_PANEL_SHORTCUT } from "./todo-panel.ts";

const ENTRY_TYPE = "workflow-runtime";
const EVENT_TYPE = "workflow-runtime-event";
const RESET_ENTRY_TYPE = "workflow-runtime-reset";
const FORK_COMPACT_ENV = "PI_AGENT_HUB_FORK_COMPACT";
const RESET_CAPABILITY = Symbol.for("pi-agent-hub.workflow-reset.v1");
const FORK_COMPACT_ATTEMPT = /^[A-Za-z0-9_-]{16,80}$/;
const SKILL_PREFIX = /^\/skill:([a-z0-9-]+)(?:\s|$)/;
const FOCUS_SKILL = "focus";
const TICKET_PATTERN = /\b([a-z][a-z0-9-]*-\d{3})\b/i;
const TICKET_ARG_PATTERN = /^([a-z][a-z0-9-]*-\d{3})$/i;
const FOCUS_PULSE_MS = 700;
const ADVANCE_SHORTCUT = "ctrl+shift+right";
const ADVANCE_DOUBLE_PRESS_MS = 800;

const TOKENS = {
	muted: "dim",
	rail: "borderMuted",
	activeFg: "accent",
	activeBg: "selectedBg",
	ticket: "dim",
} as const;

const WORKFLOW = WORKFLOW_DEFINITION;
const ACTIVITY_IDS = Object.values(WORKFLOW_ACTIVITIES).flatMap((items) => items.map((item) => item.id));

const STOP_NOTICES: Record<Exclude<RuntimeEffect, { kind: "continue" }>["reason"], string> = {
	"session-boundary": "Focus mode stopped at a session boundary. Reinvoke /skill:focus to continue.",
};

type CustomEntry = {
	type: string;
	customType?: string;
	data?: WorkflowState & { steps?: unknown; activeMode?: unknown; lens?: unknown; heldStep?: StepName };
};

type RestoredState = {
	state: WorkflowState;
	steps?: unknown;
};

type RuntimeEventDetails = {
	kind: "continuation" | "recovery";
	state: WorkflowState;
};

let activeTui: TUI | undefined;
let focusPulseOn = true;
let focusPulseTimer: ReturnType<typeof setInterval> | undefined;

function syncFocusPulse(active: boolean): void {
	if (!active) {
		if (focusPulseTimer) clearInterval(focusPulseTimer);
		focusPulseTimer = undefined;
		focusPulseOn = true;
		return;
	}

	if (focusPulseTimer) return;
	focusPulseTimer = setInterval(() => {
		focusPulseOn = !focusPulseOn;
		activeTui?.requestRender();
	}, FOCUS_PULSE_MS);
}

function isStepName(value: string): value is StepName {
	return WORKFLOW.some((step) => step.id === value);
}

function getStep(stepName?: StepName) {
	return WORKFLOW.find((step) => step.id === stepName);
}

function getStepIndex(stepName: StepName): number {
	return WORKFLOW.findIndex((step) => step.id === stepName);
}

function getNextStep(stepName: StepName): StepName | undefined {
	const index = getStepIndex(stepName);
	return WORKFLOW[index + 1]?.id;
}

function buildSkillCommand(stepName: StepName, ticketId?: string): string {
	return ticketId ? `/skill:${stepName} ${ticketId}` : `/skill:${stepName}`;
}

function extractSkill(text: string): string | undefined {
	return text.match(SKILL_PREFIX)?.[1];
}

function extractStep(text: string): StepName | undefined {
	const stepName = extractSkill(text);
	return stepName && isStepName(stepName) ? stepName : undefined;
}

function extractSkillTicket(text: string): string | undefined {
	const skillCall = text.match(/^\/skill:[a-z0-9-]+\s+([^\s]+)/i)?.[1];
	return skillCall && TICKET_ARG_PATTERN.test(skillCall) ? skillCall.toLowerCase() : undefined;
}

function deliveredSkill(text: string): { name: string; ticketId?: string } | undefined {
	const rawName = extractSkill(text);
	if (rawName) return { name: rawName, ticketId: extractSkillTicket(text) };
	const name = text.match(/^<skill name="([a-z0-9-]+)"(?:\s[^>]*)?>/)?.[1];
	if (!name) return undefined;
	const closing = text.lastIndexOf("</skill>");
	const arg = closing >= 0 ? text.slice(closing + "</skill>".length).trim().split(/\s+/, 1)[0] : undefined;
	return { name, ...(arg && TICKET_ARG_PATTERN.test(arg) ? { ticketId: arg.toLowerCase() } : {}) };
}

function userMessageText(message: unknown): string | undefined {
	if (!message || typeof message !== "object" || !("role" in message) || message.role !== "user" || !("content" in message)) return undefined;
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return undefined;
	return message.content
		.filter((part): part is { type: "text"; text: string } => Boolean(part && typeof part === "object" && part.type === "text" && typeof part.text === "string"))
		.map((part) => part.text)
		.join("\n");
}

function parseTicketArg(text: string): string | undefined {
	return text.trim().match(TICKET_ARG_PATTERN)?.[1]?.toLowerCase();
}

function ticketIdFrom(text: string): string | undefined {
	return text.match(TICKET_PATTERN)?.[1]?.toLowerCase();
}

function newRunId(): string {
	return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function findLatestContext(entries: unknown[]): PiAgentHubContextV1 | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: string; customType?: string; data?: unknown };
		if (entry?.type !== "custom" || entry.customType !== CONTEXT_ENTRY_TYPE) continue;
		return parseContextSnapshot(entry.data);
	}
	return undefined;
}

function findLatestEntry(entries: unknown[]): CustomEntry["data"] {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as CustomEntry;
		if (entry?.type === "custom" && entry.customType === ENTRY_TYPE && entry.data) return entry.data;
	}
	return undefined;
}

function findLatestState(entries: unknown[]): RestoredState {
	const data = findLatestEntry(entries);
	if (!data) return { state: {} };
	// Workflow display fields are recomputed, and the plan is read from its file: an older entry's copy may be stale.
	const { steps, activeMode: _activeMode, lens: _lens, heldStep, plan: _plan, ...state } = data;
	return { state: heldStep ? { ...state, activeStep: heldStep } : state, steps };
}

// Key order and the fields a restore recomputes or drops do not count as a change.
function canonicalEntry(entry: Record<string, unknown>): string {
	const { plan: _plan, updatedAt: _updatedAt, ...rest } = entry;
	return JSON.stringify(rest, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
		? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
		: value);
}

function renderTicket(theme: ExtensionContext["ui"]["theme"], ticketId?: string): string {
	return ticketId ? `${theme.fg(TOKENS.rail, " · ")}${theme.fg(TOKENS.ticket, ticketId)}` : "";
}

function focusShort(): string {
	return FOCUS_MODE_DISPLAY.label;
}

function renderStepShort(step: (typeof WORKFLOW)[number], state: WorkflowState): string {
	if (step.id === "execute" && state.execution?.mode === "focus") return focusShort();
	return step.short;
}

function renderRail(state: WorkflowState, theme: ExtensionContext["ui"]["theme"]): { full: string; compact: string } {
	const activeStep = getStep(state.activeStep);
	if (!activeStep) {
		if (state.execution?.scope !== "standalone") return { full: "", compact: "" };
		const focus = theme.bg(TOKENS.activeBg, theme.fg(TOKENS.activeFg, focusShort()));
		return { full: focus, compact: focus };
	}

	const separator = theme.fg(TOKENS.rail, " ─ ");
	const activeIndex = getStepIndex(activeStep.id);
	const full = WORKFLOW.map((step, index) => {
		const marker = positionalMarker(index, activeIndex, state.currentStepComplete === true);
		const focused = step.id === "execute" && index === activeIndex && state.execution?.mode === "focus";
		const displayMarker = focused ? (focusPulseOn ? "◆" : "◇") : marker;
		const display = `${displayMarker} ${step.id === "execute" && state.execution?.mode === "focus" ? renderStepShort(step, state) : step.label}`;
		return index === activeIndex && marker === "◉"
			? theme.bg(TOKENS.activeBg, theme.fg(TOKENS.activeFg, display))
			: theme.fg(index <= activeIndex ? TOKENS.activeFg : TOKENS.muted, display);
	}).join(separator);

	const focused = activeStep.id === "execute" && state.execution?.mode === "focus";
	const marker = focused ? (focusPulseOn ? "◆" : "◇") : positionalMarker(activeIndex, activeIndex, state.currentStepComplete === true);
	const positioned = `${marker} ${renderStepShort(activeStep, state)}`;
	const compact = `${theme.fg(TOKENS.muted, `${activeIndex + 1}/${WORKFLOW.length} `)}${
		marker === "◉" ? theme.bg(TOKENS.activeBg, theme.fg(TOKENS.activeFg, positioned)) : theme.fg(TOKENS.activeFg, positioned)
	}`;
	return { full, compact };
}

function renderIndicator(
	width: number,
	state: WorkflowState,
	theme: ExtensionContext["ui"]["theme"],
): string {
	const rail = renderRail(state, theme);
	if (!rail.full) return "";
	const ticket = renderTicket(theme, state.ticketId);
	const full = `${rail.full}${ticket}`;
	if (visibleWidth(full) <= width) return full;

	const compact = `${rail.compact}${ticket}`;
	if (visibleWidth(compact) <= width) return compact;

	return truncateToWidth(rail.compact, width);
}

function applyWidget(ctx: ExtensionContext, state: WorkflowState): void {
	syncFocusPulse(state.execution?.mode === "focus");
	if (!state.activeStep && !state.execution) return ctx.ui.setWidget(ENTRY_TYPE, undefined);
	ctx.ui.setWidget(ENTRY_TYPE, (tui, theme) => {
		activeTui = tui;
		return {
			render(width: number): string[] {
				const line = renderIndicator(width, state, theme);
				return line ? [line] : [];
			},
			invalidate(): void {},
		};
	});
}

function focusMessage(state: WorkflowState, kind: RuntimeEventDetails["kind"], display: boolean) {
	return {
		customType: EVENT_TYPE,
		content: continuationContent(state),
		display,
		details: { kind, state } satisfies RuntimeEventDetails,
	};
}

function emitContinuation(pi: ExtensionAPI, state: WorkflowState): void {
	pi.sendMessage(focusMessage(state, "continuation", true), {
		triggerTurn: true,
		deliverAs: "followUp",
	});
}

function emitRecovery(pi: ExtensionAPI, state: WorkflowState): void {
	pi.sendMessage(focusMessage(state, "recovery", false), { deliverAs: "steer" });
}

function applyEffects(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	getState: () => WorkflowState,
	effects: RuntimeEffect[],
	queue: ReturnType<typeof createContinuationQueue>,
): void {
	for (const effect of effects) {
		if (effect.kind === "notify-stop") {
			ctx.ui.notify(STOP_NOTICES[effect.reason], "info");
			continue;
		}
		queue.enqueue(
			effect.runId,
			() => getState().execution?.runId,
			() => emitContinuation(pi, getState()),
		);
	}
}

function detachedForkReset(request: unknown) {
	if (!request || typeof request !== "object" || Array.isArray(request)
		|| Object.keys(request).some(key => !["version", "id", "digest", "worktree"].includes(key))) return;
	const { version, id, digest, worktree } = request as Record<string, unknown>;
	if (version !== 1 || typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)
		|| typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return;

	const updatedAt = Date.now();
	let cleared: WorktreeLifecycleSnapshot | undefined;
	if (worktree !== undefined) {
		if (!worktree || typeof worktree !== "object" || Array.isArray(worktree)
			|| Object.keys(worktree).some(key => key !== "recordId" && key !== "revision")) return;
		const { recordId, revision } = worktree as Record<string, unknown>;
		if (typeof recordId !== "string" || normalizeText(recordId, 128) !== recordId
			|| typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 || revision === Number.MAX_SAFE_INTEGER) return;
		cleared = clearedWorktreeSnapshot({ version: 1, recordId, revision, producer: "rules", updatedAt });
	}
	return {
		version, id, digest,
		entries: [
			{ customType: CONTEXT_ENTRY_TYPE, data: contextSnapshot(undefined, undefined, updatedAt, cleared) },
			{ customType: ENTRY_TYPE, data: withWorkflowDefinition({ updatedAt }) },
			{ customType: RESET_ENTRY_TYPE, data: { version, id, status: "ready" } },
		],
	};
}

export default function workflowRuntime(
	pi: ExtensionAPI,
	dependencies: { readBinding?: typeof readWorktreeBinding } = {},
): void {
	const readBinding = dependencies.readBinding ?? readWorktreeBinding;
	const rawForkCompactAttempt = process.env[FORK_COMPACT_ENV];
	const forkCompactAttempt = rawForkCompactAttempt && FORK_COMPACT_ATTEMPT.test(rawForkCompactAttempt)
		? rawForkCompactAttempt
		: undefined;
	const capability = { version: 1 as const };
	const capabilities = globalThis as typeof globalThis & Record<PropertyKey, unknown>;
	capabilities[RESET_CAPABILITY] = capability;
	const unsubscribeForkReset = pi.events.on("pi-agent-hub:fork-reset", (request) => {
		const reply = detachedForkReset(request);
		if (reply) pi.events.emit("pi-agent-hub:fork-reset-ready", reply);
	});
	let forkCompactHandled = false;
	let state: WorkflowState = {};
	let ticketContext: TicketContext | undefined;
	let ticketName: string | undefined;
	let worktreeLifecycle: WorktreeLifecycleSnapshot | undefined;
	// It belongs to the session: a cleared workflow, another ticket or a move to another branch keeps it.
	let remaining: RemainingItem[] | undefined;
	let lastPublishedContext = "";
	let recoveryPending = false;
	let lastAdvanceShortcutAt = 0;
	let generation = 0;
	// Changes at each session start and shutdown and at each clear, so a restore still reading is abandoned.
	let restoreRun = 0;
	let currentAttention: SessionAttention | undefined;
	let sessionGoal: PiAgentHubContextV1["progress"];
	const publishWorkflow = (nextState: WorkflowState) => {
		pi.appendEntry(ENTRY_TYPE, { ...withWorkflowDefinition(nextState), updatedAt: Date.now() });
	};
	let deferredWorkflowInputs: Array<{ name: string; ticketId?: string; text: string }> = [];
	// Commit-step bash calls in flight: their step run, closeout kinds and each workspace repo's HEAD reflog length at start.
	const pendingCommitCalls = new Map<string, { run: number; closeout: Array<"archived" | "ticketDone">; repos?: RepoBaseline[] }>();
	// Changes whenever step facts reset, so late tool completions cannot write into a later step run.
	let factsRun = 0;
	const continuationQueue = createContinuationQueue();

	const setState = (pi: ExtensionAPI, ctx: ExtensionContext, nextState: WorkflowState, publish = true): WorkflowState => {
		// A new step run or ticket, or facts that were just cleared, start a new facts run.
		if (nextState.activeStep !== state.activeStep || nextState.ticketId !== state.ticketId || (state.stepFacts && !nextState.stepFacts)) {
			factsRun += 1;
			pendingCommitCalls.clear();
		}
		const updated = { ...nextState, updatedAt: Date.now() };
		if (publish) publishWorkflow(updated);
		applyWidget(ctx, updated);
		applyPlanWidget(ctx, updated.plan);
		return updated;
	};

	// Dismissing the rail keeps the orchestration snapshot; only /wf-clear or an empty set_orchestration clears it.
	const clearWorkflowRail = (pi: ExtensionAPI, ctx: ExtensionContext): WorkflowState => setState(pi, ctx, state.orchestration ? { orchestration: state.orchestration } : {});

	// Every step start, even of the same step, begins a new facts run that drops calls still in flight.
	const startStep = (base: WorkflowState, step: StepName, source: Parameters<typeof startWorkflowStep>[2]): WorkflowState => {
		factsRun += 1;
		pendingCommitCalls.clear();
		return startWorkflowStep(base, step, source);
	};

	const clearTicketContext = () => {
		ticketContext = undefined;
		ticketName = undefined;
		sessionGoal = undefined;
		if (worktreeLifecycle && !worktreeLifecycle.cleared) worktreeLifecycle = clearedWorktreeSnapshot(worktreeLifecycle);
	};

	// Kickoff and restore share the same boundary. Focus and the parent's own Plan step belong to the run.
	const orchestratorState = (base: WorkflowState): WorkflowState => {
		clearTicketContext();
		if (!base.ticketId && !base.worktreeRecord) return base;
		return { ...unlinkWorkflowTicketState(base), execution: base.execution };
	};

	const clearTaskState = (
		ctx: ExtensionContext,
		mode: "ticket" | "full",
		baseState: WorkflowState = state,
	): WorkflowState => {
		generation += 1;
		restoreRun += 1;
		recoveryPending = false;
		deferredWorkflowInputs = [];
		clearTicketContext();
		lastAdvanceShortcutAt = 0;
		const stopped = baseState.execution ? transition(baseState, { type: "end-focus" }).state : baseState;
		const nextState = mode === "ticket" ? unlinkWorkflowTicketState(stopped, "command") : {};
		currentAttention = parkedAttention(nextState.orchestration);
		publishContext(currentAttention);
		state = setState(pi, ctx, nextState);
		return state;
	};

	const publishContext = (attention?: SessionAttention) => {
		const snapshot = contextSnapshot(ticketContext, attention, Date.now(), worktreeLifecycle, sessionGoal, remaining);
		const comparable = JSON.stringify({ ...snapshot, updatedAt: 0 });
		if (comparable === lastPublishedContext) return;
		lastPublishedContext = comparable;
		pi.appendEntry(CONTEXT_ENTRY_TYPE, snapshot);
	};

	type BindingRead = { root?: string; snapshot?: WorktreeLifecycleSnapshot; clear?: true; broken?: true };
	const readAuthoritativeBinding = async (ctx: ExtensionContext, ticketId: string): Promise<BindingRead> => {
		if (!state.worktreeRecord) return { root: effectiveProjectCwd(ctx.cwd), clear: true };
		const binding = await readBinding(state.worktreeRecord, ticketId);
		return binding ? { root: binding.authoredRoot, snapshot: binding.snapshot } : { broken: true };
	};

	const applyBindingRead = (read: BindingRead, issue?: string) => {
		let next = worktreeLifecycle;
		if (read.clear && next && !next.cleared) next = clearedWorktreeSnapshot(next);
		else if ((read.broken || issue) && (read.snapshot ?? next)) {
			const base = read.snapshot && next?.recordId === read.snapshot.recordId && next.revision >= read.snapshot.revision ? next : (read.snapshot ?? next!);
			next = brokenWorktreeSnapshot(base, issue);
		}
		else if (read.snapshot) next = projectWorktreeSnapshot(read.snapshot, next);
		if (JSON.stringify(next) !== JSON.stringify(worktreeLifecycle)) {
			worktreeLifecycle = next;
			publishContext(currentAttention);
		}
	};

	const refreshPlan = async (ctx: ExtensionContext, publish = true) => {
		const requestGeneration = generation;
		const requestedTicketId = state.ticketId;
		const requestedBinding = state.worktreeRecord;
		const bindingRead = requestedTicketId ? await readAuthoritativeBinding(ctx, requestedTicketId) : {};
		if (requestGeneration !== generation || requestedTicketId !== state.ticketId || requestedBinding !== state.worktreeRecord) return undefined;
		const root = bindingRead.root;
		const requestedTicket = root && requestedTicketId ? await readTicketContext(root, requestedTicketId) : undefined;
		const result = requestedTicket?.planFile && root ? await readWorkflowPlan(root, requestedTicket.planFile) : {};
		if (requestGeneration !== generation || requestedTicketId !== state.ticketId || requestedBinding !== state.worktreeRecord) return undefined;
		const bindingIssue = requestedBinding && !bindingRead.broken
			? !requestedTicket ? "Bound authored root does not contain the workflow ticket"
				: !requestedTicket.planFile || !result.found ? "Bound workflow ticket plan is missing or invalid" : undefined
			: undefined;
		applyBindingRead(bindingRead, bindingIssue);
		const freshTicket = requestedTicket ?? (requestedTicketId ? { id: requestedTicketId } : undefined);
		if (JSON.stringify(freshTicket) !== JSON.stringify(ticketContext)) {
			if (freshTicket) sessionGoal = undefined;
			ticketContext = freshTicket;
			publishContext(currentAttention);
		}
		const projection = state.activeStep ? result.projection : undefined;
		const current = JSON.stringify(state.plan);
		if (JSON.stringify(projection) !== current) {
			const next = { ...state, plan: projection };
			// A plan change that leaves the entry unchanged, such as a task checked during Commit, only updates the footer.
			state = setState(pi, ctx, next, publish && canonicalEntry(withWorkflowDefinition(next)) !== canonicalEntry(withWorkflowDefinition(state)));
		}
		else applyPlanWidget(ctx, state.plan);
		return { ticket: requestedTicket, ...result };
	};

	const selectTicket = async (
		ctx: ExtensionContext,
		ticketId: string,
		// "title" renames only to the ticket's own title; "never" keeps the session's name.
		naming: "always" | "title" | "never" = "always",
		attention?: typeof currentAttention,
		publish = true,
	) => {
		const requestGeneration = ++generation;
		const requestedBinding = state.worktreeRecord;
		const bindingRead = await readAuthoritativeBinding(ctx, ticketId);
		const selectedTicket = bindingRead.root ? await readTicketContext(bindingRead.root, ticketId) : undefined;
		if (requestGeneration !== generation || requestedBinding !== state.worktreeRecord) return false;
		applyBindingRead(bindingRead, requestedBinding && !bindingRead.broken && !selectedTicket ? "Bound authored root does not contain the workflow ticket" : undefined);
		const selected = selectedTicket ?? { id: ticketId };
		const previousTicketName = ticketContext?.id === ticketId ? ticketName : undefined;
		sessionGoal = undefined;
		ticketContext = selected;
		ticketName = selected.title ?? previousTicketName ?? (naming === "always" ? undefined : pi.getSessionName());
		currentAttention = attention ?? parkedAttention(state.orchestration);
		publishContext(currentAttention);
		let nameApplied = false;
		if (ticketName) {
			if (naming !== "never" && pi.getSessionName() !== ticketName) pi.setSessionName(ticketName);
			nameApplied = true;
		} else if (naming === "always") {
			ticketName = ticketId;
			pi.setSessionName(ticketName);
			nameApplied = true;
		}
		await refreshPlan(ctx, publish);
		return nameApplied;
	};

	pi.registerMessageRenderer(EVENT_TYPE, (message, { expanded }, theme) => {
		const details = message.details as RuntimeEventDetails | undefined;
		const eventState = details?.state;
		const execution = eventState?.execution;
		const progress = execution ? ` · next turn ${execution.turnsCompleted + 1}` : "";
		if (!expanded) {
			return new Text(
				`${theme.fg("customMessageLabel", theme.bold("Focus"))}${theme.fg("dim", " · ")}${theme.fg("customMessageText", `Continuing${progress}`)} ${theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`)}`,
				0,
				0,
			);
		}

		const box = new Box(1, 1, (value) => theme.bg("customMessageBg", value));
		box.addChild(new Text(theme.fg("customMessageLabel", theme.bold("Focus")), 0, 0));
		box.addChild(new Spacer(1));
		box.addChild(new Text(theme.fg("customMessageText", String(message.content)), 0, 0));
		return box;
	});

	const linkTicket = async (ctx: ExtensionContext, ticketId: string, recordPath: string | undefined, source: "command" | "tool") => {
		if (state.orchestration) return "Orchestrators manage the run. Link the ticket in its worker session instead.";
		if (recordPath) {
			const validationGeneration = generation;
			const { worktreeRecord, ticketId: priorTicket } = state;
			const binding = await readBinding(recordPath, ticketId);
			if (validationGeneration !== generation || worktreeRecord !== state.worktreeRecord || priorTicket !== state.ticketId) {
				return "Workflow changed while the worktree binding was being validated; the binding was not applied.";
			}
			if (!binding) return "The worktree record is missing, invalid, or belongs to another ticket.";
		}
		state = setState(pi, ctx, { ...setWorkflowTicketState(state, ticketId, source), ...(recordPath ? { worktreeRecord: recordPath } : {}) });
		if (recordPath || ticketContext?.id !== ticketId) await selectTicket(ctx, ticketId);
	};

	pi.registerCommand("wf-ticket", {
		description: "Set or clear the active workflow ticket",
		handler: async (args, ctx) => {
			const rawArg = (args ?? "").trim();
			if (rawArg === "clear") {
				if (state.orchestration) return ctx.ui.notify("The orchestrator has no linked ticket.", "info");
				clearTaskState(ctx, "ticket");
				ctx.ui.notify("Workflow ticket cleared. Workflow progress is retained.", "info");
				return;
			}
			const [ticketArg, recordPath, ...extra] = rawArg.split(/\s+/u);
			const ticketId = parseTicketArg(ticketArg ?? "");
			if (!ticketId || extra.length) {
				ctx.ui.notify("Usage: /wf-ticket <ticket-id> [absolute-worktree-record] | clear", "warning");
				return;
			}
			const error = await linkTicket(ctx, ticketId, recordPath, "command");
			if (error) return ctx.ui.notify(error, "warning");
			ctx.ui.notify(`Workflow ticket set to ${ticketId}.`, "info");
		},
	});

	pi.registerCommand("wf-clear", {
		description: "Clear the workflow and unlink its ticket",
		handler: async (_args, ctx) => {
			clearTaskState(ctx, "full");
			ctx.ui.notify("Workflow and ticket cleared.", "info");
		},
	});

	pi.registerCommand("session-name-refresh", {
		description: "Refresh the session name from the linked ticket",
		handler: async (_args, ctx) => {
			if (!ticketContext) return ctx.ui.notify("No linked ticket. Use /name to rename this session.", "info");
			const ticketId = ticketContext.id;
			const ok = await selectTicket(ctx, ticketId, "always", currentAttention);
			ctx.ui.notify(ok ? `Session renamed to “${pi.getSessionName()}” from ${ticketId}.` : "Could not refresh the session name.", ok ? "info" : "warning");
		},
	});

	const openTodos = async (ctx: ExtensionContext) => {
		const refreshed = await refreshPlan(ctx);
		if (!refreshed) return;
		if (!refreshed.ticket || !refreshed.plan) return ctx.ui.notify("No active ticket plan checklist.", "warning");
		if (ctx.mode !== "tui") return ctx.ui.notify("The plan checklist drawer requires TUI mode.", "warning");
		await ctx.ui.custom<void>((tui, theme, _keys, done) => new TodoPanel(tui, theme, refreshed.ticket!.id, refreshed.plan!, () => done()), { overlay: true, overlayOptions: TODO_PANEL_OVERLAY_OPTIONS });
	};
	pi.registerCommand("wf-todos", { description: "Open the active workflow plan checklist", handler: async (_args, ctx) => openTodos(ctx) });
	pi.registerShortcut(TODO_PANEL_SHORTCUT, { description: "Open the active workflow plan checklist", handler: openTodos });

	pi.registerTool({
		name: "set_session_name",
		label: "Set Session Name",
		description: "Name the Pi session and optionally set its intended outcome. A different name without a goal clears the old goal.",
		promptSnippet: "Name the session and set its optional goal in one call",
		promptGuidelines: [
			"Name an unnamed session as soon as the subject is clear, even for a question. Use 1–3 concrete words in Title Case. For substantive work include goal: the intended outcome, not current activity. Preserve user-chosen names.",
			"Call set_session_name again only on request or a clear change of task or goal, not for follow-ups or progress. Never clear a ticket to rename. Tickets use set_workflow_ticket; orchestrators use set_orchestration instead.",
		],
		parameters: Type.Object({
			name: Type.String({ minLength: 1 }),
			goal: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_GOAL, description: "Stable outcome for this session, not a goal-mode request" })),
		}),
		async execute(_id, params) {
			const linked = state.ticketId ?? ticketContext?.id;
			if (linked && (params.name !== ticketName || params.goal !== undefined)) {
				throw new Error(`Session is linked to ${linked} and keeps its ticket title and goal.`);
			}
			if (state.orchestration && params.goal !== undefined) throw new Error("Set the run goal with set_orchestration.");
			if (!params.name.trim()) throw new Error("Session name cannot be blank.");
			const goal = boundedField(params.goal, MAX_GOAL, "goal");
			const rename = pi.getSessionName() !== params.name;
			if (rename) pi.setSessionName(params.name);
			if (goal && goal !== sessionGoal?.goal) sessionGoal = { goal, updatedAt: Date.now() };
			else if (rename && !goal) sessionGoal = undefined;
			publishContext(currentAttention);
			return { content: [{ type: "text", text: `Session named: ${params.name}` }], details: params };
		},
	});

	pi.registerTool({
		name: "set_workflow_step",
		label: "Set Workflow Step",
		description: "Set the active workflow step and indicator without invoking its skill. Allows direct and backward changes. Repeating a step only restarts a completed Plan during orchestration.",
		promptSnippet: "Set the workflow indicator before starting an authorized step",
		promptGuidelines: [
			"Use set_workflow_step before starting a user-authorized workflow step, including explicitly requested chains. Read and follow that step's skill; reading it alone does not update the indicator.",
			"set_workflow_step does not authorize additional work. Do not advance from handoff labels alone. Await the step change before publishing its activities.",
		],
		parameters: Type.Object({ stepId: StringEnum(WORKFLOW_DEFINITION.map((step) => step.id)) }),
		async execute(_id, params, _signal, _update, ctx) {
			const nextPlan = state.orchestration && params.stepId === "plan-md" && state.currentStepComplete;
			if (state.activeStep !== params.stepId || nextPlan) {
				generation += 1;
				recoveryPending = false;
				const interrupted = state.execution
					? transition(state, { type: "end-focus" })
					: { state, effects: [] as RuntimeEffect[] };
				state = setState(pi, ctx, startStep(interrupted.state, params.stepId, "tool"));
				await refreshPlan(ctx);
				applyEffects(pi, ctx, () => state, interrupted.effects, continuationQueue);
			}
			return { content: [{ type: "text", text: `Workflow step: ${params.stepId}.` }], details: { stepId: params.stepId } };
		},
	});

	pi.registerTool({
		name: "set_workflow_activity",
		label: "Set Workflow Activity",
		description: "Publish a fixed activity for the active workflow step.",
		parameters: Type.Object({
			activityId: StringEnum(ACTIVITY_IDS as [string, ...string[]]),
			items: Type.Optional(Type.Array(Type.Object({
				text: Type.String({ minLength: 1, maxLength: MAX_STEP_ITEM_TEXT, description: "Short title of one finding or candidate" }),
				state: StringEnum(STEP_ITEM_STATES),
			}), { maxItems: MAX_STEP_ITEMS, description: "Review findings or Reflect candidates with their state; replaces the step's list. Review and Reflect only." })),
		}),
		async execute(_id, params, _signal, _update, ctx) {
			let checklist = "";
			if (params.activityId === "plan-ready" && state.ticketId) {
				const read = await refreshPlan(ctx);
				if (!read) throw new Error("Workflow changed while checking the plan.");
				checklist = ` ${planReadback(read)}`;
			}
			state = setState(pi, ctx, setWorkflowActivity(state, params.activityId, params.items));
			const activity = state.activity!;
			const text = `Workflow activity: ${activity.label}${activity.pass ? ` (pass ${activity.pass})` : ""}.${checklist}`;
			return { content: [{ type: "text", text }], details: { activity } };
		},
	});

	pi.registerTool({
		name: "set_workflow_ticket",
		label: "Set Workflow Ticket",
		description: "Set the active workflow ticket shown in the Pi workflow rail.",
		// Binding validation is async: a sibling set_workflow_step running beside it would invalidate the link.
		executionMode: "sequential",
		promptSnippet: "Set the active workflow ticket for the current workflow session",
		promptGuidelines: [
			"Use set_workflow_ticket for this session's own ticket. Orchestrators use set_orchestration instead, including during planning.",
		],
		parameters: Type.Object({
			ticketId: Type.String({ description: "Ticket id like engine-003" }),
			worktreeRecord: Type.Optional(Type.String({ description: "Exact absolute Rules worktree.json path" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const ticketId = parseTicketArg(params.ticketId);
			if (!ticketId) throw new Error("Invalid ticket id. Use format like engine-003.");
			const error = await linkTicket(ctx, ticketId, params.worktreeRecord, "tool");
			if (error) throw new Error(error);
			return {
				content: [{ type: "text", text: `Workflow ticket set to ${ticketId}.` }],
				details: { ticketId },
			};
		},
	});

	pi.registerTool({
		name: "complete_workflow",
		label: "Complete Workflow",
		description: "Mark Commit complete after successful closeout and retain the terminal workflow indicator.",
		promptSnippet: "Complete the active workflow only after successful Commit closeout",
		promptGuidelines: [
			"Use complete_workflow only during commit, after every required repository commit succeeds and tracked feature and plan closeout is complete.",
			"Do not use complete_workflow when commit work failed, is blocked, or still has required closeout work.",
		],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const ticketId = state.ticketId;
			state = setState(pi, ctx, completeWorkflow(state));
			recoveryPending = false;
			ctx.ui.notify("Workflow completed.", "info");
			return {
				content: [{ type: "text", text: "Workflow completed; the terminal indicator is retained." }],
				details: { ticketId },
			};
		},
	});

	pi.registerTool({
		name: "set_remaining",
		label: "Set Remaining",
		description: "Record what is still left after the committed work, such as a merge or worktree cleanup, for the session's dashboard row. Replaces the whole list; an empty list clears it.",
		promptSnippet: "Record the merge or cleanup still left after a commit",
		promptGuidelines: [
			"Use set_remaining when committed work still needs a merge or a cleanup, before complete_workflow, and again each time that changes. Send every item still left, one per repository.",
			"Use merge while a branch or pull request waits to be merged, cleanup once it is merged and a worktree or branch remains, and check when a cleanup failed or its result is uncertain. Remove an item only when it is verified done or the user drops it.",
			"set_remaining only records. It does not authorize a push, merge or cleanup.",
		],
		parameters: Type.Object({
			items: Type.Array(Type.Object({
				kind: StringEnum(Object.keys(REMAINING_LABELS) as RemainingKind[]),
				detail: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_REMAINING_DETAIL, description: "What it is about, such as 'PR #42' or a repository name" })),
			}), { maxItems: MAX_REMAINING }),
		}),
		async execute(_toolCallId, params) {
			const items = params.items.map(({ kind, detail }) => {
				const text = normalizeText(detail, MAX_REMAINING_DETAIL);
				return { label: REMAINING_LABELS[kind], ...(text ? { detail: text } : {}) };
			});
			remaining = items.length ? items : undefined;
			publishContext(currentAttention);
			return { content: [{ type: "text", text: items.length ? `Recorded as left: ${items.map((item) => item.label).join(", ")}.` : "Nothing is left." }], details: { items } };
		},
	});

	pi.registerTool({
		name: "clear_workflow",
		label: "Clear Workflow",
		description: "Clear a completed Commit workflow and unlink its ticket without changing the session name or backlog.",
		promptSnippet: "Clear a completed workflow when the user moves to an unrelated task",
		promptGuidelines: [
			"After Commit is complete, use clear_workflow only when the user clearly switches to an unrelated task, then use set_session_name. Keep the workflow on completion and for related follow-ups. For a new ticket, use set_workflow_ticket instead.",
		],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			if (state.activeStep !== "commit" || !state.currentStepComplete || state.orchestration || state.execution?.mode === "focus") {
				throw new Error("Agent clearing requires a completed Commit with no orchestration or focus session.");
			}
			clearTaskState(ctx, "full");
			return { content: [{ type: "text", text: "Workflow and ticket cleared." }], details: {} };
		},
	});

	pi.registerTool({
		name: "start_focus",
		label: "Start Focus",
		description: "Enable autonomous focus mode for long-running Execute or standalone work.",
		promptSnippet: "Enable focus mode when the current bounded task should continue autonomously across turns",
		promptGuidelines: [
			"Use start_focus during Execute or outside an active workflow when approved in-scope work is likely to require multiple turns without immediate user input.",
			"Do not use start_focus during planning, review, reflection, or commit, or when a user decision or external dependency is already needed.",
			"Focus does not start or advance workflow steps. Do so only when the user explicitly requests a step.",
		],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			if (state.execution) throw new Error("Focus mode is already active.");
			const scope = focusScope(state);
			if (!scope) throw new Error(`Focus mode cannot start during ${state.activeStep}.`);
			recoveryPending = false;
			const result = transition(state, {
				type: "activate-focus",
				scope,
				ticketId: state.ticketId,
				runId: newRunId(),
			});
			state = setState(pi, ctx, { ...result.state, source: "tool" });
			ctx.ui.notify("Focus mode enabled.", "info");
			const work = scope === "execute" ? "current Execute work" : "current user task";
			return {
				content: [
					{
						type: "text",
						text: `Focus mode is active. Continue the ${work} until it is complete or blocked, then call end_focus.`,
					},
				],
				details: { scope, ticketId: state.ticketId },
			};
		},
	});

	pi.registerTool({
		name: "end_focus",
		label: "End Focus",
		description: "End active focus mode after the work is completed or blocked.",
		promptSnippet: "End focus mode with an outcome and concise summary",
		promptGuidelines: [
			"When focus mode is active, call end_focus only after the requested outcome is complete and verified, or when progress requires user input or an external dependency.",
			"Do not call end_focus merely to report progress while actionable work remains.",
		],
		parameters: Type.Object({
			outcome: StringEnum(["completed", "blocked"] as const),
			summary: Type.String({ minLength: 1, description: "Concise completion summary or blocker explanation" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!state.execution) throw new Error("Focus mode is not active.");
			recoveryPending = false;
			const result = transition(state, { type: "end-focus" });
			state = setState(pi, ctx, result.state);
			ctx.ui.notify(`Focus mode ended: ${params.outcome}.`, "info");
			return {
				content: [
					{
						type: "text",
						text: `Focus mode ended with outcome ${params.outcome}. Give the user a final response now. Summary: ${params.summary}`,
					},
				],
				details: { outcome: params.outcome, summary: params.summary },
			};
		},
	});

	pi.registerTool({
		name: "hand_off",
		label: "Hand Off",
		description: "Tell the user that work is ready for review or blocked, with an optional recommendation, suggested reply and evidence.",
		promptSnippet: "Hand finished or blocked work back to the user",
		promptGuidelines: [
			"Call hand_off as the final action of a turn that hands work back: kind ready when a requested outcome is ready for review, kind blocked when you cannot continue without the user or an external dependency.",
			"Do not call hand_off for progress updates or ordinary answers. Use ask_user_question for questions.",
			"Set title to the outcome or blocker in at most 60 characters, such as 'PR #6 ready: 5 of 7 merged'. The user reads it in a one-line list row, so it must make sense alone; text gives the detail.",
			"Set recommendation to the next action you advise. Set artifact to an existing file or URL that holds the evidence, such as a plan, validation notes, or a pull request.",
			"Set reply to what the user would most likely say back, in first person and specific enough to act on, such as 'Yes, commit it and install.'; omit it when there is no likely answer.",
		],
		parameters: Type.Object({
			kind: StringEnum(["ready", "blocked"] as const),
			title: Type.String({ minLength: 1, maxLength: MAX_HAND_OFF_TITLE, description: "The outcome or blocker in one short line" }),
			text: Type.String({ minLength: 1, maxLength: MAX_ATTENTION, description: `What is ready or what blocks progress, in at most ${MAX_ATTENTION} characters` }),
			recommendation: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_RECOMMENDATION, description: `The next action you advise, in at most ${MAX_RECOMMENDATION} characters` })),
			reply: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_REPLY, description: `The user's likely answer in their own words, in at most ${MAX_REPLY} characters` })),
			artifact: Type.Optional(Type.String({ minLength: 1, description: "Existing file path or URL holding the evidence" })),
		}),
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			const attention = await handOffAttention(toolCallId, params, ctx.cwd);
			// A continuation turn would clear the handoff, so a handoff ends focus.
			if (state.execution) {
				recoveryPending = false;
				state = setState(pi, ctx, transition(state, { type: "end-focus" }).state);
				ctx.ui.notify(`Focus mode ended: ${params.kind === "ready" ? "completed" : "blocked"}.`, "info");
			}
			if (params.kind === "ready") {
				const restored = restoreReachedDone(state);
				if (restored !== state) state = setState(pi, ctx, restored);
			}
			currentAttention = attention;
			publishContext(attention);
			return {
				content: [{ type: "text", text: `Handoff published (${params.kind}). Give the user a final response now.` }],
				details: attention,
			};
		},
	});

	pi.registerTool({
		name: "set_orchestration",
		label: "Set Orchestration",
		description: "Publish the run goal, current activity and ticket states. The goal carries forward until changed. An empty ticket list clears the run.",
		promptSnippet: "Publish the orchestrated tickets' states on the session card",
		promptGuidelines: [
			"Call set_orchestration only while orchestrating ticket subagents: before planning and after each gate, launch, park, and merge. Send every ticket each time.",
			"At kickoff, include name if needed and set goal to the whole run’s outcome. Update only on scope changes. Use doing only for the parent’s own work, not waiting or worker status.",
			"Set gates to the number of phase gates you accepted for that ticket. A parked ticket's note is its question; it raises a blocked request until the ticket leaves parked.",
			"Set a running ticket's blocker only while something outside the ticket holds it back, and prState once the pull request exists.",
		],
		parameters: Type.Object({
			name: Type.Optional(Type.String({ minLength: 1, description: "Native session name for the whole run" })),
			goal: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: "Outcome of the whole run, retained across updates" })),
			doing: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: "What the orchestrator is doing now" })),
			tickets: Type.Array(Type.Object({
				id: Type.String({ description: "Ticket id like engine-003" }),
				repoRoot: Type.Optional(Type.String({ description: "Absolute checkout containing this ticket's agent-work/features.yaml. Use the integration worktree for tickets added there, even in the same repo. Retained by ticket ID." })),
				fallbackTitle: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_ORCHESTRATION_TITLE, description: "Short title for work without a backlog title" })),
				state: StringEnum(ORCHESTRATION_STATES),
				step: Type.Optional(StringEnum(WORKFLOW_DEFINITION.map((step) => step.id))),
				note: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_ORCHESTRATION_NOTE, description: "Parked question or latest gate result" })),
				commit: Type.Optional(Type.String({ description: "Short commit hash once committed" })),
				gates: Type.Optional(Type.Integer({ minimum: 0, maximum: MAX_ORCHESTRATION_GATES, description: "Phase gates you accepted for this ticket" })),
				blocker: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_ORCHESTRATION_BLOCKER, description: "What holds this running ticket back now, such as a flaky test; omit once it clears" })),
			}), { maxItems: MAX_ORCHESTRATION_TICKETS }),
			pr: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: "Pull request URL or state" })),
			prState: Type.Optional(StringEnum(ORCHESTRATION_PR_STATES, { description: "The pull request's state, once one exists" })),
		}),
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			const run = restoreRun;
			const previous = state.orchestration;
			const before = parkedAttention(previous);
			const validated = setOrchestration(previous, params, toolCallId);
			if (params.name !== undefined && !params.name.trim()) throw new Error("Session name cannot be blank.");
			const initialName = pi.getSessionName();
			// Each ticket line names its title from the backlog the orchestrator plans from.
			const root = effectiveProjectCwd(ctx.cwd);
			const orchestration = validated && { ...validated, tickets: await Promise.all(validated.tickets.map(async (ticket) => {
				const title = (await readTicketContext(ticket.repoRoot ?? root, ticket.id))?.title ?? ticket.fallbackTitle;
				return title ? { ...ticket, title } : ticket;
			})) };
			if (run !== restoreRun || previous !== state.orchestration) throw new Error("Workflow changed while reading the run’s tickets.");
			const kickoff = orchestration && !previous;
			if (kickoff) generation += 1; // Cancel ticket reads started before kickoff.
			const base = kickoff ? orchestratorState(state) : state;
			state = setState(pi, ctx, { ...base, orchestration });
			if (orchestration && params.name && params.name !== initialName && pi.getSessionName() === initialName) pi.setSessionName(params.name);
			// A newer question or handoff keeps priority; the parked request returns once it clears.
			if (!currentAttention || (before && currentAttention.requestId === before.requestId)) {
				currentAttention = parkedAttention(orchestration);
			}
			publishContext(currentAttention);
			const count = orchestration?.tickets.length ?? 0;
			const missing = orchestration?.tickets.filter(ticket => !ticket.title).map(ticket => ticket.id);
			let text = count ? `Orchestration published: ${count} ticket${count === 1 ? "" : "s"}.` : "Orchestration cleared.";
			if (missing?.length) text += ` Missing titles: ${missing.join(", ")}. Set repoRoot to the checkout containing each ticket's backlog, or fallbackTitle for work without a backlog title.`;
			return { content: [{ type: "text", text }], details: { orchestration } };
		},
	});

	pi.registerShortcut(ADVANCE_SHORTCUT, {
		description: "Run the next workflow skill, or dismiss completed Commit, on double press",
		handler: async (ctx) => {
			if (!state.activeStep) {
				ctx.ui.notify("No active workflow step to advance.", "warning");
				lastAdvanceShortcutAt = 0;
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the current turn to finish before advancing workflow.", "warning");
				lastAdvanceShortcutAt = 0;
				return;
			}
			if (ctx.ui.getEditorText().length > 0) {
				ctx.ui.notify("Editor has unsent text. Clear it before advancing workflow.", "warning");
				lastAdvanceShortcutAt = 0;
				return;
			}

			const nextStep = getNextStep(state.activeStep);
			const command = nextStep ? buildSkillCommand(nextStep, state.ticketId) : undefined;
			const now = Date.now();
			if (now - lastAdvanceShortcutAt > ADVANCE_DOUBLE_PRESS_MS) {
				lastAdvanceShortcutAt = now;
				ctx.ui.notify(`Again to ${command ? `run ${command}` : "dismiss workflow indicator"}`, "info");
				return;
			}

			lastAdvanceShortcutAt = 0;
			recoveryPending = false;
			if (!nextStep) {
				state = clearWorkflowRail(pi, ctx);
				ctx.ui.notify("Workflow indicator cleared.", "info");
				return;
			}

			generation += 1;
			state = setState(pi, ctx, startStep(state, nextStep, "shortcut"));
			pi.sendUserMessage(command);
		},
	});

	const processInput = async (text: string, streaming: boolean, ctx: ExtensionContext) => {
		generation += 1;

		const skillName = extractSkill(text);
		if (skillName === FOCUS_SKILL) {
			if (state.execution) {
				ctx.ui.notify("Focus mode is already active.", "warning");
				return { action: "handled" as const };
			}
			const scope = focusScope(state);
			if (!scope) {
				ctx.ui.notify(`Focus mode cannot start during ${state.activeStep}.`, "warning");
				return { action: "handled" as const };
			}
			recoveryPending = false;
			const result = transition(state, {
				type: "activate-focus",
				scope,
				ticketId: state.orchestration ? undefined : extractSkillTicket(text) ?? ticketIdFrom(text),
				runId: newRunId(),
			});
			state = setState(pi, ctx, { ...result.state, source: "input" });
			if (state.ticketId && state.ticketId !== ticketContext?.id) await selectTicket(ctx, state.ticketId);
			else await refreshPlan(ctx);
			ctx.ui.notify("Focus mode enabled.", "info");
			return { action: "continue" as const };
		}

		const stepName = extractStep(text);
		if (stepName) {
			recoveryPending = false;
			const interrupted = state.execution
				? transition(state, { type: "end-focus" })
				: { state, effects: [] as RuntimeEffect[] };
			const selectedTicket = state.orchestration ? undefined : extractSkillTicket(text) ?? state.ticketId;
			state = setState(pi, ctx, startStep(setWorkflowTicketState(interrupted.state, selectedTicket, "input"), stepName, "input"));
			if (selectedTicket && selectedTicket !== ticketContext?.id) await selectTicket(ctx, selectedTicket);
			await refreshPlan(ctx);
			applyEffects(pi, ctx, () => state, interrupted.effects, continuationQueue);
			return { action: "continue" as const };
		}

		if (state.execution) {
			const recovery = recoverFocus(recoveryPending, {
				type: "ordinary-input",
				streaming,
			});
			recoveryPending = recovery.pending;
			const result = transition(state, { type: "ordinary-input" });
			state = setState(pi, ctx, result.state);
			applyEffects(pi, ctx, () => state, result.effects, continuationQueue);
		}
		return { action: "continue" as const };
	};

	pi.on("input", async (event, ctx) => {
		if (event.source === "extension") return { action: "continue" };
		const skillName = extractSkill(event.text);
		if (event.streamingBehavior && skillName !== undefined && (isStepName(skillName) || skillName === FOCUS_SKILL)) {
			if (skillName === FOCUS_SKILL) {
				if (state.execution) {
					ctx.ui.notify("Focus mode is already active.", "warning");
					return { action: "handled" };
				}
				if (!focusScope(state)) {
					ctx.ui.notify(`Focus mode cannot start during ${state.activeStep}.`, "warning");
					return { action: "handled" };
				}
				if (deferredWorkflowInputs.length > 0) {
					ctx.ui.notify("Focus mode cannot be queued after another workflow step.", "warning");
					return { action: "handled" };
				}
			}
			deferredWorkflowInputs.push({ name: skillName, ticketId: extractSkillTicket(event.text), text: event.text });
			return { action: "continue" };
		}
		if (!event.streamingBehavior) deferredWorkflowInputs = [];
		return processInput(event.text, event.streamingBehavior !== undefined, ctx);
	});

	pi.on("message_start", async (event, ctx) => {
		const text = userMessageText(event.message);
		const skill = text ? deliveredSkill(text) : undefined;
		if (!skill) return;
		const index = deferredWorkflowInputs.findIndex((item) => item.name === skill.name && item.ticketId === skill.ticketId);
		if (index < 0) return;
		const [input] = deferredWorkflowInputs.splice(index, 1);
		await processInput(input.text, true, ctx);
	});

	pi.on("agent_settled", async () => {
		deferredWorkflowInputs = [];
	});

	// A bound record is authoritative: a broken one records no commits rather than scanning unbound repositories.
	const workspaceRepoPaths = async (ctx: ExtensionContext): Promise<WorkspaceRepo[]> => {
		if (!state.worktreeRecord) return workspaceRepos(ctx.cwd);
		if (!state.ticketId) return [];
		const binding = await readAuthoritativeBinding(ctx, state.ticketId);
		return binding.snapshot?.repositories?.map((repo) => ({ path: repo.worktreePath, label: basename(repo.worktreePath) })) ?? [];
	};

	pi.on("tool_execution_start", async (event, ctx) => {
		if (event.toolName === "ask_user_question") {
			const attention = questionAttention(event.toolCallId, event.args);
			if (attention) {
				currentAttention = attention;
				publishContext(attention);
			}
			// During a run, the orchestrator's questions must not reopen a finished step.
			if (state.activeStep === "plan-md" && tracksParentStep(state)) {
				const questions = (event.args as { questions?: Array<{ question?: unknown }> } | undefined)?.questions;
				const text = Array.isArray(questions) ? normalizeText(questions[0]?.question, 100) : undefined;
				const requestId = stableRequestId(event.toolCallId);
				const answered = state.stepFacts?.questions?.answered ?? 0;
				const before = state.stepFacts?.questions?.waiting?.before ?? { activity: state.activity, currentStepComplete: state.currentStepComplete };
				const waiting = text && requestId ? { count: questions!.length, text, requestId, before } : undefined;
				// A question during critic review keeps the critic stage; earlier questions publish clarification.
				const critic = WORKFLOW_ACTIVITIES["plan-md"].some((item) => (item.stage === "audit" || item.stage === "revise") && item.id === state.activity?.id);
				const base = critic ? state : setWorkflowActivity(state, "clarifying-requirements");
				state = setState(pi, ctx, { ...base, stepFacts: { ...state.stepFacts, questions: { answered, ...(waiting ? { waiting } : {}) } } });
			}
			return;
		}
		if (event.toolName === "bash" && state.activeStep === "commit" && !state.currentStepComplete) {
			const command = (event.args as { command?: unknown } | undefined)?.command;
			if (typeof command !== "string") return;
			const run = factsRun;
			const closeout = closeoutKinds(command);
			// Recorded before the command runs: Pi awaits start handlers before executing the tool.
			const repos = runsGitCommit(command) ? await baselines(await workspaceRepoPaths(ctx)) : undefined;
			if (run === factsRun && (closeout.length || repos)) pendingCommitCalls.set(event.toolCallId, { run, closeout, ...(repos ? { repos } : {}) });
			return;
		}
		if (event.toolName !== "tmux_subagent") return;
		const args = event.args as { action?: unknown; agent?: unknown } | undefined;
		if (!args || args.action !== undefined || !tracksParentStep(state)) return;
		const activity = state.activeStep === "plan-md" && args.agent === "plan-critic" ? "reviewing-plan"
			: state.activeStep === "review" && args.agent === "code-critic" ? "reviewing-implementation"
			: state.activeStep === "reflect" && args.agent === "docs-critic" ? "reviewing-guidance"
			: undefined;
		if (activity) state = setState(pi, ctx, setWorkflowActivity(state, activity));
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.toolName === "ask_user_question") {
			const requestId = stableRequestId(event.toolCallId);
			if (requestId && currentAttention?.kind === "question" && currentAttention.requestId === requestId) {
				currentAttention = parkedAttention(state.orchestration);
				publishContext(currentAttention);
			}
			// Only the open call of this Plan run counts; a step change already reset the facts.
			const questions = state.stepFacts?.questions;
			if (requestId && questions?.waiting?.requestId === requestId) {
				state = setState(pi, ctx, closePlanQuestion(state, questions.answered + (event.isError ? 0 : questions.waiting.count)));
			}
		}
		const pending = pendingCommitCalls.get(event.toolCallId);
		if (pending) {
			pendingCommitCalls.delete(event.toolCallId);
			// Commits are read from each repo's reflog, so one repo's success counts even when the call failed overall.
			const found = pending.repos ? await newCommits(pending.repos) : [];
			// Merge into the state as it is now: parallel calls and step changes may have landed during the read.
			if (pending.run === factsRun) {
				const commits = mergeCommits(state.stepFacts?.commits ?? [], found);
				const closed = event.isError ? [] : pending.closeout;
				const closeout = closed.length ? { ...state.stepFacts?.closeout, ...Object.fromEntries(closed.map((kind) => [kind, true as const])) } : state.stepFacts?.closeout;
				const stepFacts = { ...state.stepFacts, ...(commits.length ? { commits } : {}), ...(closeout ? { closeout } : {}) };
				if (JSON.stringify(stepFacts) !== JSON.stringify(state.stepFacts ?? {})) state = setState(pi, ctx, { ...state, stepFacts });
			}
		}
		if (state.activeStep && (state.worktreeRecord || ticketContext?.planFile)) await refreshPlan(ctx);
	});

	pi.on("agent_end", async (event, ctx) => {
		const requestGeneration = generation;
		const stopReason = finalAssistantStopReason(event.messages);
		await refreshPlan(ctx);
		if (requestGeneration !== generation) return;
		if (state.execution) {
			const result = transition(state, { type: "agent-end", stopReason });
			if (result.effects.length) {
				state = setState(pi, ctx, result.state);
				applyEffects(pi, ctx, () => state, result.effects, continuationQueue);
			}
		}
	});

	pi.on("before_agent_start", async (event) => {
		// Ordinary attention ends with the turn; a parked ticket's request stays until the ticket leaves parked.
		const parked = parkedAttention(state.orchestration);
		if (currentAttention !== parked && JSON.stringify(currentAttention) !== JSON.stringify(parked)) currentAttention = parked;
		publishContext(currentAttention);
		const left = remaining ? `\n\nLeft to do in this session: ${remaining.map(({ label, detail }) => detail ? `${label} (${detail})` : label).join("; ")}. When one is finished or changes, call set_remaining with every item still left.` : "";
		if (state.execution) {
			const recovery = recoverFocus(recoveryPending, { type: "before-agent-start" });
			recoveryPending = recovery.pending;
			if (recovery.delivery === "before-agent-start") {
				return { message: focusMessage(state, "recovery", false), ...(left ? { systemPrompt: `${event.systemPrompt}${left}` } : {}) };
			}
			return left ? { systemPrompt: `${event.systemPrompt}${left}` } : undefined;
		}

		recoveryPending = false;
		if (state.ticketId) return { systemPrompt: `${event.systemPrompt}\n\nActive workflow ticket: ${state.ticketId}${left}` };
		if (!state.orchestration && !pi.getSessionName() && !process.env.PI_TMUX_SUBAGENTS_JOB_ID) {
			return { systemPrompt: `${event.systemPrompt}\n\nThis session is unnamed. Once the subject is clear, call set_session_name even for a question. For a ticket or orchestration, use its own tool instead.${left}` };
		}
		if (left) return { systemPrompt: `${event.systemPrompt}${left}` };
	});

	pi.on("session_compact", async (event, ctx) => {
		if (state.execution) {
			const recovery = recoverFocus(recoveryPending, {
				type: "session-compact",
				willRetry: event.willRetry,
			});
			recoveryPending = recovery.pending;
			if (recovery.delivery === "steer") emitRecovery(pi, state);
		}
		const result = transition(state, { type: "session-compact", reason: event.reason });
		state = result.state;
		applyWidget(ctx, state);
		applyPlanWidget(ctx, state.plan);
	});

	pi.on("session_info_changed", (_event, ctx) => {
		if (!ticketContext || !ticketName || pi.getSessionName() === ticketName) return;
		pi.setSessionName(ticketName);
		ctx.ui.notify(`Session is linked to ${ticketContext.id} and keeps its ticket title. Run /wf-ticket clear before renaming.`, "warning");
	});

	/**
	 * Puts a branch's own workflow and ticket in place, for a restored session and for a move to another branch.
	 * It publishes once, after the plan file is read, and only what differs from the branch's latest entry.
	 */
	const restoreBranch = async (ctx: ExtensionContext, branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>, restored: { state: WorkflowState; ticketId?: string; normalizeDefinition: boolean; effects: RuntimeEffect[]; moved?: true }) => {
		const { effects, moved } = restored;
		state = setState(pi, ctx, restored.state.orchestration ? orchestratorState(restored.state) : restored.state, false);
		const run = ++restoreRun;
		const restoredTicketId = state.ticketId;
		const leaf = branch.at(-1);
		// A clear, a ticket switch, a move off this branch or the session's end during the read owns the workflow now.
		const abandoned = () => run !== restoreRun || state.ticketId !== restoredTicketId
			|| (leaf !== undefined && !ctx.sessionManager.getBranch().includes(leaf));
		currentAttention ??= parkedAttention(state.orchestration);
		const ticketId = state.orchestration ? undefined : state.ticketId ?? restored.ticketId;
		if (ticketId) {
			const readGeneration = generation + 1;
			await selectTicket(ctx, ticketId, moved ? "never" : "title", currentAttention, false);
			// Other input may have canceled that read; a canceled read is not a missing plan. refreshPlan cancels nothing newer.
			if (readGeneration !== generation && restoredTicketId) while (!abandoned() && !(await refreshPlan(ctx, false)));
		} else if (moved || state.orchestration || currentAttention) publishContext(currentAttention);
		if (abandoned()) return;
		// A Focus run started during the read is not the one the boundary stopped.
		if (!state.execution) applyEffects(pi, ctx, () => state, effects, continuationQueue);
		// Hub reads the latest entry: a stopped Focus, an old definition, a stale lens or question must not stay on the card.
		// It is read after the plan, since another path may have published meanwhile.
		const latestEntry = findLatestEntry(ctx.sessionManager.getBranch());
		const published = withWorkflowDefinition(state);
		// Only an active workflow is rewritten for an old step definition.
		const compared = latestEntry && (restored.normalizeDefinition ? latestEntry : { ...latestEntry, steps: published.steps });
		if (compared && canonicalEntry(published) !== canonicalEntry(compared)) publishWorkflow(state);
	};

	// Like request-backed question attention, an open question cannot survive the process boundary or a move.
	const closeStaleQuestion = (latest: RestoredState): RestoredState => latest.state.stepFacts?.questions?.waiting === undefined
		? latest : { ...latest, state: closePlanQuestion(latest.state, latest.state.stepFacts.questions.answered) };

	pi.on("session_start", async (event, ctx) => {
		const compactForkStartup = (rawForkCompactAttempt === "1" || forkCompactAttempt !== undefined) && !forkCompactHandled;
		if (compactForkStartup) forkCompactHandled = true;
		if (rawForkCompactAttempt !== undefined) delete process.env[FORK_COMPACT_ENV];
		generation += 1;
		recoveryPending = false;
		deferredWorkflowInputs = [];
		pendingCommitCalls.clear();
		factsRun += 1;
		const branch = ctx.sessionManager.getBranch();
		const startsEmpty = compactForkStartup || event.reason === "new" || event.reason === "fork";
		const branchContext = findLatestContext(branch);
		const restoredContext = startsEmpty ? undefined : branchContext;
		worktreeLifecycle = compactForkStartup || event.reason === "fork" ? branchContext?.worktree : restoredContext?.worktree;
		const latest: RestoredState = event.reason === "new" ? { state: {} } : findLatestState(branch);
		sessionGoal = restoredContext?.ticket ? undefined : restoredContext?.progress;
		// `pi --fork` starts as an ordinary startup over copied entries, older than the new file: that work stays with the original.
		const inherited = restoredContext?.remaining && restoredContext.updatedAt < Date.parse(ctx.sessionManager.getHeader?.()?.timestamp ?? "");
		remaining = inherited ? undefined : restoredContext?.remaining;
		lastPublishedContext = branchContext ? JSON.stringify({ ...branchContext, updatedAt: 0 }) : "";
		const restoredRequestQuestion = restoredContext?.attention?.kind === "question" && restoredContext.attention.requestId !== undefined;
		currentAttention = restoredRequestQuestion ? undefined : restoredContext?.attention;
		if (inherited || restoredRequestQuestion && !latest.state.orchestration) {
			ticketContext = restoredContext?.ticket;
			publishContext(currentAttention);
		}
		const restored = closeStaleQuestion(latest);
		const boundaryReason = compactForkStartup ? "fork" : event.reason;
		const result = transition(restored.state, { type: "session-boundary", reason: boundaryReason });
		const normalizeDefinition = shouldNormalizeWorkflowDefinition(
			{ ...restored.state, steps: restored.steps },
			boundaryReason,
		);
		if (compactForkStartup || event.reason === "fork") {
			clearTaskState(ctx, "full", restored.state);
			applyEffects(pi, ctx, () => state, result.effects, continuationQueue);
			if (compactForkStartup && forkCompactAttempt) {
				pi.appendEntry(RESET_ENTRY_TYPE, { version: 1, id: forkCompactAttempt, status: "ready" });
			}
			return;
		}
		if (startsEmpty) {
			ticketContext = undefined;
			ticketName = undefined;
			state = result.state;
			applyWidget(ctx, state);
			applyPlanWidget(ctx, state.plan);
			return;
		}
		await restoreBranch(ctx, branch, { state: result.state, ticketId: restoredContext?.ticket?.id, normalizeDefinition, effects: result.effects });
	});

	// Pi waits for this before the next turn, so the turn starts with the branch's own step and ticket.
	pi.on("session_tree", async (_event, ctx) => {
		const branch = ctx.sessionManager.getBranch();
		const context = findLatestContext(branch);
		const latest = closeStaleQuestion(findLatestState(branch));
		generation += 1;
		factsRun += 1;
		pendingCommitCalls.clear();
		recoveryPending = false;
		deferredWorkflowInputs = [];
		lastAdvanceShortcutAt = 0;
		ticketContext = context?.ticket;
		ticketName = undefined;
		sessionGoal = context?.ticket ? undefined : context?.progress;
		// Its request belonged to a turn the reader has moved on from; a parked ticket's comes back with its run.
		currentAttention = undefined;
		// The worktree is not part of the conversation: its revisions only go up, so Hub takes this as the newer fact.
		if (context?.worktree) worktreeLifecycle = projectWorktreeSnapshot(context.worktree, worktreeLifecycle);
		else if (worktreeLifecycle && !worktreeLifecycle.cleared) worktreeLifecycle = clearedWorktreeSnapshot(worktreeLifecycle);
		lastPublishedContext = JSON.stringify({ ...(context ?? contextSnapshot()), updatedAt: 0 });
		// A Focus run ends silently: the move, not Pi, left it.
		const { state: moved } = transition(latest.state, { type: "session-boundary", reason: "resume" });
		await restoreBranch(ctx, branch, {
			state: moved, ticketId: context?.ticket?.id, effects: [], moved: true,
			normalizeDefinition: shouldNormalizeWorkflowDefinition({ ...latest.state, steps: latest.steps }, "resume"),
		});
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		generation += 1;
		restoreRun += 1;
		recoveryPending = false;
		deferredWorkflowInputs = [];
		if (ctx.hasUI) ctx.ui.setWidget(ENTRY_TYPE, undefined);
		syncFocusPulse(false);
		activeTui = undefined;
		unsubscribeForkReset();
		if (capabilities[RESET_CAPABILITY] === capability) delete capabilities[RESET_CAPABILITY];
	});
}
