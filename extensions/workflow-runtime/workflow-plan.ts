import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

export type PlanTask = { done: boolean; text: string };
export type PlanSection = { heading?: string; tasks: PlanTask[] };
export type WorkflowPlan = { sections: PlanSection[]; completed: number; total: number; currentSectionIndex: number };
// A window of one list: the tasks shown, how many it leaves out on each side, and how many of the whole list are done.
type TaskWindow = { tasks: PlanTask[]; before: number; after: number; completed: number };
export type PlanProjection = {
	phase?: { index: number; count: number; title: string };
	tasks: { completed: number; total: number };
	phases?: Array<{ completed: number; total: number; title?: string }>;
	nextStep?: string;
	current?: TaskWindow;
	written?: true;
	criteria?: { checked: number; total: number; items: PlanTask[]; before: number; after: number };
};

const CURRENT_TASKS = 12;

const clean = (value: string) => value.replace(/\s+/g, " ").trim();
// A cut can land after a space; consumers trim, so the published text is trimmed too.
const bounded = (value: string, max: number) => [...value].slice(0, max).join("").trimEnd();

function projectPath(cwd: string, relative: string): string | undefined {
	const root = resolve(cwd);
	const path = resolve(root, relative);
	return path === root || path.startsWith(`${root}${sep}`) ? path : undefined;
}

// A fixed window that keeps a little completed context above the first open task.
function currentWindow(tasks: PlanTask[]): TaskWindow {
	const open = tasks.findIndex((task) => !task.done);
	const start = Math.max(0, Math.min((open < 0 ? tasks.length : open) - 3, tasks.length - CURRENT_TASKS));
	const shown = tasks.slice(start, start + CURRENT_TASKS);
	return { tasks: shown.map((task) => ({ done: task.done, text: bounded(task.text, 100) })), before: start, after: tasks.length - start - shown.length, completed: tasks.filter((task) => task.done).length };
}

export function parseWorkflowPlan(text: string): { plan?: WorkflowPlan; projection?: PlanProjection } {
	const all: PlanTask[] = [];
	const sections: Array<PlanSection & { title?: string; headingLevel: number }> = [];
	let active: (typeof sections)[number] | undefined;
	// Acceptance criteria are the checkboxes under an "Acceptance Criteria" heading, up to the next same-level heading.
	// They are outcomes, so they never count as tasks.
	let criteriaLevel: number | undefined;
	const accepted: PlanTask[] = [];
	let fence: { marker: string; length: number } | undefined;
	for (const line of text.split(/\r?\n/)) {
		const delimiter = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (delimiter?.[1]?.[0] === fence.marker && delimiter[1].length >= fence.length && !delimiter[2]?.trim()) fence = undefined;
			continue;
		}
		if (delimiter?.[1]) { fence = { marker: delimiter[1][0]!, length: delimiter[1].length }; continue; }
		const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
		if (heading) {
			const headingLevel = heading[1]!.length;
			if (criteriaLevel !== undefined && headingLevel <= criteriaLevel) criteriaLevel = undefined;
			if (/^acceptance criteria$/i.test(clean(heading[2] ?? ""))) criteriaLevel = headingLevel;
			const match = /^(phase|stage)\s+(\d+)\s*(?::|[-–—])\s*(.+)$/i.exec(heading[2] ?? "");
			if (match) {
				const title = clean(match[3] ?? "");
				active = { heading: `${match[1]!.toLowerCase() === "stage" ? "Stage" : "Phase"} ${match[2]} · ${title}`, headingLevel, title, tasks: [] };
				sections.push(active);
			} else if (active && headingLevel <= active.headingLevel) {
				active = undefined;
			}
			continue;
		}
		const checkbox = /^\s*-\s+\[([ xX])]\s+(.+?)\s*$/.exec(line);
		if (!checkbox) continue;
		const task = { done: checkbox[1]!.toLowerCase() === "x", text: clean(checkbox[2] ?? "") };
		if (criteriaLevel !== undefined) { accepted.push(task); continue; }
		all.push(task); active?.tasks.push(task);
	}
	const populated = sections.filter((section) => section.tasks.length);
	const tasks = populated.length ? populated.flatMap((section) => section.tasks) : all;
	const window = accepted.length ? currentWindow(accepted) : undefined;
	const criteria = window ? { criteria: { checked: window.completed, total: accepted.length, items: window.tasks, before: window.before, after: window.after } } : {};
	if (!tasks.length) return { projection: { written: true, tasks: { completed: 0, total: 0 }, ...criteria } };
	const current = populated.findIndex((section) => section.tasks.some((task) => !task.done));
	const selected = populated.length ? (current >= 0 ? current : populated.length - 1) : 0;
	const planSections: PlanSection[] = populated.length ? populated.map(({ heading, tasks }) => ({ heading, tasks })) : [{ tasks: all }];
	const plan: WorkflowPlan = { sections: planSections, completed: tasks.filter((task) => task.done).length, total: tasks.length, currentSectionIndex: selected };
	const section = populated[selected];
	const projection: PlanProjection = {
		written: true,
		...(section ? { phase: { index: selected + 1, count: populated.length, title: bounded(section.title!, 80) } } : {}),
		tasks: { completed: plan.completed, total: plan.total },
		...(populated.length ? { phases: populated.slice(0, 100).map((item) => ({ completed: item.tasks.filter((task) => task.done).length, total: item.tasks.length, title: bounded(item.title!, 80) })) } : {}),
		...(tasks.find((task) => !task.done) ? { nextStep: bounded(tasks.find((task) => !task.done)!.text, 120) } : {}),
		current: currentWindow(planSections[selected]!.tasks),
		...criteria,
	};
	return { plan, projection };
}

export async function readWorkflowPlan(cwd: string, planFile: string): Promise<{ found?: true; plan?: WorkflowPlan; projection?: PlanProjection }> {
	const path = projectPath(cwd, planFile);
	if (!path) return {};
	try { return { found: true, ...parseWorkflowPlan(await readFile(path, "utf8")) }; } catch { return {}; }
}
