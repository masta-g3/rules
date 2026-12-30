import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { parseWorktreeLifecycleSnapshot, type WorktreeLifecycleSnapshot } from "./worktree-context.ts";

export const CONTEXT_ENTRY_TYPE = "pi-agent-hub-context";
export const MAX_TICKET_ID = 80;
export const MAX_TITLE = 32;
export const MAX_SUBTITLE = 64;
export const MAX_DESCRIPTION = 240;
export const MAX_ATTENTION = 150;
/** A request's one-line name for list rows. Agents write hand-off titles within the shorter bound. */
export const MAX_ATTENTION_TITLE = 80;
export const MAX_HAND_OFF_TITLE = 60;
export const MAX_REQUEST_ID = 64;
export const MAX_RECOMMENDATION = 150;
export const MAX_REPLY = 150;
export const MAX_ARTIFACT = 1_024;
export const MAX_GOAL = 80;
export const MAX_REMAINING = 16;
export const MAX_REMAINING_DETAIL = 80;
/** What can be left after a commit, with the label a dashboard shows. */
export const REMAINING_LABELS = { merge: "Merge", cleanup: "Clean up", check: "Check" } as const;
export type RemainingKind = keyof typeof REMAINING_LABELS;
export type RemainingItem = { label: string; detail?: string };
const MAX_PROJECT_CWD = 4_096;

export function isProjectCwd(value: unknown): value is string {
	return typeof value === "string" && value.length <= MAX_PROJECT_CWD && !value.includes("\0") && isAbsolute(value);
}

export function effectiveProjectCwd(cwd: string, primaryCwd = process.env.PI_AGENT_HUB_PRIMARY_CWD): string {
	return isProjectCwd(primaryCwd) ? primaryCwd : cwd;
}

export type SessionAttention = {
	requestId?: string;
	kind: "ready" | "question" | "blocked";
	text: string;
	title?: string;
	recommendation?: string;
	/** What the user would most likely say back, in their own words. */
	reply?: string;
	artifact?: string;
};
type SessionGoal = { goal: string; updatedAt: number };
export type TicketContext = { id: string; title?: string; subtitle?: string; description?: string; planFile?: string };
export type PiAgentHubContextV1 = {
	version: 1;
	updatedAt: number;
	ticket?: { id: string; subtitle?: string; description?: string };
	attention?: SessionAttention;
	worktree?: WorktreeLifecycleSnapshot;
	progress?: SessionGoal;
	remaining?: RemainingItem[];
};

export function normalizeText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
	return text ? [...text].slice(0, max).join("") : undefined;
}

export function stableRequestId(toolCallId: unknown): string | undefined {
	if (typeof toolCallId !== "string" || !toolCallId) return undefined;
	return createHash("sha256").update(toolCallId).digest("hex");
}

// Artifacts are paths or URLs: keep internal whitespace, but reject terminal controls.
export function rawArtifact(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text && [...text].length <= MAX_ARTIFACT && !/[\x00-\x1f\x7f-\x9f]/u.test(text) ? text : undefined;
}

export async function handOffAttention(
	toolCallId: string,
	params: { kind: unknown; title: unknown; text: unknown; recommendation?: unknown; reply?: unknown; artifact?: unknown },
	cwd: string,
): Promise<SessionAttention> {
	if (params.kind !== "ready" && params.kind !== "blocked") throw new Error("hand_off kind must be ready or blocked.");
	const title = normalizeText(params.title, MAX_HAND_OFF_TITLE + 1);
	if (!title || [...title].length > MAX_HAND_OFF_TITLE) throw new Error(`hand_off title must be 1–${MAX_HAND_OFF_TITLE} characters.`);
	const text = normalizeText(params.text, MAX_ATTENTION + 1);
	if (!text || [...text].length > MAX_ATTENTION) throw new Error(`hand_off text must be 1–${MAX_ATTENTION} characters.`);
	let recommendation: string | undefined;
	if (params.recommendation !== undefined) {
		recommendation = normalizeText(params.recommendation, MAX_RECOMMENDATION + 1);
		if (!recommendation || [...recommendation].length > MAX_RECOMMENDATION) throw new Error(`hand_off recommendation must be 1–${MAX_RECOMMENDATION} characters.`);
	}
	let reply: string | undefined;
	if (params.reply !== undefined) {
		reply = normalizeText(params.reply, MAX_REPLY + 1);
		if (!reply || [...reply].length > MAX_REPLY) throw new Error(`hand_off reply must be 1–${MAX_REPLY} characters.`);
	}
	let artifact: string | undefined;
	if (params.artifact !== undefined) {
		const raw = rawArtifact(params.artifact);
		if (!raw) throw new Error(`hand_off artifact must be a path or URL of at most ${MAX_ARTIFACT} characters without control characters.`);
		if (/^https?:\/\//iu.test(raw)) artifact = raw;
		else {
			const path = resolve(cwd, raw);
			try { await stat(path); } catch { throw new Error(`hand_off artifact not found: ${path}`); }
			artifact = rawArtifact(path);
			if (!artifact) throw new Error(`hand_off artifact path exceeds ${MAX_ARTIFACT} characters.`);
		}
	}
	const requestId = stableRequestId(toolCallId);
	return { ...(requestId ? { requestId } : {}), kind: params.kind, text, title, ...(recommendation ? { recommendation } : {}), ...(reply ? { reply } : {}), ...(artifact ? { artifact } : {}) };
}

/** The sentence that asks: the last one ending in a question mark, without the context around it. */
function askingSentence(question: string): string {
	const end = question.lastIndexOf("?");
	if (end < 0) return question;
	const before = [...question.slice(0, end).matchAll(/[.!?]\s/gu)].at(-1);
	return question.slice(before ? before.index + 1 : 0, end + 1).trim();
}

export function questionAttention(toolCallId: unknown, args: unknown): SessionAttention | undefined {
	const requestId = stableRequestId(toolCallId);
	if (!requestId || !args || typeof args !== "object" || Array.isArray(args)) return undefined;
	const questions = (args as Record<string, unknown>).questions;
	if (!Array.isArray(questions) || questions.length === 0) return undefined;
	const first = questions[0];
	if (!first || typeof first !== "object" || Array.isArray(first)) return undefined;
	const more = questions.length - 1;
	const suffix = more > 0 ? ` (+${more} more)` : "";
	const whole = normalizeText((first as Record<string, unknown>).question, Number.MAX_SAFE_INTEGER);
	const question = normalizeText(whole, MAX_ATTENTION - [...suffix].length);
	if (!whole || !question) return undefined;
	// List rows name the question by its label and asking sentence; the text keeps its opening context.
	const header = normalizeText((first as Record<string, unknown>).header, MAX_ATTENTION_TITLE);
	const title = normalizeText(`${header ? `${header} · ` : ""}${askingSentence(whole)}`, MAX_ATTENTION_TITLE - [...suffix].length)!.trimEnd();
	return { requestId, kind: "question", text: `${question}${suffix}`, title: `${title}${suffix}` };
}

function safePath(cwd: string, relative: string): string | undefined {
	const root = resolve(cwd);
	const full = resolve(root, relative);
	return full === root || full.startsWith(`${root}${sep}`) ? full : undefined;
}

function legacyPlanTitle(value: unknown, ticketId: string): string | undefined {
	if (typeof value !== "string") return undefined;
	const arrow = /^`?([^`\s]+)`?\s*(?:→|->)\s*(.+)$/u.exec(value.trim());
	const candidate = arrow?.[1]?.toLowerCase() === ticketId ? arrow[2] : value;
	const title = normalizeText(candidate, MAX_DESCRIPTION);
	if (!title || [...title].length > MAX_TITLE || title.split(/\s+/).length > 3) return undefined;
	return title;
}

const run = promisify(execFile);
const helper = resolve(homedir(), ".agents/skills/_lib/features_yaml.sh");
// Plan refresh runs after each tool. Only re-run the canonical YAML reader when its input changes.
const tickets = new Map<string, { revision: string; feature: Record<string, unknown> }>();

async function readFeature(path: string, id: string): Promise<Record<string, unknown> | undefined> {
	const key = `${path}\0${id}`;
	try {
		const { ino, ctimeNs, mtimeNs } = await stat(path, { bigint: true });
		const revision = `${ino}:${ctimeNs}:${mtimeNs}`;
		const cached = tickets.get(key);
		if (cached?.revision === revision) return cached.feature;
		const { stdout } = await run(helper, ["get", id, "--ignore-case", "--file", path, "--output", "json"], { timeout: 5000 });
		const { feature } = JSON.parse(stdout);
		if (feature?.id?.toLowerCase() !== id) return undefined;
		if (tickets.size >= 32) tickets.delete(tickets.keys().next().value!);
		tickets.set(key, { revision, feature });
		return feature;
	} catch { return undefined; } // Missing tickets and invalid backlogs supply no context.
}

export async function readTicketContext(cwd: string, ticketId: string): Promise<TicketContext | undefined> {
	const id = normalizeText(ticketId.toLowerCase(), MAX_TICKET_ID);
	if (!id) return undefined;
	const current = await readFeature(resolve(cwd, "agent-work/features.yaml"), id);
	if (!current) return undefined;
	const planFile = normalizeText(current.plan_file, 240);
	let title = normalizeText(current.title, MAX_TITLE);
	if (!title && planFile) {
		const path = safePath(cwd, planFile);
		if (path) {
			try {
				const plan = await readFile(path, "utf8");
				title = legacyPlanTitle(plan.match(/^\*\*Feature:\*\*\s*(.+)$/mi)?.[1] ?? plan.match(/^#\s+Feature:\s*(.+)$/mi)?.[1], id);
			} catch { /* absent plans are a valid legacy state */ }
		}
	}
	return {
		id,
		...(title ? { title } : {}),
		...(normalizeText(current.subtitle, MAX_SUBTITLE) ? { subtitle: normalizeText(current.subtitle, MAX_SUBTITLE)! } : {}),
		...(normalizeText(current.description, MAX_DESCRIPTION) ? { description: normalizeText(current.description, MAX_DESCRIPTION)! } : {}),
		...(planFile ? { planFile } : {}),
	};
}

function parseProgress(value: unknown): SessionGoal | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const raw = value as Record<string, unknown>;
	if (typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt)) return undefined;
	const goal = normalizeText(raw.goal, MAX_GOAL + 1);
	return goal && [...goal].length <= MAX_GOAL ? { goal, updatedAt: raw.updatedAt } : undefined;
}

function parseRemaining(value: unknown): RemainingItem[] | undefined {
	if (!Array.isArray(value) || !value.length || value.length > MAX_REMAINING) return undefined;
	const labels: readonly unknown[] = Object.values(REMAINING_LABELS);
	return value.every((item) => item && labels.includes(item.label) && (item.detail === undefined || normalizeText(item.detail, MAX_REMAINING_DETAIL) === item.detail))
		? value.map((item) => ({ label: item.label, ...(item.detail ? { detail: item.detail } : {}) })) : undefined;
}

export function parseContextSnapshot(value: unknown): PiAgentHubContextV1 | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const item = value as Record<string, unknown>;
	if (item.version !== 1 || typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) return undefined;
	let ticket: PiAgentHubContextV1["ticket"];
	if (item.ticket !== undefined) {
		if (!item.ticket || typeof item.ticket !== "object" || Array.isArray(item.ticket)) return undefined;
		const raw = item.ticket as Record<string, unknown>;
		const id = normalizeText(raw.id, MAX_TICKET_ID);
		if (!id || id !== raw.id) return undefined;
		const subtitle = raw.subtitle === undefined ? undefined : normalizeText(raw.subtitle, MAX_SUBTITLE);
		const description = raw.description === undefined ? undefined : normalizeText(raw.description, MAX_DESCRIPTION);
		if ((raw.subtitle !== undefined && subtitle !== raw.subtitle) || (raw.description !== undefined && description !== raw.description)) return undefined;
		ticket = { id, ...(subtitle ? { subtitle } : {}), ...(description ? { description } : {}) };
	}
	let attention: SessionAttention | undefined;
	if (item.attention !== undefined) {
		if (!item.attention || typeof item.attention !== "object" || Array.isArray(item.attention)) return undefined;
		const raw = item.attention as Record<string, unknown>;
		if (!(["ready", "question", "blocked"] as unknown[]).includes(raw.kind)) return undefined;
		const requestId = raw.requestId === undefined ? undefined : normalizeText(raw.requestId, MAX_REQUEST_ID);
		if (raw.requestId !== undefined && (!requestId || requestId !== raw.requestId)) return undefined;
		const text = normalizeText(raw.text, MAX_ATTENTION);
		if (!text || text !== raw.text) return undefined;
		const title = raw.title === undefined ? undefined : normalizeText(raw.title, MAX_ATTENTION_TITLE);
		if (raw.title !== undefined && (!title || title !== raw.title)) return undefined;
		const recommendation = raw.recommendation === undefined ? undefined : normalizeText(raw.recommendation, MAX_RECOMMENDATION);
		if (raw.recommendation !== undefined && (!recommendation || recommendation !== raw.recommendation)) return undefined;
		const reply = raw.reply === undefined ? undefined : normalizeText(raw.reply, MAX_REPLY);
		if (raw.reply !== undefined && (!reply || reply !== raw.reply)) return undefined;
		const artifact = raw.artifact === undefined ? undefined : rawArtifact(raw.artifact);
		if (raw.artifact !== undefined && (!artifact || artifact !== raw.artifact)) return undefined;
		attention = {
			...(requestId ? { requestId } : {}),
			kind: raw.kind as SessionAttention["kind"],
			text,
			...(title ? { title } : {}),
			...(recommendation ? { recommendation } : {}),
			...(reply ? { reply } : {}),
			...(artifact ? { artifact } : {}),
		};
	}
	const worktree = parseWorktreeLifecycleSnapshot(item.worktree);
	const progress = parseProgress(item.progress);
	const remaining = parseRemaining(item.remaining);
	return { version: 1, updatedAt: item.updatedAt, ...(ticket ? { ticket } : {}), ...(attention ? { attention } : {}), ...(worktree ? { worktree } : {}), ...(progress ? { progress } : {}), ...(remaining ? { remaining } : {}) };
}

export function contextSnapshot(ticket?: TicketContext, attention?: SessionAttention, updatedAt = Date.now(), worktree?: WorktreeLifecycleSnapshot, progress?: SessionGoal, remaining?: RemainingItem[]): PiAgentHubContextV1 {
	return {
		version: 1,
		updatedAt,
		...(ticket ? { ticket: { id: ticket.id, ...(ticket.subtitle ? { subtitle: ticket.subtitle } : {}), ...(ticket.description ? { description: ticket.description } : {}) } } : {}),
		...(attention ? { attention } : {}),
		...(worktree ? { worktree } : {}),
		...(progress ? { progress } : {}),
		...(remaining?.length ? { remaining } : {}),
	};
}
