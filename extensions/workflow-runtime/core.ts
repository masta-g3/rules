export type WorkflowStepDefinition = {
	id: string;
	short: string;
	label?: string;
};

import { isProjectCwd, MAX_ATTENTION, normalizeText, stableRequestId } from "./session-context.ts";

export type WorkflowModeDisplay = {
	id: string;
	short: string;
	label?: string;
	detail?: string;
};

export const FOCUS_MODE_DISPLAY = {
	id: "focus",
	short: "FOC",
	label: "Focus",
} as const satisfies WorkflowModeDisplay;

export const WORKFLOW_DEFINITION = [
	{ id: "plan-md", short: "PL", label: "Plan" },
	{ id: "execute", short: "EX", label: "Execute" },
	{ id: "review", short: "RV", label: "Review" },
	{ id: "reflect", short: "RF", label: "Reflect" },
	{ id: "commit", short: "CM", label: "Commit" },
] as const satisfies readonly WorkflowStepDefinition[];

export type StepName = (typeof WORKFLOW_DEFINITION)[number]["id"];
export type WorkflowSource = "input" | "command" | "shortcut" | "tool";
export type SessionBoundaryReason = "startup" | "reload" | "new" | "resume" | "fork";
export type AgentStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type FocusScope = "execute" | "standalone";

export type FocusExecution = {
	mode: "focus";
	scope: FocusScope;
	runId: string;
	turnsCompleted: number;
};

export type WorkflowActivityDisplay = { id: string; label: string; pass?: number };
export type WorkflowPlanDisplay = {
	phase?: { index: number; count: number; title: string };
	tasks: { completed: number; total: number };
	phases?: Array<{ completed: number; total: number; title?: string }>;
	nextStep?: string;
	current?: { tasks: Array<{ done: boolean; text: string }>; before: number; after: number; completed: number };
	written?: true;
	criteria?: { checked: number; total: number; items: Array<{ done: boolean; text: string }>; before: number; after: number };
};

export type WorkflowCommitFact = { repo: string; hash: string; subject: string };
export type WorkflowStepFacts = {
	questions?: { answered: number; waiting?: { count: number; text: string; requestId: string; before?: Pick<WorkflowState, "activity" | "currentStepComplete"> } };
	commits?: WorkflowCommitFact[];
	closeout?: { archived?: true; ticketDone?: true };
	pushed?: true;
};

// Agent-reported Review findings and Reflect candidates, kept for the current step run.
export const STEP_ITEM_STATES = ["open", "active", "done", "deferred", "attention"] as const;
export type WorkflowStepItem = { text: string; state: (typeof STEP_ITEM_STATES)[number] };
export const MAX_STEP_ITEMS = 12;
export const MAX_STEP_ITEM_TEXT = 120;
const ITEM_STEPS = ["review", "reflect"] as const;

export const WORKFLOW_ACTIVITIES = {
	"plan-md": [
		{ id: "inspecting-code", label: "Inspecting code", stage: "inspect" },
		{ id: "clarifying-requirements", label: "Clarifying scope", stage: "scope" },
		{ id: "writing-plan", label: "Writing plan", stage: "draft" },
		{ id: "reviewing-plan", label: "Reviewing plan", stage: "audit", review: true },
		{ id: "updating-plan", label: "Updating plan", stage: "revise" },
		{ id: "plan-ready", label: "Plan ready", stage: "confirm", gate: true, terminal: true },
	],
	execute: [],
	review: [
		{ id: "reviewing-implementation", label: "Reviewing changes", stage: "audit", review: true },
		{ id: "fixing-review-findings", label: "Fixing findings", stage: "fix" },
		{ id: "checking-acceptance", label: "Checking acceptance", stage: "accept", gate: true },
		{ id: "review-complete", label: "Review complete", terminal: true },
	],
	reflect: [
		{ id: "reviewing-guidance", label: "Reviewing guidance", stage: "audit", review: true },
		{ id: "updating-guidance", label: "Updating guidance", stage: "update" },
		{ id: "reflection-complete", label: "Reflection complete", terminal: true },
	],
	commit: [
		{ id: "archiving-plan", label: "Archiving plan", stage: "archive" },
		{ id: "committing-changes", label: "Committing changes", stage: "record" },
		{ id: "pushing-changes", label: "Pushing changes", stage: "push" },
	],
} as const;

// A terminal activity without a stage of its own completes every stage of its step.
type ActivityDefinition = { id: string; label: string; stage?: string; gate?: boolean; review?: boolean; terminal?: boolean };

const activitiesOf = (step: StepName) => WORKFLOW_ACTIVITIES[step] as readonly ActivityDefinition[];

export type LensState = "done" | "active" | "pending" | "attention" | "skipped";
export type LensCount = { completed: number; total: number };
// A node of the active step: `progress` is its own count, and a gate is a check that ends the step.
export type LensStage = { label: string; state: "done" | "active" | "pending"; progress?: LensCount; gate?: true };
export type WorkflowLens = {
	doing?: string;
	stages?: LensStage[];
	progress?: { completed: number; total: number; unit?: string };
	pass?: number;
	summary?: string;
	list?: { label: string; head?: string; items: Array<{ state: LensState; text: string }>; before: number; after: number; progress?: LensCount };
	// An orchestrator's tickets as stepper nodes, with the pull request as the gate.
	run?: { label: string; nodes: LensRunNode[]; tickets?: LensRunTicket[]; pr?: { label: string; state?: (typeof ORCHESTRATION_PR_STATES)[number] } };
};
// One ticket of a run in call order, so Hub can show time in step, blockers and its table.
export type LensRunTicket = { id: string; title?: string; state: OrchestrationTicket["state"]; step?: string; since: number; blocker?: string; commit?: string };
export type LensRunNode = { label: string; state: "done" | "active" | "pending" | "attention"; gate?: true };

// The orchestrator's run as it last published it with set_orchestration; each call replaces it.
export const ORCHESTRATION_STATES = ["queued", "running", "gated", "parked", "committed"] as const;
export const MAX_ORCHESTRATION_TICKETS = 24;
export const MAX_ORCHESTRATION_NOTE = 80;
export const MAX_ORCHESTRATION_TITLE = 80;
export const MAX_ORCHESTRATION_GATES = 99;
export const MAX_ORCHESTRATION_BLOCKER = 60;
export const ORCHESTRATION_PR_STATES = ["open", "checks-failed", "merged"] as const;
const MAX_ORCHESTRATION_TEXT = 120;
const MAX_ORCHESTRATION_ID = 80;
export type OrchestrationTicket = {
	id: string;
	repoRoot?: string;
	fallbackTitle?: string;
	// Resolved afresh on each publication, independently of the fallback.
	title?: string;
	state: (typeof ORCHESTRATION_STATES)[number];
	step?: StepName;
	note?: string;
	commit?: string;
	gates?: number;
	// What holds a running ticket back, such as a flaky test; only while it holds.
	blocker?: string;
	// When the ticket entered its current state and step; the extension stamps it, never the orchestrator.
	since: number;
	// Stable for one parked episode, so a dismissed request cannot hide a later park.
	requestId?: string;
};
export type WorkflowOrchestration = { goal?: string; doing?: string; tickets: OrchestrationTicket[]; pr?: string; prState?: (typeof ORCHESTRATION_PR_STATES)[number] };

const LENS_ITEMS = 12;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const boundedText = (value: string, max = 120) => [...value].slice(0, max).join("");
type LensList = NonNullable<WorkflowLens["list"]>;
type LensItem = LensList["items"][number];

function planList(state: WorkflowState): LensList | undefined {
	const plan = state.plan;
	const questions = state.stepFacts?.questions;
	const items: LensItem[] = [];
	if (plan?.written) items.push({ state: "done", text: "plan written" });
	if (questions?.answered) items.push({ state: "done", text: `${questions.answered} answered` });
	if (questions?.waiting) items.push({ state: "attention", text: boundedText(`${questions.waiting.count} waiting: ${questions.waiting.text}`) });
	if (!items.length) return undefined;
	const head = plan
		? [plan.phase ? plural(plan.phase.count, "phase") : "", plural(plan.tasks.total, "task"), plan.criteria ? `${plan.criteria.total} ${plan.criteria.total === 1 ? "criterion" : "criteria"}` : ""].filter(Boolean).join(" · ")
		: [questions?.answered ? `${questions.answered} answered` : "", questions?.waiting ? `${questions.waiting.count} waiting` : ""].filter(Boolean).join(" · ");
	return { label: "DRAFT", ...(head ? { head } : {}), items, before: 0, after: 0 };
}

const ITEM_LENS_STATE: Record<WorkflowStepItem["state"], LensState> = { open: "pending", active: "active", done: "done", deferred: "skipped", attention: "attention" };
// The head names only what the meter cannot show: items the agent set aside or needs the user for.
const ITEM_HEADS: Record<(typeof ITEM_STEPS)[number], { label: string; buckets: Array<[string, WorkflowStepItem["state"]]> }> = {
	review: { label: "FOUND", buckets: [["needs you", "attention"], ["deferred", "deferred"]] },
	reflect: { label: "CANDS", buckets: [["needs you", "attention"], ["no action", "deferred"]] },
};

// Settled items are fixed or applied, or set aside.
const settledCount = (items: readonly WorkflowStepItem[]): LensCount => ({ completed: items.filter((item) => item.state === "done" || item.state === "deferred").length, total: items.length });

function itemList(state: WorkflowState, step: (typeof ITEM_STEPS)[number]): LensList | undefined {
	const items = state.stepItems;
	if (!items?.length) return undefined;
	const { label, buckets } = ITEM_HEADS[step];
	const head = buckets
		.map(([noun, itemState]) => [items.filter((item) => item.state === itemState).length, noun] as const)
		.filter(([count]) => count)
		.map(([count, noun]) => `${count} ${noun}`)
		.join(" · ");
	return { label, ...(head ? { head } : {}), items: items.map((item) => ({ state: ITEM_LENS_STATE[item.state], text: item.text })), before: 0, after: 0, progress: settledCount(items) };
}

const isItemStep = (step: StepName | undefined): step is (typeof ITEM_STEPS)[number] => (ITEM_STEPS as readonly string[]).includes(step ?? "");

function commitList(state: WorkflowState): LensList | undefined {
	const facts = state.stepFacts;
	const commits = facts?.commits ?? [];
	const items: LensItem[] = [
		...(facts?.closeout?.archived ? [{ state: "done" as const, text: "Plan archived" }] : []),
		...(facts?.closeout?.ticketDone ? [{ state: "done" as const, text: state.ticketId ? `Ticket ${state.ticketId} done` : "Ticket done" }] : []),
		...commits.map((commit) => ({ state: "done" as const, text: boundedText(`${commit.repo} ${commit.hash} ${commit.subject}`) })),
		...(facts?.pushed ? [{ state: state.currentStepComplete ? "done" as const : "active" as const, text: "push" }] : []),
	];
	if (!items.length) return undefined;
	// Keep the latest closeout items; earlier ones are counted.
	const shown = items.slice(-LENS_ITEMS);
	return { label: "CLOSE", ...(commits.length ? { head: plural(commits.length, "commit") } : {}), items: shown, before: items.length - shown.length, after: 0 };
}

const stageState = (index: number, active: number): LensStage["state"] => index < active ? "done" : index === active ? "active" : "pending";

const STAGE_LABEL = 24;
// Hub accepts 32 stages; the gate takes one.
const MAX_PHASE_STAGES = 31;
type PlanCriteria = NonNullable<WorkflowPlanDisplay["criteria"]>;
const criteriaCount = (criteria: PlanCriteria): LensCount => ({ completed: criteria.checked, total: criteria.total });

function taskItems(tasks: ReadonlyArray<{ done: boolean; text: string }>): LensItem[] {
	const open = tasks.findIndex((task) => !task.done);
	return tasks.map((task, index) => ({ state: task.done ? "done" as const : index === open ? "active" as const : "pending" as const, text: task.text }));
}

function acceptList(criteria: PlanCriteria): LensList {
	return { label: "ACCEPT", items: taskItems(criteria.items), before: criteria.before, after: criteria.after, progress: criteriaCount(criteria) };
}

// Execute ends at its last task; Review owns the acceptance check, so each gate shows once.
function executeLens(state: WorkflowState): WorkflowLens {
	const plan = state.plan;
	const tasksDone = !!plan && plan.tasks.completed === plan.tasks.total;
	const phases = plan?.phases?.length && plan.phases.length <= MAX_PHASE_STAGES ? plan.phases : undefined;
	const stages: LensStage[] = phases
		? phases.map((phase, index) => ({
			label: boundedText(phase.title ?? `phase ${index + 1}`, STAGE_LABEL),
			state: phase.completed === phase.total ? "done" as const : index + 1 === plan!.phase?.index ? "active" as const : "pending" as const,
			progress: { completed: phase.completed, total: phase.total },
		}))
		: plan?.tasks.total ? [{ label: "tasks", state: tasksDone ? "done" as const : "active" as const, progress: plan.tasks }] : [];
	const window = plan?.current;
	const list: LensList | undefined = window?.tasks.length
		? { label: "TASKS", items: taskItems(window.tasks), before: window.before, after: window.after, progress: { completed: window.completed, total: window.before + window.tasks.length + window.after } }
		: undefined;
	const doing = plan?.tasks.total && tasksDone ? "Implementation complete" : plan?.nextStep ?? "Implementing";
	return {
		doing,
		...(stages.length ? { stages } : {}),
		...(plan?.tasks.total ? { progress: { ...plan.tasks, unit: "tasks" } } : {}),
		...(list ? { list } : {}),
	};
}

function activityLens(state: WorkflowState, step: StepName): WorkflowLens | undefined {
	if (!state.activity) return undefined;
	const definitions = activitiesOf(step);
	const current = definitions.find((item) => item.id === state.activity!.id)?.stage;
	const criteria = state.plan?.criteria;
	const accepting = current === "accept" && !!criteria;
	const gates = new Set(definitions.filter((item) => item.gate).map((item) => item.stage));
	// Push is a Commit stage only once the run reaches it, and Review checks acceptance only for a plan with criteria.
	const labels = [...new Set(definitions.flatMap((item) => item.stage ?? []))]
		.filter((stage) => (stage !== "push" || state.stepFacts?.pushed) && (stage !== "accept" || criteria));
	// An acceptance check without criteria (the plan was unlinked) holds at the step's last stage.
	const active = state.currentStepComplete ? labels.length : !current ? -1 : labels.includes(current) ? labels.indexOf(current) : labels.length - 1;
	const items = isItemStep(step) && state.stepItems?.length ? state.stepItems : undefined;
	// The agent's items settle in the step's second stage: Review's fix, Reflect's update.
	const stageProgress = (label: string, index: number) => label === "accept" && criteria ? criteriaCount(criteria) : items && index === 1 ? settledCount(items) : undefined;
	const stepList = step === "plan-md" ? planList(state) : step === "commit" ? commitList(state) : isItemStep(step) ? itemList(state, step) : undefined;
	// Review shows the criteria while it checks them, and afterwards when it found nothing.
	const list = criteria && step === "review" && (accepting || (state.currentStepComplete && !stepList)) ? acceptList(criteria) : stepList;
	const pass = Math.max(0, ...definitions.filter((item) => item.review).map((item) => state.activityPasses?.[item.id] ?? 0));
	// A completed step publishes no DOING, so the card shows the agent's own DONE note above the final list.
	const activeItem = list?.items.find((item) => item.state === "active");
	return {
		// An activity whose stage is not shown (an acceptance check without criteria) names nothing to do.
		...(state.currentStepComplete ? {} : activeItem ? { doing: activeItem.text } : !current || labels.includes(current) ? { doing: state.activity.label } : {}),
		...(labels.length ? { stages: labels.map((label, index) => {
			const progress = stageProgress(label, index);
			return { label, state: stageState(index, active), ...(progress ? { progress } : {}), ...(gates.has(label) ? { gate: true as const } : {}) };
		}) } : {}),
		...(pass > 1 ? { pass } : {}),
		...(list ? { list } : {}),
	};
}

const TICKET_ID = /^[a-z][a-z0-9-]*-\d{3}$/i;
const SHORT_HASH = /^[0-9a-f]{7,12}$/i;

export function boundedField(value: unknown, max: number, name: string): string | undefined {
	if (value === undefined) return undefined;
	const text = normalizeText(value, max + 1);
	if (!text || [...text].length > max) throw new Error(`${name} must be 1–${max} characters.`);
	return text;
}

/** Validates one set_orchestration call; an empty ticket list clears the snapshot. */
export function setOrchestration(
	previous: WorkflowOrchestration | undefined,
	input: { goal?: unknown; doing?: unknown; tickets: readonly Record<string, unknown>[]; pr?: unknown; prState?: unknown },
	requestSeed: string,
	now = Date.now(),
): WorkflowOrchestration | undefined {
	if (!Array.isArray(input.tickets)) throw new Error("tickets must be a list.");
	if (input.tickets.length > MAX_ORCHESTRATION_TICKETS) throw new Error(`At most ${MAX_ORCHESTRATION_TICKETS} tickets are accepted; got ${input.tickets.length}.`);
	if (!input.tickets.length) return undefined;
	const ids = new Set<string>();
	const tickets = input.tickets.map((raw, index): OrchestrationTicket => {
		const where = `Ticket ${index + 1}`;
		if (typeof raw.id !== "string" || !TICKET_ID.test(raw.id.trim()) || raw.id.trim().length > MAX_ORCHESTRATION_ID) throw new Error(`${where} needs an id like engine-003, at most ${MAX_ORCHESTRATION_ID} characters.`);
		const id = raw.id.trim().toLowerCase();
		if (ids.has(id)) throw new Error(`${where} repeats ${id}.`);
		ids.add(id);
		if (!(ORCHESTRATION_STATES as readonly unknown[]).includes(raw.state)) throw new Error(`${where} state must be one of ${ORCHESTRATION_STATES.join(", ")}.`);
		const state = raw.state as OrchestrationTicket["state"];
		if (raw.step !== undefined && !WORKFLOW_DEFINITION.some((step) => step.id === raw.step)) throw new Error(`${where} step must be a workflow step id.`);
		const given = boundedField(raw.note, MAX_ORCHESTRATION_NOTE, `${where} note`);
		const blocker = boundedField(raw.blocker, MAX_ORCHESTRATION_BLOCKER, `${where} blocker`);
		if (raw.commit !== undefined && (typeof raw.commit !== "string" || !SHORT_HASH.test(raw.commit))) throw new Error(`${where} commit must be a short hash.`);
		if (raw.gates !== undefined && (!Number.isInteger(raw.gates) || (raw.gates as number) < 0 || (raw.gates as number) > MAX_ORCHESTRATION_GATES)) throw new Error(`${where} gates must be a whole number from 0 to ${MAX_ORCHESTRATION_GATES}.`);
		const before = previous?.tickets.find((ticket) => ticket.id === id);
		const repoRoot = raw.repoRoot === undefined ? before?.repoRoot : raw.repoRoot;
		if (repoRoot !== undefined && !isProjectCwd(repoRoot)) throw new Error(`${where} repoRoot must be an absolute repository path.`);
		const fallbackTitle = boundedField(raw.fallbackTitle, MAX_ORCHESTRATION_TITLE, `${where} fallbackTitle`)
			?? (repoRoot === before?.repoRoot ? before?.fallbackTitle : undefined);
		const stillParked = state === "parked" && before?.state === "parked";
		const requestId = state !== "parked" ? undefined : stillParked && before.requestId ? before.requestId : stableRequestId(`${requestSeed}:${id}`);
		// A parked episode keeps its question until the ticket leaves parked, even when a later call omits it.
		const note = given ?? (stillParked ? before.note : undefined);
		// A ticket keeps its time while its state and step hold, so Hub can show how long it has waited.
		const since = before && before.state === state && before.step === raw.step && Number.isFinite(before.since) ? before.since : now;
		return {
			id,
			state,
			...(repoRoot ? { repoRoot } : {}),
			...(fallbackTitle ? { fallbackTitle } : {}),
			...(raw.step !== undefined ? { step: raw.step as StepName } : {}),
			...(note ? { note } : {}),
			...(raw.commit !== undefined ? { commit: (raw.commit as string).toLowerCase() } : {}),
			...(raw.gates !== undefined ? { gates: raw.gates as number } : {}),
			...(blocker ? { blocker } : {}),
			since,
			...(requestId ? { requestId } : {}),
		};
	});
	const goal = boundedField(input.goal, MAX_ORCHESTRATION_TEXT, "goal") ?? previous?.goal;
	const doing = boundedField(input.doing, MAX_ORCHESTRATION_TEXT, "doing");
	const pr = boundedField(input.pr, MAX_ORCHESTRATION_TEXT, "pr");
	if (input.prState !== undefined && !(ORCHESTRATION_PR_STATES as readonly unknown[]).includes(input.prState)) throw new Error(`prState must be one of ${ORCHESTRATION_PR_STATES.join(", ")}.`);
	if (input.prState !== undefined && !pr) throw new Error("prState needs a pr.");
	const prState = input.prState as WorkflowOrchestration["prState"];
	return { ...(goal ? { goal } : {}), ...(doing ? { doing } : {}), tickets, ...(pr ? { pr } : {}), ...(prState ? { prState } : {}) };
}

/** The first parked ticket with a note, as the orchestrator's blocked request. */
export function parkedAttention(orchestration: WorkflowOrchestration | undefined): { requestId: string; kind: "blocked"; text: string } | undefined {
	const parked = orchestration?.tickets.filter((ticket) => ticket.state === "parked" && ticket.note && ticket.requestId) ?? [];
	const first = parked[0];
	if (!first) return undefined;
	const more = parked.length > 1 ? ` (+${parked.length - 1} more)` : "";
	// Long ids and notes are cut so the request stays within the context's attention bound.
	const text = normalizeText(`${first.id} parked · ${first.note}`, MAX_ATTENTION - [...more].length)!.trimEnd();
	return { requestId: first.requestId!, kind: "blocked", text: `${text}${more}` };
}

const ORCHESTRATION_ITEM: Record<OrchestrationTicket["state"], LensRunNode["state"]> = { committed: "done", running: "active", gated: "active", parked: "attention", queued: "pending" };
const stepShort = (step: StepName | undefined) => WORKFLOW_DEFINITION.find((item) => item.id === step)?.short;

function ticketItem(ticket: OrchestrationTicket): LensItem {
	const short = stepShort(ticket.step);
	const status = (ticket.state === "running" || ticket.state === "gated") && short ? short : ticket.state;
	const tail = [status, ticket.commit].filter(Boolean).join("  ");
	// Hub folds repeated spaces, so a dot keeps the title apart from the step or state after it.
	return { state: ORCHESTRATION_ITEM[ticket.state], text: boundedText(ticket.title ? `${ticket.id}  ${ticket.title} · ${tail}` : `${ticket.id}  ${tail}`) };
}

const GITHUB_PULL = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)\S*/g;
const RUN_ID = 21;
const RUN_ID_TAIL = 20;

// Shared-prefix ids read as their number; ids whose short forms collide read as their position in the call.
function runNodes(orchestration: WorkflowOrchestration): LensRunNode[] {
	const tickets = orchestration.tickets;
	const prefix = (id: string) => id.slice(0, id.lastIndexOf("-"));
	const shared = tickets.every((ticket) => prefix(ticket.id) === prefix(tickets[0]!.id));
	const shorts = tickets.map((ticket) => shared ? ticket.id.slice(ticket.id.lastIndexOf("-") + 1)
		: ticket.id.length <= RUN_ID ? ticket.id : `…${ticket.id.slice(-RUN_ID_TAIL)}`);
	const nodes = tickets.map((ticket, index): LensRunNode => {
		const short = shorts.filter((value) => value === shorts[index]).length > 1 ? `#${index + 1}` : shorts[index]!;
		const step = (ticket.state === "running" || ticket.state === "gated") ? stepShort(ticket.step) : undefined;
		return { label: step ? `${short} ${step}` : short, state: ORCHESTRATION_ITEM[ticket.state] };
	});
	if (!orchestration.pr) return nodes;
	const number = [...orchestration.pr.matchAll(GITHUB_PULL)][0]?.[1];
	const committed = tickets.every((ticket) => ticket.state === "committed");
	// Hub drops the whole run for a node label over its limit, so an overlong number reads as a plain PR.
	const label = number && `PR #${number}`.length <= STAGE_LABEL ? `PR #${number}` : "PR";
	return [...nodes, { label, state: committed ? "active" : "pending", gate: true }];
}

function prLabel(pr: string): string {
	const number = [...pr.matchAll(GITHUB_PULL)][0]?.[1];
	return number && `#${number}`.length <= STAGE_LABEL ? `#${number}` : boundedText(pr.replace(GITHUB_PULL, "#$1")).slice(0, 24);
}

function runTickets(orchestration: WorkflowOrchestration): LensRunTicket[] {
	return orchestration.tickets.map((ticket) => ({
		id: ticket.id,
		...(ticket.title ? { title: ticket.title } : {}),
		state: ticket.state,
		...(stepShort(ticket.step) ? { step: stepShort(ticket.step) } : {}),
		since: ticket.since,
		...(ticket.blocker ? { blocker: ticket.blocker } : {}),
		...(ticket.commit ? { commit: ticket.commit } : {}),
	}));
}

// A GitHub pull URL reads as its number; the repository already shows on the card.
const listHead = (pr: string | undefined) => pr ? { head: boundedText(`PR ${pr.replace(GITHUB_PULL, "#$1")}`) } : {};

function epicLens(orchestration: WorkflowOrchestration): WorkflowLens {
	const tickets = orchestration.tickets;
	const count = (state: OrchestrationTicket["state"]) => tickets.filter((ticket) => ticket.state === state).length;
	// A ticket waiting at a gate is still running for the epic's counts.
	const counts = { running: count("running") + count("gated"), parked: count("parked"), queued: count("queued") };
	const summary = Object.entries(counts).filter(([, value]) => value).map(([state, value]) => `${value} ${state}`).join(" · ");
	// Open tickets fill the window first, then upcoming ones, then the latest commits; the list keeps call order.
	const rank = (ticket: OrchestrationTicket) => ticket.state === "queued" ? 1 : ticket.state === "committed" ? 2 : 0;
	const order = tickets.map((ticket, index) => ({ ticket, index })).sort((a, b) => rank(a.ticket) - rank(b.ticket) || (rank(a.ticket) === 2 ? b.index - a.index : a.index - b.index));
	const shown = new Set(order.slice(0, LENS_ITEMS).map((item) => item.index));
	const hidden = tickets.filter((_ticket, index) => !shown.has(index));
	const before = hidden.filter((ticket) => ticket.state === "committed").length;
	return {
		...(orchestration.doing ? { doing: orchestration.doing } : {}),
		progress: { completed: count("committed"), total: tickets.length, unit: "committed" },
		...(summary ? { summary } : {}),
		list: {
			label: "TIX",
			...listHead(orchestration.pr),
			items: tickets.filter((_ticket, index) => shown.has(index)).map(ticketItem),
			before,
			after: hidden.length - before,
		},
		run: {
			label: "RUN",
			nodes: runNodes(orchestration),
			tickets: runTickets(orchestration),
			...(orchestration.pr ? { pr: { label: prLabel(orchestration.pr), ...(orchestration.prState ? { state: orchestration.prState } : {}) } } : {}),
		},
	};
}

function ticketLens(orchestration: WorkflowOrchestration, ticket: OrchestrationTicket): WorkflowLens {
	const active = ticket.state === "committed" ? WORKFLOW_DEFINITION.length : WORKFLOW_DEFINITION.findIndex((step) => step.id === ticket.step);
	const summary = [
		ticket.gates !== undefined ? `${plural(ticket.gates, "gate")} ✓` : "",
		ticket.state === "parked" ? "parked" : "",
	].filter(Boolean).join(" · ");
	return {
		...(orchestration.doing ? { doing: orchestration.doing } : {}),
		stages: WORKFLOW_DEFINITION.map((step, index) => ({ label: step.short, state: active < 0 ? "pending" as const : stageState(index, active) })),
		...(summary ? { summary } : {}),
		list: { label: "TIX", ...listHead(orchestration.pr), items: [ticketItem(ticket)], before: 0, after: 0 },
	};
}

/** A declared run always owns the card. While the parent's own plan-md is unfinished, a run without `doing` reads Planning. */
export function orchestrationLens(state: WorkflowState): WorkflowLens | undefined {
	if (!state.orchestration) return undefined;
	const orchestration = tracksParentStep(state) && !state.orchestration.doing ? { ...state.orchestration, doing: "Planning" } : state.orchestration;
	return orchestration.tickets.length === 1 ? ticketLens(orchestration, orchestration.tickets[0]!) : epicLens(orchestration);
}

/** Whether the parent's questions and critic launches still move its own step: during a run, only an unfinished plan-md. */
export function tracksParentStep(state: WorkflowState): boolean {
	return !state.orchestration || (state.activeStep === "plan-md" && !state.currentStepComplete);
}

export function workflowLens(state: WorkflowState): WorkflowLens | undefined {
	if (!state.activeStep) return undefined;
	// A completed Commit keeps its closeout, a completed Review or Reflect its item list, and a completed Review its checked gate.
	const keepsFinal = state.activeStep === "commit" || (isItemStep(state.activeStep) && state.stepItems?.length) || (state.activeStep === "review" && state.plan?.criteria);
	if (state.currentStepComplete && !keepsFinal) return undefined;
	if (state.activeStep === "execute") return executeLens(state);
	return activityLens(state, state.activeStep);
}

export type WorkflowState = {
	activeStep?: StepName;
	ticketId?: string;
	worktreeRecord?: string;
	execution?: FocusExecution;
	activity?: WorkflowActivityDisplay;
	activityPasses?: Record<string, number>;
	plan?: WorkflowPlanDisplay;
	stepFacts?: WorkflowStepFacts;
	stepItems?: WorkflowStepItem[];
	currentStepComplete?: boolean;
	orchestration?: WorkflowOrchestration;
	source?: WorkflowSource;
	updatedAt?: number;
};

export function setWorkflowTicketState(state: WorkflowState, ticketId: string | undefined, source?: WorkflowSource): WorkflowState {
	const { plan: _plan, activity: _activity, activityPasses: _passes, stepFacts: _facts, stepItems: _items, currentStepComplete: _complete, worktreeRecord: _binding, ...withoutStepRun } = state;
	return {
		...(state.ticketId === ticketId ? state : withoutStepRun),
		ticketId,
		...(source ? { source } : {}),
	};
}

export function unlinkWorkflowTicketState(state: WorkflowState, source?: WorkflowSource): WorkflowState {
	const { ticketId: _ticketId, worktreeRecord: _binding, plan: _plan, execution: _execution, stepFacts: _facts, stepItems: _items, ...unlinked } = state;
	return { ...unlinked, ...(source ? { source } : {}) };
}

export function startWorkflowStep(state: WorkflowState, step: StepName, source?: WorkflowSource): WorkflowState {
	const first = WORKFLOW_ACTIVITIES[step][0];
	return {
		...state,
		activeStep: step,
		execution: undefined,
		activity: first ? { id: first.id, label: first.label } : undefined,
		activityPasses: {},
		stepFacts: undefined,
		stepItems: undefined,
		currentStepComplete: undefined,
		...(source ? { source } : {}),
	};
}

function checkStepItems(step: StepName, items: readonly { text: unknown; state: unknown }[]): WorkflowStepItem[] {
	if (!isItemStep(step)) throw new Error(`Activity items are only accepted in review and reflect, not ${step}.`);
	if (items.length > MAX_STEP_ITEMS) throw new Error(`At most ${MAX_STEP_ITEMS} activity items are accepted; got ${items.length}.`);
	return items.map((item, index) => {
		const text = normalizeText(item.text, MAX_STEP_ITEM_TEXT + 1);
		if (!text) throw new Error(`Activity item ${index + 1} needs non-empty text.`);
		if ([...text].length > MAX_STEP_ITEM_TEXT) throw new Error(`Activity item ${index + 1} text exceeds ${MAX_STEP_ITEM_TEXT} characters.`);
		if (!(STEP_ITEM_STATES as readonly unknown[]).includes(item.state)) throw new Error(`Activity item ${index + 1} state must be one of ${STEP_ITEM_STATES.join(", ")}.`);
		return { text, state: item.state as WorkflowStepItem["state"] };
	});
}

// Items replace the step's list; a call without items keeps the last list.
export function setWorkflowActivity(state: WorkflowState, activityId: string, items?: readonly { text: unknown; state: unknown }[]): WorkflowState {
	if (!state.activeStep) throw new Error("No active workflow step.");
	const definition = activitiesOf(state.activeStep).find((item) => item.id === activityId);
	if (!definition) {
		const owner = WORKFLOW_DEFINITION.find((step) => (WORKFLOW_ACTIVITIES[step.id] as readonly { id: string }[]).some((activity) => activity.id === activityId));
		throw new Error(`Activity ${activityId} does not belong to ${state.activeStep}.${owner ? ` Call set_workflow_step with stepId "${owner.id}" first, only if the user authorized that step.` : ""}`);
	}
	const stepItems = items ? checkStepItems(state.activeStep, items) : undefined;
	const passes = { ...(state.activityPasses ?? {}) };
	// Terminal publishes are counted too, so a ready hand-back can restore a done label this step run reached.
	if (definition.review || definition.terminal) passes[activityId] = (passes[activityId] ?? 0) + 1;
	const pass = definition.review ? (passes[activityId] ?? 1) : undefined;
	// Newer than an open question's snapshot, so its answer must not bring the older activity back.
	const questions = state.stepFacts?.questions;
	const stepFacts = {
		...(questions?.waiting?.before ? { questions: { ...questions, waiting: { ...questions.waiting, before: undefined } } } : {}),
		...(activityId === "pushing-changes" ? { pushed: true as const } : {}),
	};
	return {
		...state,
		...(Object.keys(stepFacts).length ? { stepFacts: { ...state.stepFacts, ...stepFacts } } : {}),
		...(stepItems ? { stepItems } : {}),
		activityPasses: passes,
		activity: { id: definition.id, label: definition.label, ...(pass && pass > 1 ? { pass } : {}) },
		currentStepComplete: definition.terminal ? true : undefined,
	};
}

/** Closes the open Plan question: the step goes back to what it was doing, unless another activity was published meanwhile. */
export function closePlanQuestion(state: WorkflowState, answered: number): WorkflowState {
	const before = state.stepFacts?.questions?.waiting?.before;
	return {
		...state,
		...(before ? { activity: before.activity, currentStepComplete: before.currentStepComplete } : {}),
		stepFacts: { ...state.stepFacts, questions: { answered } },
	};
}

export function restoreReachedDone(state: WorkflowState): WorkflowState {
	if (!state.activeStep || state.currentStepComplete) return state;
	const done = (WORKFLOW_ACTIVITIES[state.activeStep] as readonly { id: string; terminal?: boolean }[]).find((item) => item.terminal);
	return done && state.activityPasses?.[done.id] ? setWorkflowActivity(state, done.id) : state;
}

// The plan feeds only the lens; the entry does not carry it.
export type WorkflowRuntimeEntryData = Omit<WorkflowState, "plan"> & {
	// The parent's step while the orchestration lens is published without a rail position.
	heldStep?: StepName;
	steps: WorkflowStepDefinition[];
	activeMode?: WorkflowModeDisplay;
	lens?: WorkflowLens;
};

type RestoredWorkflowState = WorkflowState & {
	steps?: unknown;
};

export function withWorkflowDefinition(state: WorkflowState): WorkflowRuntimeEntryData {
	const activeMode = state.execution?.mode === "focus"
		? { ...FOCUS_MODE_DISPLAY, detail: `turn ${state.execution.turnsCompleted}` }
		: undefined;
	const orchestrated = orchestrationLens(state);
	const lens = orchestrated ?? workflowLens(state);
	// Hub shows an orchestration lens without a rail, so the parent's step moves out of activeStep.
	const { plan: _plan, ...published } = state;
	const { activeStep, ...unpositioned } = published;
	return {
		...(orchestrated && activeStep ? { ...unpositioned, heldStep: activeStep } : published),
		steps: WORKFLOW_DEFINITION.map((step) => ({ ...step })),
		...(activeMode ? { activeMode } : {}),
		...(lens ? { lens } : {}),
	};
}

function hasCurrentWorkflowDefinition(steps: unknown): boolean {
	if (!Array.isArray(steps) || steps.length !== WORKFLOW_DEFINITION.length) return false;
	return WORKFLOW_DEFINITION.every((expected, index) => {
		const actual = steps[index];
		return (
			typeof actual === "object" &&
			actual !== null &&
			"id" in actual &&
			actual.id === expected.id &&
			"short" in actual &&
			actual.short === expected.short &&
			"label" in actual &&
			actual.label === expected.label
		);
	});
}

export function shouldNormalizeWorkflowDefinition(
	state: RestoredWorkflowState,
	reason: SessionBoundaryReason,
): boolean {
	if (reason === "new" || reason === "fork" || !state.activeStep) return false;
	return !hasCurrentWorkflowDefinition(state.steps);
}

export type StopReason = "session-boundary";

export type RuntimeEffect =
	| { kind: "continue"; runId: string }
	| { kind: "notify-stop"; reason: StopReason };

export type RuntimeEvent =
	| { type: "activate-focus"; scope: FocusScope; ticketId?: string; runId: string }
	| { type: "agent-end"; stopReason?: AgentStopReason }
	| { type: "end-focus" }
	| { type: "ordinary-input" }
	| { type: "session-compact"; reason: "manual" | "threshold" | "overflow" }
	| { type: "session-boundary"; reason: SessionBoundaryReason };

export type TransitionResult = {
	state: WorkflowState;
	effects: RuntimeEffect[];
};

function withoutExecution(state: WorkflowState): WorkflowState {
	const { execution: _execution, updatedAt: _updatedAt, source: _source, ...rest } = state;
	return rest;
}

export function finalAssistantStopReason(
	messages: readonly { role: string; stopReason?: string }[],
): AgentStopReason | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		switch (message.stopReason) {
			case "stop":
			case "length":
			case "toolUse":
			case "error":
			case "aborted":
				return message.stopReason;
			default:
				return undefined;
		}
	}
	return undefined;
}

export type FocusRecoveryEvent =
	| { type: "ordinary-input"; streaming: boolean }
	| { type: "session-compact"; willRetry: boolean }
	| { type: "before-agent-start" };

export type FocusRecoveryResult = {
	pending: boolean;
	delivery?: "before-agent-start" | "steer";
};

export function recoverFocus(pending: boolean, event: FocusRecoveryEvent): FocusRecoveryResult {
	if (event.type === "ordinary-input") return { pending: event.streaming ? pending : true };
	if (event.type === "session-compact") {
		return event.willRetry ? { pending: false, delivery: "steer" } : { pending };
	}
	return pending ? { pending: false, delivery: "before-agent-start" } : { pending: false };
}

export function completeWorkflow(state: WorkflowState): WorkflowState {
	if (state.activeStep !== "commit") throw new Error("Workflow can only be completed during commit.");
	return {
		...state,
		currentStepComplete: true,
		activity: { id: "commit-complete", label: "Commit complete" },
	};
}

export function positionalMarker(index: number, activeIndex: number, currentStepComplete = false): "✓" | "◉" | "·" {
	if (index < activeIndex || (index === activeIndex && currentStepComplete)) return "✓";
	return index === activeIndex ? "◉" : "·";
}

export function focusScope(state: WorkflowState): FocusScope | undefined {
	if (!state.activeStep) return "standalone";
	return state.activeStep === "execute" ? "execute" : undefined;
}

export function continuationContent(state: WorkflowState): string {
	if (!state.execution) return "";
	const start = state.execution.scope === "execute"
		? "Continue Execute within the active plan. Re-read it after compaction or whenever details are unclear; follow its verification gates.\n"
		: "Continue the approved task. ";
	return `${start}Prefer removal and simplification; reuse before adding.
Verify actual results. Keep working while safe, in-scope work remains.
Call end_focus when complete and verified, or blocked; include a brief summary.`;
}

export function transition(state: WorkflowState, event: RuntimeEvent): TransitionResult {
	if (event.type === "activate-focus") {
		const ticketId = event.ticketId ?? state.ticketId;
		const { ticketId: _ticketId, ...kept } = withoutExecution(setWorkflowTicketState(state, ticketId));
		return {
			state: {
				...kept,
				...(event.scope === "execute" ? { activeStep: "execute" as const } : {}),
				...(ticketId ? { ticketId } : {}),
				execution: {
					mode: "focus",
					scope: event.scope,
					runId: event.runId,
					turnsCompleted: 0,
				},
			},
			effects: [],
		};
	}

	if (event.type === "session-compact") return { state, effects: [] };

	if (event.type === "session-boundary") {
		const resetsWorkflow = event.reason === "new" || event.reason === "fork";
		if (!state.execution) return { state: resetsWorkflow ? {} : state, effects: [] };
		return {
			state: resetsWorkflow ? {} : withoutExecution(state),
			effects: [{ kind: "notify-stop", reason: "session-boundary" }],
		};
	}

	if (!state.execution) return { state, effects: [] };

	if (event.type === "end-focus") return { state: withoutExecution(state), effects: [] };

	if (event.type === "ordinary-input") return { state, effects: [] };

	if (event.stopReason !== "stop") return { state, effects: [] };

	return {
		state: {
			...state,
			execution: {
				...state.execution,
				turnsCompleted: state.execution.turnsCompleted + 1,
			},
		},
		effects: [{ kind: "continue", runId: state.execution.runId }],
	};
}

export function createContinuationQueue(schedule: (task: () => void) => void = queueMicrotask) {
	let queuedRunId: string | undefined;

	return {
		enqueue(runId: string, activeRunId: () => string | undefined, deliver: () => void): boolean {
			if (queuedRunId) return false;
			queuedRunId = runId;
			schedule(() => {
				queuedRunId = undefined;
				if (activeRunId() === runId) deliver();
			});
			return true;
		},
	};
}
