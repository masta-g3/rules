import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import workflowRuntime from "../extensions/workflow-runtime/index.ts";
import { applyPlanWidget, PLAN_WIDGET_KEY, PlanWidget } from "../extensions/workflow-runtime/plan-widget.ts";
import { TodoPanel } from "../extensions/workflow-runtime/todo-panel.ts";
import { parseWorkflowPlan } from "../extensions/workflow-runtime/workflow-plan.ts";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

function harness(cwd, initialBranch = [], initialName, readBinding, events = createEventBus()) {
  const handlers = new Map();
  const commands = new Map();
  const shortcuts = new Map();
  const tools = new Map();
  const branch = structuredClone(initialBranch);
  const operations = [];
  const widgets = new Map();
  const planWidgets = [];
  let name = initialName;
  const ui = {
    theme: { fg: (_token, text) => text, bg: (_token, text) => text, bold: (text) => text },
    setWidget(id, factory) {
      if (factory) widgets.set(id, factory); else widgets.delete(id);
      if (id === PLAN_WIDGET_KEY) planWidgets.push(factory ? factory({}, ui.theme).render(80).join("\n") : undefined);
    },
    notify(message, level) { operations.push({ kind: "notify", message, level }); },
    getEditorText() { return ""; },
    async custom() { operations.push({ kind: "custom" }); },
  };
  const ctx = {
    cwd,
    hasUI: true,
    mode: "tui",
    ui,
    sessionManager: {
      getBranch() { return branch; },
      getEntries() { return branch; },
    },
    isIdle() { return true; },
  };
  const pi = {
    registerMessageRenderer() {},
    registerCommand(id, definition) { commands.set(id, definition); },
    registerShortcut(id, definition) { shortcuts.set(String(id), definition); },
    registerTool(definition) { tools.set(definition.name, definition); },
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    appendEntry(customType, data) {
      // Hub reads position from the lens; no published entry carries the plan.
      if (customType === "workflow-runtime") assert.equal("plan" in data, false);
      branch.push({ type: "custom", customType, data });
      operations.push({ kind: "append", customType, data });
    },
    setSessionName(value) { name = value; operations.push({ kind: "name", value }); },
    getSessionName() { return name; },
    sendMessage(message, options) { operations.push({ kind: "send-message", message, options }); },
    sendUserMessage(message) { operations.push({ kind: "send-user", message }); },
    events,
  };
  workflowRuntime(pi, { readBinding });
  return {
    branch,
    events,
    planWidgets,
    // The rendered footer plan line, or undefined when the widget is cleared.
    get planWidget() { return planWidgets.at(-1); },
    commands,
    shortcuts,
    tools,
    operations,
    ctx,
    get name() { return name; },
    externalName(value) { name = value; },
    async emit(event, payload = {}) {
      let result;
      for (const handler of handlers.get(event) ?? []) result = await handler(payload, ctx);
      return result;
    },
    latest(type) {
      return [...branch].reverse().find((entry) => entry.type === "custom" && entry.customType === type)?.data;
    },
    renderWorkflow(width) {
      return widgets.get("workflow-runtime")?.({ requestRender() {} }, ui.theme).render(width)[0];
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function project() {
  const cwd = await mkdtemp(join(tmpdir(), "rules-runtime-"));
  await mkdir(join(cwd, "agent-work/plans"), { recursive: true });
  await writeFile(join(cwd, "agent-work/features.yaml"), `- id: meta-001\n  status: pending\n  title: Metadata redesign\n  subtitle: Simplify cross package session context\n  description: User can rely on one\n    context.\n  priority: 1\n  created_at: 2026-08-02\n  plan_file: agent-work/plans/meta-001.md\n- id: other-001\n  status: pending\n  title: Other ticket\n  subtitle: Exercise ticket switching without stale progress\n  description: User can switch tickets without stale plan data.\n  priority: 2\n  created_at: 2026-08-02\n`);
  await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [ ] Add contract\n");
  return cwd;
}

const FORK_COMPACT_ENV = "PI_AGENT_HUB_FORK_COMPACT";
const RESET_CAPABILITY = Symbol.for("pi-agent-hub.workflow-reset.v1");

async function withForkCompactAttempt(attemptId, run) {
  const previous = process.env[FORK_COMPACT_ENV];
  process.env[FORK_COMPACT_ENV] = attemptId;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[FORK_COMPACT_ENV];
    else process.env[FORK_COMPACT_ENV] = previous;
    delete globalThis[RESET_CAPABILITY];
  }
}

test("the agent names questions and sets a stable goal without turn-end metadata", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    const name = (r, params) => r.tools.get("set_session_name").execute("name", params, undefined, undefined, r.ctx);
    await runtime.emit("session_start", { reason: "new" });
    const first = await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.match(first.systemPrompt, /set_session_name/);
    await name(runtime, { name: "Cache Policy" });
    assert.equal(runtime.name, "Cache Policy");
    assert.equal(runtime.latest("pi-agent-hub-context").progress, undefined);
    assert.equal(await runtime.emit("before_agent_start", { systemPrompt: "base" }), undefined);
    const goal = "Fix stale cache entries";
    await name(runtime, { name: "Cache Repair", goal });
    const snapshot = runtime.latest("pi-agent-hub-context");
    assert.deepEqual(snapshot.progress, { goal, updatedAt: snapshot.progress.updatedAt });
    assert.ok(Number.isFinite(snapshot.progress.updatedAt));
    await runtime.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    const resumed = harness(cwd, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "resume" });
    await resumed.emit("before_agent_start", { systemPrompt: "base" });
    assert.deepEqual(resumed.latest("pi-agent-hub-context").progress, snapshot.progress);
    await assert.rejects(name(resumed, { name: "Invalid", goal: " " }), /goal/);
    assert.equal(resumed.name, "Cache Repair");
    await name(resumed, { name: "Cache Repair", goal: "Prevent stale cache entries" });
    assert.equal(resumed.operations.filter(op => op.kind === "name").length, 0);
    assert.equal(resumed.latest("pi-agent-hub-context").progress.goal, "Prevent stale cache entries");
    await name(resumed, { name: "Queue Policy" });
    assert.equal(resumed.latest("pi-agent-hub-context").progress, undefined);
    await name(resumed, { name: "Queue Policy", goal });
    await resumed.commands.get("wf-ticket").handler("meta-001", resumed.ctx);
    assert.equal(resumed.latest("pi-agent-hub-context").progress, undefined);
    await assert.rejects(name(resumed, { name: resumed.name, goal }), /ticket/i);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("plan-ready reports what the runtime can read without blocking completion", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    const path = join(cwd, "agent-work/plans/meta-001.md");
    const check = async () => {
      await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
      const reply = await runtime.tools.get("set_workflow_activity").execute("a", { activityId: "plan-ready" }, undefined, undefined, runtime.ctx);
      assert.equal(runtime.latest("workflow-runtime").currentStepComplete, true);
      return reply.content[0].text;
    };
    const deferred = "## Discovered Work\n### Phase 2: Future\n- [ ] Later\n## Acceptance Criteria\n- [ ] Map renders";
    await writeFile(path, `## Implementation Phases\n### Phase one: Map\n- [ ] Draw map\n${deferred}`);
    assert.match(await check(), /no .*phases.*flat/i);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.equal(runtime.latest("workflow-runtime").lens.doing, "Draw map");
    assert.equal(runtime.latest("workflow-runtime").lens.progress.total, 1);
    await writeFile(path, `## Implementation Phases\n${deferred}`);
    assert.match(await check(), /0 tasks, 1 criterion.*no .*phases/i);
    await writeFile(path, `### Phase 1: Map\n- [ ] ${"x".repeat(101)}\n## Notes\n- [ ] Outside\n\`\`\`\n- [ ] Example\n\`\`\``);
    const warn = await check();
    assert.match(warn, /1 .*100/);
    assert.match(warn, /1 .*outside/i);
    assert.match(warn, /0 criteria/);
    await writeFile(path, "### Phase 1: Map\n- [ ] Check baseline\n  Run the map check.\n## Acceptance Criteria\n- [ ] Map renders\n");
    assert.match(await check(), /1 task.*1 criteri/);
    await rm(path);
    assert.match(await check(), /not readable/i);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("execute publishes plan nodes from the plan file, not from observed tool calls", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Parity");
    await runtime.emit("session_start", { reason: "new" });
    await runtime.commands.get("wf-ticket").handler("meta-001", runtime.ctx);
    await runtime.tools.get("set_workflow_step").execute("step", { stepId: "execute" }, undefined, undefined, runtime.ctx);
    const lens = () => runtime.latest("workflow-runtime").lens;
    const node = { label: "Foundation", state: "active", progress: { completed: 0, total: 1 } };
    assert.deepEqual(lens().stages, [node]);
    await runtime.emit("tool_execution_start", { toolName: "bash", toolCallId: "test", args: { command: "npm test" } });
    assert.equal(lens().doing, "Add contract");
    await runtime.emit("tool_execution_end", { toolName: "bash", toolCallId: "test", isError: true });
    assert.deepEqual(lens().stages, [node]);
    assert.equal(runtime.latest("workflow-runtime").activity, undefined);
    assert.deepEqual(lens().progress, { completed: 0, total: 1, unit: "tasks" });
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n## Acceptance Criteria\n- [ ] Contract holds\n");
    await runtime.emit("tool_execution_end", { toolName: "edit", toolCallId: "edit" });
    // Execute ends at its last task; Review checks the criteria.
    assert.equal(lens().doing, "Implementation complete");
    assert.deepEqual(lens().stages.map((stage) => [stage.label, stage.state]), [["Foundation", "done"]]);
    assert.notEqual(lens().list?.label, "ACCEPT");
    const restored = harness(cwd, runtime.branch, "Parity");
    await restored.emit("session_start", { reason: "resume" });
    assert.deepEqual(restored.latest("workflow-runtime").lens, lens());
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a session without a step publishes no lens and clears a retired observed-tool track", async () => {
  const runtime = harness("/tmp", [], "Debugging");
  await runtime.emit("session_start", { reason: "new" });
  await runtime.emit("before_agent_start", { systemPrompt: "" });
  await runtime.emit("tool_execution_start", { toolCallId: "read", toolName: "read", args: { path: "sum.js" } });
  await runtime.emit("tool_execution_end", { toolCallId: "read", toolName: "read" });
  await runtime.emit("agent_end", { messages: [] });
  assert.equal(runtime.latest("workflow-runtime"), undefined);

  const retired = { type: "custom", customType: "workflow-runtime", data: {
    lens: { doing: "Reading sum.js", stages: [{ label: "explore", state: "active" }, { label: "change", state: "pending" }, { label: "verify", state: "pending" }] },
  } };
  for (const reason of ["startup", "resume", "reload"]) {
    const resumed = harness("/tmp", [retired], "Debugging");
    await resumed.emit("session_start", { reason });
    const entries = resumed.branch.filter((entry) => entry.customType === "workflow-runtime");
    assert.equal(entries.length, 2, reason);
    assert.equal(resumed.latest("workflow-runtime").lens, undefined, reason);
    // The clear happens once: the next start finds a latest entry without a lens.
    const again = harness("/tmp", resumed.branch, "Debugging");
    await again.emit("session_start", { reason });
    assert.equal(again.branch.filter((entry) => entry.customType === "workflow-runtime").length, 2, reason);
  }
  const fresh = harness("/tmp", [retired], "Debugging");
  await fresh.emit("session_start", { reason: "new" });
  assert.equal(fresh.branch.filter((entry) => entry.customType === "workflow-runtime").length, 1);

  // A standalone Focus run stops at the boundary and publishes once without its mode.
  const focus = { type: "custom", customType: "workflow-runtime", data: { execution: { mode: "focus", scope: "standalone", runId: "r", turnsCompleted: 1 } } };
  for (const reason of ["startup", "resume", "reload"]) {
    const resumed = harness("/tmp", [focus], "Debugging");
    await resumed.emit("session_start", { reason });
    assert.equal(resumed.branch.filter((entry) => entry.customType === "workflow-runtime").length, 2, reason);
    assert.equal(resumed.latest("workflow-runtime").execution, undefined, reason);
    assert.equal(resumed.latest("workflow-runtime").activeMode, undefined, reason);
  }
});

test("an orchestration run and a subagent publish only their own lens", async () => {
  const runtime = harness("/tmp", [], "Orchestrating");
  await runtime.tools.get("set_orchestration").execute("o", { doing: "Coordinating", tickets: [{ id: "test-001", state: "queued" }] }, undefined, undefined, runtime.ctx);
  await runtime.emit("tool_execution_start", { toolCallId: "r", toolName: "read", args: { path: "sum.js" } });
  await runtime.emit("tool_execution_end", { toolCallId: "r", toolName: "read" });
  assert.equal(runtime.latest("workflow-runtime").lens.doing, "Coordinating");
  const previous = process.env.PI_TMUX_SUBAGENTS_JOB_ID;
  process.env.PI_TMUX_SUBAGENTS_JOB_ID = "test-child";
  try {
    const child = harness("/tmp", [], "Child");
    await child.emit("tool_execution_start", { toolCallId: "r", toolName: "read", args: {} });
    await child.emit("tool_execution_end", { toolCallId: "r", toolName: "read", args: {} });
    assert.equal(child.latest("workflow-runtime"), undefined);
    await child.tools.get("set_workflow_step").execute("execute", { stepId: "execute" }, undefined, undefined, child.ctx);
    await child.emit("tool_execution_start", { toolCallId: "v", toolName: "bash", args: { command: "npm test" } });
    assert.deepEqual(child.latest("workflow-runtime").lens, { doing: "Implementing" });
  } finally {
    if (previous === undefined) delete process.env.PI_TMUX_SUBAGENTS_JOB_ID;
    else process.env.PI_TMUX_SUBAGENTS_JOB_ID = previous;
  }
});

const forkReset = { version: 1, id: "4ebbf00d-35f9-49a2-b513-a79b3432e402", digest: "ab".repeat(32) };

test("historical reset answers synchronously from the prefix without changing the live ticket", async () => {
  const cwd = await project();
  try {
    const source = harness(cwd);
    await source.commands.get("wf-ticket").handler("meta-001", source.ctx);
    const before = structuredClone([source.branch, source.operations, source.planWidgets, source.renderWorkflow(100)]);
    const replies = [];
    source.events.on("pi-agent-hub:fork-reset-ready", reply => replies.push(reply));
    const worktree = { recordId: "prefix", revision: 4 };
    source.events.emit("pi-agent-hub:fork-reset", { ...forkReset, worktree });
    assert.equal(replies.length, 1);
    const [context, workflow] = replies[0].entries.map(entry => entry.data);
    for (const item of [context, context.worktree, workflow]) assert.ok(Number.isFinite(item.updatedAt));
    assert.deepEqual(replies[0], { ...forkReset, entries: [
      { customType: "pi-agent-hub-context", data: { version: 1, updatedAt: context.updatedAt, worktree: {
        version: 1, recordId: "prefix", revision: 5, producer: "rules", updatedAt: context.worktree.updatedAt, cleared: true,
      } } },
      { customType: "workflow-runtime", data: { updatedAt: workflow.updatedAt, steps: source.latest("workflow-runtime").steps } },
      { customType: "workflow-runtime-reset", data: { version: 1, id: forkReset.id, status: "ready" } },
    ] });
    assert.deepEqual([source.branch, source.operations, source.planWidgets, source.renderWorkflow(100)], before);
    source.externalName("Changed");
    await source.emit("session_info_changed");
    assert.equal(source.name, "Metadata redesign");

    const copied = [
      ...source.branch,
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 10, ticket: { id: "meta-001" },
        progress: { goal: "Old goal", updatedAt: 10 }, attention: { kind: "question", requestId: "old", text: "Waiting" },
        worktree: { ...worktree, version: 1, producer: "rules", updatedAt: 10, repositories: [
          { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
        ] } } },
      { type: "custom", customType: "workflow-runtime", data: { ticketId: "meta-001", heldStep: "execute",
        orchestration: { doing: "Coordinating", tickets: [{ id: "meta-001", state: "queued" }] }, worktreeRecord: "old" } },
      ...replies[0].entries.map(entry => ({ type: "custom", ...entry })),
    ];
    for (const reason of ["resume", "reload"]) {
      const child = harness(cwd, copied, "Fork", () => assert.fail("unexpected binding read"));
      await child.emit("session_start", { reason });
      child.externalName("Independent");
      await child.emit("session_info_changed");
      assert.equal(child.name, "Independent");
      assert.equal(child.renderWorkflow(100), undefined);
      assert.equal(child.planWidget, undefined);
      assert.deepEqual(child.operations, []);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("historical reset refuses malformed requests and removes its listener on reload", async () => {
  const events = createEventBus();
  const replies = [];
  events.on("pi-agent-hub:fork-reset-ready", reply => replies.push(reply));
  const load = () => harness("/tmp", [], undefined, undefined, events);
  const runtime = load();
  const request = data => events.emit("pi-agent-hub:fork-reset", data);
  request(null);
  for (const invalid of [{ version: 2 }, { id: "not-a-uuid" }, { digest: "A".repeat(64) }, { digest: "ab" }, { text: "extra" },
    { worktree: null }, { worktree: { recordId: " ", revision: 1 } }, { worktree: { recordId: "old", revision: 1, extra: true } },
    ...[-1, 1.5, "1", Number.MAX_SAFE_INTEGER].map(revision => ({ worktree: { recordId: "old", revision } }))]) {
    request({ ...forkReset, ...invalid });
  }
  await runtime.emit("session_shutdown", { reason: "reload" });
  request(forkReset);
  assert.deepEqual(replies, []);
  load();
  request(forkReset);
  assert.equal(replies.length, 1);
  const context = replies[0].entries[0].data;
  assert.deepEqual(context, { version: 1, updatedAt: context.updatedAt });
});

test("compact-fork startup clears inherited producer state before its exact receipt", async () => {
  const cwd = await project();
  const attemptId = "4ebbf00d-35f9-49a2-b513-a79b3432e402";
  try {
    await withForkCompactAttempt(attemptId, async () => {
      const runtime = harness(cwd, [
        { type: "custom", customType: "workflow-runtime", data: {
          activeStep: "execute", ticketId: "meta-001", currentStepComplete: true,
          activity: { id: "implementation", label: "Implementing" },
          plan: { tasks: { completed: 1, total: 2 } },
          execution: { mode: "focus", scope: "execute", runId: "old-run", turnsCompleted: 2 },
        } },
        { type: "custom", customType: "pi-agent-hub-context", data: {
          version: 1, updatedAt: 10,
          ticket: { id: "meta-001", subtitle: "Old task", description: "Old description" },
          attention: { kind: "blocked", text: "Old blocker" },
          worktree: { version: 1, recordId: "old-record", producer: "rules", revision: 4, updatedAt: 10, repositories: [
            { sourcePath: cwd, worktreePath: join(cwd, "old-worktree"), branch: "old", role: "primary", state: "active" },
          ] },
        } },
      ], "Metadata redesign");

      assert.equal(process.env[FORK_COMPACT_ENV], attemptId);
      assert.equal(globalThis[RESET_CAPABILITY]?.version, 1);
      // Another extension may consume the shared launch marker in its startup handler first.
      delete process.env[FORK_COMPACT_ENV];
      await runtime.emit("session_start", { reason: "startup" });

      assert.equal(process.env[FORK_COMPACT_ENV], undefined);
      assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
      assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
      assert.equal(runtime.latest("workflow-runtime").execution, undefined);
      assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
      assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
      assert.deepEqual(runtime.latest("pi-agent-hub-context").worktree, {
        version: 1, recordId: "old-record", producer: "rules", revision: 5, updatedAt: runtime.latest("pi-agent-hub-context").worktree.updatedAt, cleared: true,
      });
      assert.deepEqual(runtime.latest("workflow-runtime-reset"), { version: 1, id: attemptId, status: "ready" });
      const resetAppends = runtime.operations.filter((item) => item.kind === "append").slice(-3);
      assert.deepEqual(resetAppends.map((item) => item.customType), [
        "pi-agent-hub-context", "workflow-runtime", "workflow-runtime-reset",
      ]);
      assert.equal(runtime.name, "Metadata redesign");

      const receiptCount = runtime.branch.filter((entry) => entry.customType === "workflow-runtime-reset").length;
      await runtime.emit("session_start", { reason: "resume" });
      assert.equal(runtime.branch.filter((entry) => entry.customType === "workflow-runtime-reset").length, receiptCount);
      await runtime.emit("session_shutdown", { reason: "quit" });
      assert.equal(globalThis[RESET_CAPABILITY], undefined);
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("Hub boolean compact-fork startup releases the inherited ticket name", async () => {
  const cwd = await project();
  try {
    await withForkCompactAttempt("1", async () => {
      const runtime = harness(cwd, [
        { type: "custom", customType: "workflow-runtime", data: { activeStep: "execute", ticketId: "meta-001" } },
        { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 10, ticket: { id: "meta-001" } } },
      ], "Metadata redesign");
      delete process.env[FORK_COMPACT_ENV];
      await runtime.emit("session_start", { reason: "startup" });
      assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
      assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
      assert.equal(runtime.latest("workflow-runtime-reset"), undefined);
      await runtime.tools.get("set_session_name").execute("name", { name: "Fork discussion" });
      await runtime.emit("session_start", { reason: "reload" });
      assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
      assert.equal(runtime.name, "Fork discussion");
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("compact-fork startup rejects malformed and oversized attempt tokens", async () => {
  const cwd = await project();
  try {
    for (const token of ["0", "bad token has spaces", "x".repeat(81)]) {
      await withForkCompactAttempt(token, async () => {
        const runtime = harness(cwd, [{ type: "custom", customType: "workflow-runtime", data: { activeStep: "execute", ticketId: "meta-001" } }]);
        await runtime.emit("session_start", { reason: "startup" });
        assert.equal(runtime.latest("workflow-runtime-reset"), undefined);
        await runtime.emit("session_shutdown", { reason: "quit" });
      });
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("native fork publishes a lifecycle tombstone", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [
      { type: "custom", customType: "workflow-runtime", data: { activeStep: "execute", ticketId: "meta-001", worktreeRecord: join(cwd, "record.json") } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 2, ticket: { id: "meta-001" }, worktree: {
        version: 1, recordId: "fork-record", producer: "rules", revision: 3, updatedAt: 2,
        repositories: [{ sourcePath: cwd, worktreePath: join(cwd, "task"), branch: "task", role: "primary", state: "active" }],
      } } },
    ]);
    await runtime.emit("session_start", { reason: "fork" });
    assert.deepEqual(runtime.latest("pi-agent-hub-context").worktree, {
      version: 1, recordId: "fork-record", producer: "rules", revision: 4,
      updatedAt: runtime.latest("pi-agent-hub-context").worktree.updatedAt, cleared: true,
    });
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("native fork releases the goal and survives resume", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.tools.get("set_session_name").execute("name", { name: "Old Task", goal: "Fix inherited work" });
    await runtime.emit("session_start", { reason: "fork" });
    assert.equal(runtime.latest("pi-agent-hub-context").progress, undefined);
    assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);

    const resumed = harness(cwd, runtime.branch, "Fork discussion");
    await resumed.emit("session_start", { reason: "resume" });
    resumed.externalName("Native fork rename");
    await resumed.emit("session_info_changed", { name: "Native fork rename" });
    await resumed.tools.get("set_session_name").execute("name", { name: "Agent fork rename" });
    assert.equal(resumed.name, "Agent fork rename");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("failed reset receipt cannot reuse its launch token on another session boundary", async () => {
  const cwd = await project();
  try {
    await withForkCompactAttempt("f32fc683-cf3d-4af0-b97a-02d02ba09998", async () => {
      const runtime = harness(cwd);
      const append = runtime.branch.push;
      runtime.branch.push = function(entry) {
        if (entry.customType === "workflow-runtime-reset") throw new Error("receipt write failed");
        return append.call(this, entry);
      };
      await assert.rejects(() => runtime.emit("session_start", { reason: "startup" }), /receipt write failed/);
      runtime.branch.push = append;
      runtime.branch.push({ type: "custom", customType: "workflow-runtime", data: { activeStep: "review", ticketId: "other-001" } });
      await runtime.emit("session_start", { reason: "resume" });
      assert.equal(runtime.latest("workflow-runtime").ticketId, "other-001");
      assert.equal(runtime.latest("workflow-runtime-reset"), undefined);
      await runtime.emit("session_shutdown", { reason: "quit" });
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("capability cleanup respects a later producer registration", async () => {
  const cwd = await project();
  try {
    const first = harness(cwd);
    const firstCapability = globalThis[RESET_CAPABILITY];
    const second = harness(cwd);
    const secondCapability = globalThis[RESET_CAPABILITY];
    assert.notEqual(firstCapability, secondCapability);
    await first.emit("session_shutdown", { reason: "quit" });
    assert.equal(globalThis[RESET_CAPABILITY], secondCapability);
    await second.emit("session_shutdown", { reason: "quit" });
    assert.equal(globalThis[RESET_CAPABILITY], undefined);
  } finally {
    delete globalThis[RESET_CAPABILITY];
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a checkbox-free plan supplies lens facts without creating a zero-denominator task widget", () => {
  let factory;
  const ctx = { hasUI: true, ui: { setWidget(_id, value) { factory = value; } } };
  const { projection } = parseWorkflowPlan("# Plan\nScope is written; no checklist yet.");
  assert.equal(projection.written, true);
  applyPlanWidget(ctx, projection);
  assert.equal(factory, undefined);
  applyPlanWidget(ctx, parseWorkflowPlan("# Plan\n- [ ] Inspect source").projection);
  assert.equal(typeof factory, "function");
  applyPlanWidget(ctx, projection);
  assert.equal(factory, undefined, "a rewritten checklist-free plan clears the old task widget");
});

test("plan widget and todo drawer remain bounded and read only", () => {
  const theme = { fg: (_token, text) => text, bold: (text) => text };
  const projection = { phase: { index: 1, count: 2, title: "Foundation" }, tasks: { completed: 1, total: 3 }, nextStep: "Add tests" };
  const widget = new PlanWidget(theme, projection);
  assert.ok(widget.render(60).every((line) => line.length <= 60));
  assert.equal(widget.render(10).length, 1);

  let closed = 0;
  let renders = 0;
  const panel = new TodoPanel(
    { terminal: { rows: 20 }, requestRender() { renders += 1; } },
    theme,
    "meta-001",
    { sections: [{ heading: "Phase 1 · Foundation", tasks: [{ done: true, text: "Add contract" }, { done: false, text: "Add tests" }] }], completed: 1, total: 2, currentSectionIndex: 0 },
    () => { closed += 1; },
  );
  assert.ok(panel.render(40).some((line) => line.includes("Add tests")));
  panel.handleInput("\u001b");
  assert.equal(closed, 1);
  assert.equal(renders, 0);
});

test("todo drawer opens on current work and keeps manual paging through resize", () => {
  const theme = { fg: (_token, text) => text, bold: (text) => text };
  const completed = Array.from({ length: 25 }, (_, index) => `- [x] Done ${index}`).join("\n");
  const pending = Array.from({ length: 25 }, (_, index) => `- [ ] Pending ${index}`).join("\n");
  const { plan } = parseWorkflowPlan(`### Phase 1: Completed\n${completed}\n### Phase 2: Current\n${pending}`);
  const original = structuredClone(plan);
  const terminal = { rows: 20 };
  let renders = 0;
  let closed = 0;
  const panel = new TodoPanel({ terminal, requestRender() { renders++; } }, theme, "todo-001", plan, () => { closed++; });
  const opening = panel.render(54);
  assert.ok(opening.some((line) => line.includes("Phase 2 · Current")));
  assert.ok(opening.some((line) => line.includes("Pending 0")));
  assert.ok(opening.some((line) => /Rows \d+–\d+\/52/.test(line)));

  for (let index = 0; index < 5; index++) { panel.handleInput("\u001b[5~"); panel.render(54); }
  assert.ok(panel.render(54).some((line) => line.includes("Phase 1 · Completed")));
  terminal.rows = 12;
  const resized = panel.render(36);
  assert.ok(resized.some((line) => line.includes("Phase 1 · Completed")));
  assert.ok(resized.some((line) => line.includes("Esc")));
  assert.ok(resized.every((line) => visibleWidth(line) <= 36));
  assert.ok(resized.length <= Math.floor(terminal.rows * .8));
  for (let index = 0; index < 20; index++) { panel.handleInput("\u001b[6~"); panel.render(36); }
  assert.ok(panel.render(36).some((line) => line.includes("Pending 24")));
  assert.ok(panel.render(36).some((line) => /–52\/52/.test(line)));
  panel.handleInput("\u001b");
  assert.equal(closed, 1);
  assert.ok(renders > 0);
  assert.deepEqual(plan, original);
});

test("todo drawer reveals the first incomplete task within a long phase", () => {
  const theme = { fg: (_token, text) => text, bold: (text) => text };
  const { plan } = parseWorkflowPlan(`### Phase 1: Build\n${"- [x] Done\n".repeat(30)}- [ ] Actual next task\n${"- [ ] Later\n".repeat(30)}`);
  const panel = new TodoPanel({ terminal: { rows: 20 }, requestRender() {} }, theme, "todo-001", plan, () => {});
  assert.ok(panel.render(54).some((line) => line.includes("Actual next task")));
});

test("todo drawer allows paging to the end of long Unicode task text", () => {
  const theme = { fg: (_token, text) => `\u001b[32m${text}\u001b[39m`, bold: (text) => text };
  const { plan } = parseWorkflowPlan(`- [ ] ${"界🚀 ".repeat(100)}Important final requirement`);
  const panel = new TodoPanel({ terminal: { rows: 15 }, requestRender() {} }, theme, "todo-001", plan, () => {});
  for (let index = 0; index < 30; index++) {
    const output = panel.render(36);
    assert.ok(output.every((line) => visibleWidth(line) <= 36));
    assert.ok(output.length <= 12);
    panel.handleInput("\u001b[6~");
  }
  assert.ok(panel.render(36).some((line) => line.includes("final requirement")));
});

test("plan widget stays compact across narrow and wide Unicode layouts", () => {
  const theme = { fg: (_token, text) => `\u001b[32m${text}\u001b[39m`, bold: (text) => text };
  const widget = new PlanWidget(theme, { phase: { index: 1, count: 2, title: "界".repeat(80) }, tasks: { completed: 1, total: 3 }, nextStep: "🚀".repeat(120) });
  for (const width of [10, 15, 16, 20, 35, 36, 54, 80, 120]) {
    const output = widget.render(width);
    assert.ok(output.length <= (width < 36 ? 1 : 4), `widget height at width ${width}`);
    assert.ok(output.every((line) => visibleWidth(line) <= width), `widget width ${width}`);
    assert.ok(output.some((line) => line.includes("1/3")), `task progress at width ${width}`);
  }
});

test("runtime registers commands, shortcuts, and guarded producer tools", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Existing");
    assert.deepEqual([...runtime.commands.keys()].sort(), ["session-name-refresh", "wf-clear", "wf-ticket", "wf-todos"]);
    assert.ok(runtime.shortcuts.has("ctrl+shift+right"));
    assert.equal(runtime.shortcuts.size, 2);
    for (const tool of ["set_session_name", "set_workflow_activity", "set_workflow_ticket", "complete_workflow", "set_orchestration"]) assert.ok(runtime.tools.has(tool));
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("workflow clear commands durably unlink the right projection and release naming", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    const ticketBytes = await readFile(join(cwd, "agent-work/features.yaml"));
    const planBytes = await readFile(join(cwd, "agent-work/plans/meta-001.md"));
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await runtime.tools.get("set_workflow_activity").execute("activity", { activityId: "reviewing-implementation" }, undefined, undefined, runtime.ctx);
    await runtime.tools.get("set_workflow_activity").execute("activity", { activityId: "review-complete" }, undefined, undefined, runtime.ctx);
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", toolCallId: "old-question", args: { questions: [{ question: "Old question?" }] } });

    assert.match(runtime.planWidget, /0\/1 tasks/);
    const beforeMalformed = runtime.branch.length;
    await runtime.commands.get("wf-ticket").handler(" clear extra ", runtime.ctx);
    assert.equal(runtime.branch.length, beforeMalformed);
    assert.match(runtime.operations.at(-1).message, /Usage: \/wf-ticket <ticket-id> \[absolute-worktree-record] \| clear/);

    await runtime.commands.get("wf-ticket").handler(" clear ", runtime.ctx);
    const unlinked = runtime.latest("workflow-runtime");
    assert.equal(unlinked.activeStep, "review");
    assert.deepEqual(unlinked.activity, { id: "review-complete", label: "Review complete" });
    assert.equal(unlinked.currentStepComplete, true);
    assert.deepEqual(unlinked.activityPasses, { "reviewing-implementation": 1, "review-complete": 1 });
    assert.equal(unlinked.ticketId, undefined);
    assert.equal(runtime.planWidget, undefined);
    assert.equal(unlinked.execution, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    assert.equal(runtime.name, "Metadata redesign");
    await runtime.tools.get("set_session_name").execute("name", { name: "Free discussion" });
    runtime.externalName("Native rename");
    await runtime.emit("session_info_changed", { name: "Native rename" });
    assert.equal(runtime.name, "Native rename");

    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await runtime.tools.get("start_focus").execute("focus", {}, undefined, undefined, runtime.ctx);
    await runtime.commands.get("wf-ticket").handler("clear", runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");
    assert.equal(runtime.latest("workflow-runtime").execution, undefined);
    await runtime.commands.get("wf-ticket").handler("clear", runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");
    await runtime.commands.get("wf-clear").handler("", runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
    assert.equal(runtime.renderWorkflow(80), undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);

    await runtime.emit("session_compact", { reason: "manual", willRetry: false });
    await runtime.emit("session_shutdown", { reason: "quit" });
    const resumed = harness(cwd, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "resume" });
    assert.equal(resumed.latest("workflow-runtime").ticketId, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").ticket, undefined);
    await resumed.tools.get("set_session_name").execute("name", { name: "After reload" });
    await resumed.commands.get("wf-ticket").handler("other-001", resumed.ctx);
    await assert.rejects(resumed.tools.get("set_session_name").execute("name", { name: "Blocked" }), /other-001.*ticket title/i);
    await resumed.commands.get("wf-clear").handler("", resumed.ctx);
    assert.equal(resumed.latest("workflow-runtime").ticketId, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").ticket, undefined);
    await resumed.tools.get("set_session_name").execute("name", { name: "Full reset rename" });
    assert.deepEqual(await readFile(join(cwd, "agent-work/features.yaml")), ticketBytes);
    assert.deepEqual(await readFile(join(cwd, "agent-work/plans/meta-001.md")), planBytes);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("set_workflow_activity publishes review items as the lens list until unlink", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    const activity = runtime.tools.get("set_workflow_activity");
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await activity.execute("activity", { activityId: "fixing-review-findings", items: [{ text: "Stale cursor", state: "active" }, { text: "Dropped history", state: "open" }] }, undefined, undefined, runtime.ctx);
    assert.deepEqual(runtime.latest("workflow-runtime").lens.list, {
      label: "FOUND", items: [{ state: "active", text: "Stale cursor" }, { state: "pending", text: "Dropped history" }], before: 0, after: 0, progress: { completed: 0, total: 2 },
    });
    assert.equal(runtime.latest("workflow-runtime").lens.doing, "Stale cursor");
    await activity.execute("activity", { activityId: "review-complete", items: [{ text: "Stale cursor", state: "done" }, { text: "Dropped history", state: "deferred" }] }, undefined, undefined, runtime.ctx);
    assert.deepEqual([runtime.latest("workflow-runtime").lens.list.head, runtime.latest("workflow-runtime").lens.list.progress], ["1 deferred", { completed: 2, total: 2 }]);
    const resumed = harness(cwd, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "resume" });
    assert.deepEqual(resumed.latest("workflow-runtime").stepItems, [{ text: "Stale cursor", state: "done" }, { text: "Dropped history", state: "deferred" }]);
    await resumed.commands.get("wf-ticket").handler("clear", resumed.ctx);
    assert.equal(resumed.latest("workflow-runtime").stepItems, undefined);
    assert.equal(resumed.latest("workflow-runtime").lens, undefined);
    await resumed.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await assert.rejects(resumed.tools.get("set_workflow_activity").execute("activity", { activityId: "writing-plan", items: [{ text: "x", state: "open" }] }, undefined, undefined, resumed.ctx), /review and reflect/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("unlink invalidates stale goals, handoffs, and deferred workflow input", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.tools.get("set_session_name").execute("name", { name: "Old Task", goal: "Fix the queue" });
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001", streamingBehavior: "followUp" });
    await runtime.commands.get("wf-clear").handler("", runtime.ctx);
    await runtime.emit("message_start", { message: { role: "user", content: "/skill:review meta-001" } });
    assert.equal(runtime.name, "Old Task");
    assert.equal(runtime.latest("pi-agent-hub-context").progress, undefined);
    assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);

    const selecting = harness(cwd);
    const pendingSelection = selecting.commands.get("wf-ticket").handler("meta-001", selecting.ctx);
    await selecting.commands.get("wf-ticket").handler("clear", selecting.ctx);
    await pendingSelection;
    assert.equal(selecting.latest("workflow-runtime").ticketId, undefined);
    assert.equal(selecting.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(selecting.name, undefined);

    const linked = harness(cwd, [], "Existing");
    await linked.commands.get("wf-ticket").handler("meta-001", linked.ctx);
    await linked.tools.get("hand_off").execute("old-handoff", { kind: "ready", title: "Short title", text: "Old work" }, undefined, undefined, linked.ctx);
    assert.equal(linked.latest("pi-agent-hub-context").attention.text, "Old work");
    await linked.commands.get("wf-ticket").handler("clear", linked.ctx);
    assert.equal(linked.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(linked.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("clearing during a final plan read cannot restore progress or continue Focus", async () => {
  const cwd = await project();
  try {
    for (const command of ["wf-clear", "wf-ticket"]) {
      const runtime = harness(cwd);
      await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
      await runtime.tools.get("start_focus").execute("focus", {}, undefined, undefined, runtime.ctx);
      const ending = runtime.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", content: "Old task finished." }] });
      await runtime.commands.get(command).handler(command === "wf-ticket" ? "clear" : "", runtime.ctx);
      await ending;
      await settle();
      assert.equal(runtime.latest("workflow-runtime").lens?.progress, undefined);
      assert.equal(runtime.latest("workflow-runtime").execution, undefined);
      assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
      assert.equal(runtime.operations.filter((operation) => operation.kind === "send-message" || operation.kind === "send-user").length, 0);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a delayed binding read cannot publish after workflow clear", async () => {
  const cwd = await project();
  let resolveBinding;
  const readBinding = () => new Promise((resolve) => { resolveBinding = resolve; });
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "stale-record", producer: "rules", revision: 2, updatedAt: 2, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  try {
    const runtime = harness(cwd, [
      { type: "custom", customType: "workflow-runtime", data: { activeStep: "execute", ticketId: "meta-001", worktreeRecord: recordPath } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 2, ticket: { id: "meta-001" }, worktree: snapshot } },
    ], "Metadata redesign", readBinding);
    const starting = runtime.emit("session_start", { reason: "resume" });
    await settle();
    await runtime.commands.get("wf-clear").handler("", runtime.ctx);
    const cleared = runtime.branch.length;
    resolveBinding({ recordPath, recordId: "stale-record", ticket: "meta-001", authoredRoot: cwd, snapshot });
    await starting;
    assert.equal(runtime.branch.length, cleared);
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, undefined);
    assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
    assert.equal(runtime.planWidget, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.cleared, true);
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.repositories, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a resume mid-plan reads the plan file and publishes once, only on a change", async () => {
  const cwd = await project();
  const entries = (runtime) => runtime.branch.filter((entry) => entry.customType === "workflow-runtime").length;
  const node = (completed, total) => [{ label: "Foundation", state: completed === total ? "done" : "active", progress: { completed, total } }];
  try {
    const live = harness(cwd, [], "Metadata redesign");
    await live.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.deepEqual(live.latest("workflow-runtime").lens.stages, node(0, 1));
    const saved = live.branch;
    for (const reason of ["startup", "resume", "reload"]) {
      // An unchanged resume appends nothing, but the footer line, the drawer and later publishes carry the plan.
      const resumed = harness(cwd, saved, "Metadata redesign");
      await resumed.emit("session_start", { reason });
      assert.equal(entries(resumed), entries(live), reason);
      assert.match(resumed.planWidget, /Phase 1\/1 · Foundation/, reason);
      assert.match(resumed.planWidget, /0\/1 tasks · Next: Add contract/, reason);
      await resumed.commands.get("wf-todos").handler("", resumed.ctx);
      assert.equal(resumed.operations.at(-1).kind, "custom", reason);
      await resumed.tools.get("start_focus").execute("focus", {}, undefined, undefined, resumed.ctx);

      // A resume that stops Focus publishes one entry with the plan's nodes.
      const stopped = harness(cwd, resumed.branch, "Metadata redesign");
      await stopped.emit("session_start", { reason });
      assert.equal(entries(stopped), entries(resumed) + 1, reason);
      assert.equal(stopped.latest("workflow-runtime").execution, undefined, reason);
      assert.deepEqual(stopped.latest("workflow-runtime").lens.stages, node(0, 1), reason);
      assert.ok(stopped.operations.some((item) => item.kind === "notify" && /Focus mode stopped/.test(item.message)), reason);

      // An entry from before the current definition is normalized once, with the plan's nodes.
      const { steps: _steps, ...old } = live.latest("workflow-runtime");
      const normalized = harness(cwd, [{ type: "custom", customType: "workflow-runtime", data: old }], "Metadata redesign");
      await normalized.emit("session_start", { reason });
      assert.equal(entries(normalized), 2, reason);
      assert.equal(normalized.latest("workflow-runtime").steps.length, 5, reason);
      assert.deepEqual(normalized.latest("workflow-runtime").lens.stages, node(0, 1), reason);
    }

    // An older entry's stored plan never outranks the plan file.
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n- [ ] Add tests\n");
    const older = { ...live.latest("workflow-runtime"), plan: { tasks: { completed: 0, total: 1 }, nextStep: "Add contract" } };
    for (const reason of ["startup", "resume", "reload"]) {
      const resumed = harness(cwd, [{ type: "custom", customType: "workflow-runtime", data: older }], "Metadata redesign");
      await resumed.emit("session_start", { reason });
      assert.equal(entries(resumed), 2, reason);
      assert.deepEqual(resumed.latest("workflow-runtime").lens.stages, node(1, 2), reason);
      assert.match(resumed.planWidget, /1\/2 tasks · Next: Add tests/, reason);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("events during the resume plan read neither suppress nor duplicate its publish", async () => {
  const cwd = await project();
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "r", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  const entries = (runtime) => runtime.branch.filter((entry) => entry.customType === "workflow-runtime").length;
  try {
    const live = harness(cwd, [], "Metadata redesign");
    await live.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001" }, undefined, undefined, live.ctx);
    await live.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await live.tools.get("start_focus").execute("focus", {}, undefined, undefined, live.ctx);
    const saved = [...live.branch.filter((entry) => entry.customType !== "workflow-runtime"), { type: "custom", customType: "workflow-runtime", data: { ...live.latest("workflow-runtime"), worktreeRecord: recordPath } }];
    for (const event of ["input", "agent_end"]) {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const readBinding = async () => { await gate; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; };
      const resumed = harness(cwd, saved, "Metadata redesign", readBinding);
      const starting = resumed.emit("session_start", { reason: "resume" });
      await settle();
      const during = event === "input"
        ? resumed.emit("input", { source: "interactive", text: "Keep going." })
        : resumed.emit("agent_end", { messages: [] });
      release();
      await Promise.all([starting, during]);
      // The stopped Focus is published exactly once, with the plan's nodes.
      assert.equal(entries(resumed), 2, event);
      assert.equal(resumed.latest("workflow-runtime").execution, undefined, event);
      assert.deepEqual(resumed.latest("workflow-runtime").lens.progress, { completed: 0, total: 1, unit: "tasks" }, event);
      assert.ok(resumed.operations.some((item) => item.kind === "notify" && /Focus mode stopped/.test(item.message)), event);
    }

    // Focus restarted during the read is not reported as stopped.
    let reopen;
    const held = new Promise((resolve) => { reopen = resolve; });
    const restarted = harness(cwd, saved, "Metadata redesign", async () => { await held; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; });
    const restarting = restarted.emit("session_start", { reason: "resume" });
    await settle();
    await restarted.tools.get("start_focus").execute("focus", {}, undefined, undefined, restarted.ctx);
    reopen();
    await restarting;
    assert.equal(restarted.latest("workflow-runtime").execution.mode, "focus");
    assert.ok(!restarted.operations.some((item) => item.kind === "notify" && /Focus mode stopped/.test(item.message)));

    // A session that ends during the read writes nothing more.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const ended = harness(cwd, saved, "Metadata redesign", async () => { await gate; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; });
    const starting = ended.emit("session_start", { reason: "resume" });
    await settle();
    await ended.emit("session_shutdown", { reason: "quit" });
    const operations = ended.operations.length;
    release();
    await starting;
    assert.equal(ended.operations.length, operations);
    assert.equal(entries(ended), 1);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("input during the resume plan read keeps an unchanged Review's acceptance gate", async () => {
  const cwd = await project();
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "r", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  try {
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n## Acceptance Criteria\n- [ ] Contract holds\n");
    const live = harness(cwd, [], "Metadata redesign", async () => ({ recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }));
    await live.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, live.ctx);
    await live.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await live.tools.get("set_workflow_activity").execute("accept", { activityId: "checking-acceptance" }, undefined, undefined, live.ctx);
    assert.equal(live.latest("workflow-runtime").lens.list.label, "ACCEPT");
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const resumed = harness(cwd, live.branch, "Metadata redesign", async () => { await gate; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; });
    const count = resumed.branch.filter((entry) => entry.customType === "workflow-runtime").length;
    const starting = resumed.emit("session_start", { reason: "resume" });
    await settle();
    const during = resumed.emit("input", { source: "interactive", text: "Keep going." });
    release();
    await Promise.all([starting, during]);
    assert.equal(resumed.branch.filter((entry) => entry.customType === "workflow-runtime").length, count);
    assert.equal(resumed.latest("workflow-runtime").lens.list.label, "ACCEPT");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a branch change during the resume plan read publishes nothing to the new branch", async () => {
  const cwd = await project();
  try {
    const live = harness(cwd, [], "Metadata redesign");
    await live.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await live.tools.get("start_focus").execute("focus", {}, undefined, undefined, live.ctx);
    const resumed = harness(cwd, live.branch, "Metadata redesign");
    const starting = resumed.emit("session_start", { reason: "resume" });
    // Navigating the tree to a sibling keeps the shared history but not the leaf the restore started from.
    const shared = resumed.branch.slice(0, -1);
    resumed.branch.splice(0, resumed.branch.length, ...shared, { type: "custom", customType: "workflow-runtime", data: { activeStep: "plan-md" } });
    await starting;
    assert.equal(resumed.branch.length, shared.length + 1);
    assert.equal(resumed.latest("workflow-runtime").activeStep, "plan-md");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a step publish during the resume plan read is completed once the plan is read", async () => {
  const cwd = await project();
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "r", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  try {
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n## Acceptance Criteria\n- [ ] Contract holds\n");
    const saved = [{ type: "custom", customType: "workflow-runtime", data: { activeStep: "review", ticketId: "meta-001", worktreeRecord: recordPath, activity: { id: "reviewing-implementation", label: "Reviewing changes" } } }];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const resumed = harness(cwd, saved, "Metadata redesign", async () => { await gate; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; });
    const starting = resumed.emit("session_start", { reason: "resume" });
    await settle();
    await resumed.tools.get("set_workflow_activity").execute("accept", { activityId: "checking-acceptance" }, undefined, undefined, resumed.ctx);
    assert.equal(resumed.latest("workflow-runtime").lens.list, undefined);
    release();
    await starting;
    assert.equal(resumed.latest("workflow-runtime").lens.list.label, "ACCEPT");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a plan change that leaves the entry unchanged updates only the footer", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    assert.match(runtime.planWidget, /0\/1 tasks/);
    const count = runtime.branch.length;
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n");
    await runtime.emit("tool_execution_end", { toolName: "edit", toolCallId: "edit" });
    assert.match(runtime.planWidget, /1\/1 tasks/);
    assert.equal(runtime.branch.length, count);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a resumed Review whose plan file is gone drops its acceptance gate in one entry", async () => {
  const cwd = await project();
  const plan = join(cwd, "agent-work/plans/meta-001.md");
  const entries = (runtime) => runtime.branch.filter((entry) => entry.customType === "workflow-runtime").length;
  try {
    await writeFile(plan, "### Phase 1: Foundation\n- [x] Add contract\n## Acceptance Criteria\n- [ ] Contract holds\n");
    const live = harness(cwd, [], "Metadata redesign");
    await live.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await live.tools.get("set_workflow_activity").execute("accept", { activityId: "checking-acceptance" }, undefined, undefined, live.ctx);
    assert.equal(live.latest("workflow-runtime").lens.list.label, "ACCEPT");
    assert.equal(live.latest("workflow-runtime").lens.stages.at(-1).gate, true);
    await rm(plan);
    for (const reason of ["startup", "resume", "reload"]) {
      const resumed = harness(cwd, live.branch, "Metadata redesign");
      await resumed.emit("session_start", { reason });
      assert.equal(entries(resumed), entries(live) + 1, reason);
      const lens = resumed.latest("workflow-runtime").lens;
      assert.equal(lens.list, undefined, reason);
      assert.deepEqual(lens.stages.map((stage) => stage.label), ["audit", "fix"], reason);
      assert.equal(resumed.planWidget, undefined, reason);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("delayed command and tool binding validation cannot override a clear", async () => {
  const cwd = await project();
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "validated-record", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  try {
    for (const entryPoint of ["command", "tool"]) {
      let resolveBinding;
      const readBinding = () => new Promise((resolve) => { resolveBinding = resolve; });
      const runtime = harness(cwd, [], undefined, readBinding);
      const pending = entryPoint === "command"
        ? runtime.commands.get("wf-ticket").handler(`meta-001 ${recordPath}`, runtime.ctx)
        : runtime.tools.get("set_workflow_ticket").execute("ticket", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
      await settle();
      await runtime.commands.get("wf-clear").handler("", runtime.ctx);
      resolveBinding({ recordPath, recordId: "validated-record", ticket: "meta-001", authoredRoot: cwd, snapshot });
      if (entryPoint === "tool") await assert.rejects(pending, /changed while.*validat/i);
      else await pending;
      assert.equal(runtime.latest("workflow-runtime").worktreeRecord, undefined);
      assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("explicit worktree binding owns ticket and plan refresh across resume", async () => {
  const source = await project();
  const bound = await project();
  const records = await mkdtemp(join(tmpdir(), "rules-record-"));
  const recordPath = join(records, "worktree.json");
  try {
    await writeFile(join(source, "agent-work/plans/meta-001.md"), "### Phase 1: Source\n- [ ] old\n");
    await writeFile(join(bound, "agent-work/plans/meta-001.md"), "### Phase 1: Bound\n- [x] one\n- [x] two\n");
    const record = {
      version: 1, id: "task-record", revision: 1, owner: "rules", ticket: "meta-001", recordPath,
      primaryRepository: "app", authoredRoot: bound, state: "active", updatedAt: new Date().toISOString(),
      repositories: [{ label: "app", source, worktree: bound, branch: "task", role: "primary", state: "active" }],
    };
    await writeFile(recordPath, JSON.stringify(record));
    const runtime = harness(source);
    await runtime.tools.get("set_workflow_ticket").execute("ticket", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.deepEqual(runtime.latest("workflow-runtime").lens.progress, { completed: 2, total: 2, unit: "tasks" });
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, recordPath);
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.recordId, "task-record");

    await mkdir(join(bound, "agent-work/history"), { recursive: true });
    await writeFile(join(bound, "agent-work/history/meta-001.md"), "### Phase 1: Archived\n- [x] one\n- [x] two\n- [x] three\n");
    const yaml = await readFile(join(bound, "agent-work/features.yaml"), "utf8");
    await writeFile(join(bound, "agent-work/features.yaml"), yaml.replace("agent-work/plans/meta-001.md", "agent-work/history/meta-001.md"));
    await rm(join(bound, "agent-work/plans/meta-001.md"));
    await runtime.emit("tool_execution_end", { toolName: "edit" });
    assert.deepEqual(runtime.latest("workflow-runtime").lens.progress, { completed: 3, total: 3, unit: "tasks" });

    const resumed = harness(source, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "resume" });
    assert.equal(resumed.latest("workflow-runtime").worktreeRecord, recordPath);
    assert.deepEqual(resumed.latest("workflow-runtime").lens.progress, { completed: 3, total: 3, unit: "tasks" });

    const archivedPlan = join(bound, "agent-work/history/meta-001.md");
    await rm(archivedPlan);
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("workflow-runtime").lens.progress, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 2);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.repositories[0].state, "check-needed");

    await writeFile(archivedPlan, "### Phase 1: Archived\n- [x] one\n- [x] two\n- [x] three\n");
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 3);
    assert.deepEqual(resumed.latest("workflow-runtime").lens.progress, { completed: 3, total: 3, unit: "tasks" });

    const featuresPath = join(bound, "agent-work/features.yaml");
    const archivedYaml = await readFile(featuresPath, "utf8");
    await rm(featuresPath);
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("workflow-runtime").lens.progress, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 4);
    assert.match(resumed.latest("pi-agent-hub-context").worktree.repositories[0].issue, /ticket/);
    await writeFile(featuresPath, archivedYaml);
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 5);

    await rm(recordPath);
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("workflow-runtime").lens.progress, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 6);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.repositories[0].state, "check-needed");

    await writeFile(recordPath, JSON.stringify(record));
    await resumed.emit("tool_execution_end", { toolName: "edit" });
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 7);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.repositories[0].state, "active");
    await resumed.commands.get("wf-clear").handler("", resumed.ctx);
    assert.equal(resumed.latest("workflow-runtime").worktreeRecord, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.cleared, true);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.producer, "rules");
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.revision, 8);
    assert.ok(record.revision < resumed.latest("pi-agent-hub-context").worktree.revision);
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(bound, { recursive: true, force: true });
    await rm(records, { recursive: true, force: true });
  }
});

test("ticket context precedes native name, ordinary turns stay stable, and plan refreshes", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.emit("session_start", { reason: "new" });
    await runtime.commands.get("wf-ticket").handler("meta-001", runtime.ctx);
    const contextIndex = runtime.operations.findIndex((item) => item.kind === "append" && item.customType === "pi-agent-hub-context");
    const nameIndex = runtime.operations.findIndex((item) => item.kind === "name");
    assert.ok(contextIndex >= 0 && nameIndex > contextIndex);
    assert.equal(runtime.name, "Metadata redesign");
    assert.deepEqual(runtime.latest("pi-agent-hub-context").ticket, { id: "meta-001", subtitle: "Simplify cross package session context", description: "User can rely on one context." });

    const names = runtime.operations.filter((item) => item.kind === "name").length;
    await runtime.emit("input", { source: "interactive", text: "Please inspect the next file." });
    assert.equal(runtime.operations.filter((item) => item.kind === "name").length, names);

    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.deepEqual(runtime.latest("workflow-runtime").lens.progress, { completed: 0, total: 1, unit: "tasks" });
    await writeFile(join(cwd, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n- [ ] Add tests\n");
    await runtime.emit("tool_execution_end", { toolName: "edit" });
    assert.deepEqual(runtime.latest("workflow-runtime").lens, {
      doing: "Add tests",
      stages: [{ label: "Foundation", state: "active", progress: { completed: 1, total: 2 } }],
      progress: { completed: 1, total: 2, unit: "tasks" },
      list: { label: "TASKS", items: [{ state: "done", text: "Add contract" }, { state: "active", text: "Add tests" }], before: 0, after: 0, progress: { completed: 1, total: 2 } },
    });
    assert.ok(runtime.ctx.ui && runtime.renderWorkflow(80));
    await runtime.commands.get("wf-todos").handler("", runtime.ctx);
    assert.equal(runtime.operations.at(-1).kind, "custom");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a reload never republishes a stored lens after completion or unlinking", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    assert.equal(runtime.latest("workflow-runtime").lens.doing, "Archiving plan");
    await runtime.tools.get("complete_workflow").execute("done", {}, undefined, undefined, runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").lens.doing, undefined);

    const stale = { doing: "Stale work", progress: { completed: 1, total: 2 } };
    for (const data of [
      { activeStep: "commit", currentStepComplete: true, activity: { id: "commit-complete", label: "Commit complete" }, lens: stale },
      { activeStep: "execute", lens: stale },
    ]) {
      // No steps forces a normalizing publish of the restored state on reload.
      const reloaded = harness(cwd, [{ type: "custom", customType: "workflow-runtime", data }]);
      await reloaded.emit("session_start", { reason: "reload" });
      assert.equal(reloaded.branch.filter((entry) => entry.customType === "workflow-runtime").length, 2);
      // A completed Commit recomputes its closeout lens from state; the stored lens never returns.
      assert.equal(reloaded.latest("workflow-runtime").lens?.doing, data.activeStep === "commit" ? undefined : "Implementing");
      assert.equal(reloaded.latest("workflow-runtime").lens?.progress, undefined);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ticket names reject exact-name overrides and survive stage changes and refresh", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.tools.get("set_workflow_ticket").execute("ticket", { ticketId: "meta-001" }, undefined, undefined, runtime.ctx);
    await assert.rejects(runtime.tools.get("set_session_name").execute("name", { name: "Reviewing the implementation" }), /meta-001.*ticket title/i);
    assert.equal(runtime.name, "Metadata redesign");
    await runtime.tools.get("set_session_name").execute("name", { name: "Metadata redesign" });
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "review");
    assert.equal(runtime.name, "Metadata redesign");
    await runtime.commands.get("session-name-refresh").handler("", runtime.ctx);
    assert.equal(runtime.name, "Metadata redesign");
    assert.equal(runtime.operations.at(-1).message, 'Session renamed to “Metadata redesign” from meta-001.');
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("native and external rename events restore the linked title without repeated writes", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.commands.get("wf-ticket").handler("meta-001", runtime.ctx);
    const context = runtime.latest("pi-agent-hub-context");
    runtime.externalName("A different topic");
    await runtime.emit("session_info_changed", { name: "A different topic" });
    assert.equal(runtime.name, "Metadata redesign");
    const writes = runtime.operations.filter((operation) => operation.kind === "name").length;
    await runtime.emit("session_info_changed", { name: "Metadata redesign" });
    assert.equal(runtime.operations.filter((operation) => operation.kind === "name").length, writes);
    assert.deepEqual(runtime.latest("pi-agent-hub-context"), context);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("resume restores the ticket title even if a prior session renamed it", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [{ type: "custom", customType: "workflow-runtime", data: { activeStep: "execute", ticketId: "meta-001" } }], "Temporary stage name");
    await runtime.emit("session_start", { reason: "resume" });
    assert.equal(runtime.name, "Metadata redesign");
    await assert.rejects(runtime.tools.get("set_session_name").execute("name", { name: "Another stage" }), /ticket title/i);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("fork releases the child name and keeps the original ticket name protected", async () => {
  const cwd = await project();
  try {
    const original = harness(cwd);
    await original.commands.get("wf-ticket").handler("meta-001", original.ctx);
    const fork = harness(cwd, original.branch, original.name);
    await fork.emit("session_start", { reason: "fork" });
    assert.equal(fork.latest("pi-agent-hub-context").ticket, undefined);
    await fork.tools.get("set_session_name").execute("name", { name: "Side discussion" });
    assert.equal(fork.name, "Side discussion");
    fork.externalName("Manual discussion name");
    await fork.emit("session_info_changed", { name: "Manual discussion name" });
    assert.equal(fork.name, "Manual discussion name");
    fork.branch.push({ type: "message", message: { role: "user", content: "Discuss another approach" } });
    await fork.commands.get("session-name-refresh").handler("", fork.ctx);
    assert.equal(fork.name, "Manual discussion name");
    assert.equal(original.name, "Metadata redesign");
    await assert.rejects(original.tools.get("set_session_name").execute("name", { name: "Child name" }), /ticket title/i);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("command, tool, and skill ticket switches clear old progress before publication", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.ok(runtime.latest("workflow-runtime").lens.progress);

    let start = runtime.branch.length;
    await runtime.commands.get("wf-ticket").handler("other-001", runtime.ctx);
    let switched = runtime.branch.slice(start).filter((entry) => entry.customType === "workflow-runtime" && entry.data.ticketId === "other-001");
    assert.ok(switched.length > 0);
    assert.ok(switched.every((entry) => entry.data.lens.progress === undefined));

    start = runtime.branch.length;
    await runtime.tools.get("set_workflow_ticket").execute("switch", { ticketId: "meta-001" }, undefined, undefined, runtime.ctx);
    switched = runtime.branch.slice(start).filter((entry) => entry.customType === "workflow-runtime" && entry.data.ticketId === "meta-001");
    assert.ok(switched.length > 0);
    assert.equal(switched[0].data.lens.progress, undefined);

    start = runtime.branch.length;
    await runtime.emit("input", { source: "interactive", text: "/skill:review other-001" });
    switched = runtime.branch.slice(start).filter((entry) => entry.customType === "workflow-runtime" && entry.data.ticketId === "other-001");
    assert.ok(switched.length > 0);
    assert.equal(runtime.planWidget, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

async function boundProject() {
  const cwd = await project();
  const worktree = await project();
  const recordPath = join(worktree, "record.json");
  await writeFile(join(worktree, "agent-work/plans/meta-001.md"), "### Phase 1: Bound\n- [ ] Bound task\n");
  const snapshot = { version: 1, recordId: "r", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: worktree, branch: "task", role: "primary", state: "active" },
  ] };
  const readBinding = async (path, ticket) => path === recordPath && ticket === "meta-001" ? { recordPath, recordId: "r", ticket, authoredRoot: worktree, snapshot } : undefined;
  return { cwd, worktree, recordPath, readBinding };
}

test("focus keeps a bound Execute session's binding and plan nodes until the ticket is cleared", async () => {
  const { cwd, worktree, recordPath, readBinding } = await boundProject();
  try {
    const runtime = harness(cwd, [], "Metadata redesign", readBinding);
    await runtime.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    const bound = [{ label: "Bound", state: "active", progress: { completed: 0, total: 1 } }];
    assert.deepEqual(runtime.latest("workflow-runtime").lens.stages, bound);

    await runtime.tools.get("start_focus").execute("focus", {}, undefined, undefined, runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, recordPath);
    assert.deepEqual(runtime.latest("workflow-runtime").lens.stages, bound);

    await runtime.tools.get("end_focus").execute("end", { outcome: "completed", summary: "Done." }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:focus meta-001" });
    assert.ok(runtime.latest("workflow-runtime").execution);
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, recordPath);
    assert.deepEqual(runtime.latest("workflow-runtime").lens.stages, bound);

    await runtime.commands.get("wf-ticket").handler("clear", runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.cleared, true);
    const resumed = harness(cwd, runtime.branch, runtime.name, readBinding);
    await resumed.emit("session_start", { reason: "resume" });
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.cleared, true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(worktree, { recursive: true, force: true });
  }
});

test("focus ticket switches refresh canonical context, name, and plan", async () => {
  const { cwd, worktree, recordPath, readBinding } = await boundProject();
  try {
    await writeFile(join(cwd, "agent-work/features.yaml"), `${await readFile(join(cwd, "agent-work/features.yaml"), "utf8")}  plan_file: agent-work/plans/other-001.md\n`);
    await writeFile(join(cwd, "agent-work/plans/other-001.md"), "### Phase 1: Other\n- [ ] Other task\n");
    const runtime = harness(cwd, [], "Metadata redesign", readBinding);
    await runtime.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.ok(runtime.latest("workflow-runtime").lens.progress);

    await runtime.emit("input", { source: "interactive", text: "/skill:focus other-001" });
    assert.match(runtime.renderWorkflow(80), /^✓ Plan ─ [◇◆] Focus ─ · Review ─ · Reflect ─ · Commit/);
    assert.equal(runtime.latest("workflow-runtime").ticketId, "other-001");
    assert.equal(runtime.latest("workflow-runtime").worktreeRecord, undefined);
    assert.deepEqual(runtime.latest("workflow-runtime").lens.stages.map((stage) => stage.label), ["Other"]);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket.id, "other-001");
    assert.equal(runtime.name, "Other ticket");
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(worktree, { recursive: true, force: true });
  }
});

test("ticket switches cannot reopen a stale todo drawer", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    const opening = runtime.commands.get("wf-todos").handler("", runtime.ctx);
    await runtime.commands.get("wf-ticket").handler("other-001", runtime.ctx);
    await opening;
    assert.equal(runtime.operations.some((item) => item.kind === "custom"), false);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("resume preserves attention until new work clears it", async () => {
  const cwd = await project();
  try {
    const branch = [
      { type: "custom", customType: "workflow-runtime", data: { activeStep: "review", ticketId: "meta-001", steps: [
        { id: "plan-md", short: "PL", label: "Plan" }, { id: "execute", short: "EX", label: "Execute" }, { id: "review", short: "RV", label: "Review" }, { id: "reflect", short: "RF", label: "Reflect" }, { id: "commit", short: "CM", label: "Commit" },
      ] } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 10, ticket: { id: "meta-001", subtitle: "Simplify cross package session context", description: "User can rely on one context." }, attention: { kind: "ready", text: "Review the implementation" } } },
    ];
    const runtime = harness(cwd, branch, "Metadata redesign");
    await runtime.emit("session_start", { reason: "resume" });
    assert.deepEqual(runtime.latest("pi-agent-hub-context").attention, { kind: "ready", text: "Review the implementation" });
    await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket.id, "meta-001");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ticket replacement and refresh cannot revive prior attention", async () => {
  const cwd = await project();
  try {
    const branch = [
      { type: "custom", customType: "workflow-runtime", data: { activeStep: "review", ticketId: "meta-001", steps: [
        { id: "plan-md", short: "PL", label: "Plan" }, { id: "execute", short: "EX", label: "Execute" }, { id: "review", short: "RV", label: "Review" }, { id: "reflect", short: "RF", label: "Reflect" }, { id: "commit", short: "CM", label: "Commit" },
      ] } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 10, ticket: { id: "meta-001" }, attention: { kind: "ready", text: "Review the old ticket" } } },
    ];
    const runtime = harness(cwd, branch, "Metadata redesign");
    await runtime.emit("session_start", { reason: "resume" });
    await runtime.commands.get("wf-ticket").handler("other-001", runtime.ctx);
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    await runtime.commands.get("session-name-refresh").handler("", runtime.ctx);
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a malformed newest context does not revive older attention", async () => {
  const cwd = await project();
  try {
    const branch = [
      { type: "custom", customType: "workflow-runtime", data: { activeStep: "review", ticketId: "meta-001", steps: [
        { id: "plan-md", short: "PL", label: "Plan" }, { id: "execute", short: "EX", label: "Execute" }, { id: "review", short: "RV", label: "Review" }, { id: "reflect", short: "RF", label: "Reflect" }, { id: "commit", short: "CM", label: "Commit" },
      ] } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 10, ticket: { id: "meta-001" }, attention: { kind: "blocked", text: "Resolve the stale blocker" } } },
      { type: "custom", customType: "pi-agent-hub-context", data: { version: 2, updatedAt: 11, attention: { kind: "blocked", text: "Malformed newest snapshot" } } },
    ];
    const runtime = harness(cwd, branch, "Metadata redesign");
    await runtime.emit("session_start", { reason: "resume" });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    const contextsBeforeStart = runtime.branch.filter((entry) => entry.customType === "pi-agent-hub-context").length;
    await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.equal(runtime.branch.filter((entry) => entry.customType === "pi-agent-hub-context").length, contextsBeforeStart);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ticket title edits replace the ID on refresh without a model call", async () => {
  const cwd = await project();
  try {
    await writeFile(join(cwd, "agent-work/features.yaml"), "- id: legacy-001\n  subtitle: Keep the task name stable\n");
    const runtime = harness(cwd);
    await runtime.commands.get("wf-ticket").handler("legacy-001", runtime.ctx);
    assert.equal(runtime.name, "legacy-001");
    await writeFile(join(cwd, "agent-work/features.yaml"), "- id: legacy-001\n  title: Authored Legacy Work\n");
    await runtime.commands.get("session-name-refresh").handler("", runtime.ctx);
    assert.equal(runtime.name, "Authored Legacy Work");
    assert.equal(runtime.operations.at(-1).message, 'Session renamed to “Authored Legacy Work” from legacy-001.');
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("session-name-refresh works without arguments", async () => {
  const cwd = await project();
  try {
    await writeFile(join(cwd, "agent-work/features.yaml"), "- id: named-001\n  title: Authored Name\n");
    const runtime = harness(cwd);
    await runtime.commands.get("wf-ticket").handler("named-001", runtime.ctx);
    assert.equal(runtime.commands.has("session-name"), false);
    await runtime.commands.get("session-name-refresh").handler("", runtime.ctx);
    assert.equal(runtime.name, "Authored Name");
    assert.equal(runtime.operations.at(-1).message, 'Session renamed to “Authored Name” from named-001.');
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("structured question starts publish bounded attention and matching completion clears it", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Existing");
    const first = {
      toolCallId: "provider-call-one",
      toolName: "ask_user_question",
      args: { questions: [{ question: "Which rollout should we use?", options: [{ label: "Do not publish this" }] }] },
    };
    await runtime.emit("tool_execution_start", first);
    const firstAttention = runtime.latest("pi-agent-hub-context").attention;
    assert.equal(firstAttention.kind, "question");
    assert.equal(firstAttention.text, "Which rollout should we use?");
    assert.equal(firstAttention.requestId.length, 64);
    assert.equal(JSON.stringify(firstAttention).includes("Do not publish this"), false);

    const contexts = runtime.branch.filter((entry) => entry.customType === "pi-agent-hub-context").length;
    await runtime.emit("tool_execution_start", { toolCallId: "invalid", toolName: "ask_user_question", args: { questions: [] } });
    await runtime.emit("tool_execution_start", { toolCallId: "missing", toolName: "ask_user_question" });
    assert.equal(runtime.branch.filter((entry) => entry.customType === "pi-agent-hub-context").length, contexts);

    await runtime.emit("tool_execution_start", {
      toolCallId: "provider-call-two",
      toolName: "ask_user_question",
      args: { questions: [{ question: "Choose a replacement?" }, { question: "And timing?" }] },
    });
    const secondAttention = runtime.latest("pi-agent-hub-context").attention;
    assert.equal(secondAttention.text, "Choose a replacement? (+1 more)");
    assert.notEqual(secondAttention.requestId, firstAttention.requestId);

    await runtime.emit("tool_execution_end", { toolCallId: first.toolCallId, toolName: "ask_user_question", isError: false });
    assert.deepEqual(runtime.latest("pi-agent-hub-context").attention, secondAttention);
    await runtime.emit("tool_execution_end", { toolCallId: "provider-call-two", toolName: "ask_user_question", isError: true });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("Plan question starts retain clarification activity and question attention", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await runtime.emit("tool_execution_start", {
      toolCallId: "plan-question",
      toolName: "ask_user_question",
      args: { questions: [{ question: "Confirm the scope?" }] },
    });
    assert.equal(runtime.latest("workflow-runtime").activity.id, "clarifying-requirements");
    assert.deepEqual(runtime.latest("pi-agent-hub-context").attention.kind, "question");
    await runtime.emit("tool_execution_end", { toolCallId: "plan-question", toolName: "ask_user_question", isError: false });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an answered Plan question returns to the activity before it", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const current = () => runtime.latest("workflow-runtime");
    const publish = (activityId) => runtime.tools.get("set_workflow_activity").execute("a", { activityId }, undefined, undefined, runtime.ctx);
    const ask = (id) => runtime.emit("tool_execution_start", { toolCallId: id, toolName: "ask_user_question", args: { questions: [{ question: "Scope?" }] } });
    const answer = (id, isError = false) => runtime.emit("tool_execution_end", { toolCallId: id, toolName: "ask_user_question", isError });
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await publish("writing-plan");
    for (const isError of [false, true]) {
      await ask("q1");
      assert.equal(current().activity.id, "clarifying-requirements");
      await answer("q1", isError);
      assert.equal(current().activity.id, "writing-plan");
    }

    // An activity published while the question was open stays.
    await ask("q2");
    await publish("updating-plan");
    await answer("q2");
    assert.equal(current().activity.id, "updating-plan");

    // A finished plan is finished again after the answer.
    await publish("plan-ready");
    await ask("q3");
    assert.equal(current().currentStepComplete, undefined);
    await answer("q3");
    assert.deepEqual([current().activity.id, current().currentStepComplete], ["plan-ready", true]);

    // So does clarification the agent published itself, and a later question starts from what was published last.
    await ask("q5");
    await publish("clarifying-requirements");
    await answer("q5");
    assert.deepEqual([current().activity.id, current().currentStepComplete], ["clarifying-requirements", undefined]);
    await publish("plan-ready");
    await ask("q6");
    await publish("writing-plan");
    await ask("q7");
    await answer("q7");
    assert.deepEqual([current().activity.id, current().currentStepComplete], ["writing-plan", undefined]);

    // A question that a reload closed goes back too.
    await publish("writing-plan");
    await ask("q4");
    const reloaded = harness(cwd, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "resume" });
    assert.equal(reloaded.latest("workflow-runtime").activity.id, "writing-plan");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("session start clears only restored request-backed question attention", async () => {
  const cwd = await project();
  try {
    const cases = [
      [{ requestId: "r".repeat(64), kind: "question", text: "Stale questionnaire" }, undefined],
      [{ kind: "question", text: "Historical question" }, { kind: "question", text: "Historical question" }],
      [{ requestId: "b".repeat(64), kind: "blocked", text: "Still blocked" }, { requestId: "b".repeat(64), kind: "blocked", text: "Still blocked" }],
      [{ kind: "ready", text: "Review this" }, { kind: "ready", text: "Review this" }],
    ];
    for (const [attention, expected] of cases) {
      const runtime = harness(cwd, [{
        type: "custom",
        customType: "pi-agent-hub-context",
        data: { version: 1, updatedAt: 10, attention },
      }], "Existing");
      await runtime.emit("session_start", { reason: "resume" });
      assert.deepEqual(runtime.latest("pi-agent-hub-context").attention, expected);
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("tool starts automate only exact plan questions and critic launches", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await runtime.tools.get("set_workflow_activity").execute("write", { activityId: "writing-plan" }, undefined, undefined, runtime.ctx);
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", args: {} });
    assert.equal(runtime.latest("workflow-runtime").activity.id, "clarifying-requirements");
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", args: {} });
    assert.equal(runtime.latest("workflow-runtime").activity.pass, undefined);

    await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", args: { agent: "plan-critic" } });
    assert.equal(runtime.latest("workflow-runtime").activity.id, "reviewing-plan");
    await runtime.tools.get("set_workflow_activity").execute("update", { activityId: "updating-plan" }, undefined, undefined, runtime.ctx);
    await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", args: { agent: "plan-critic" } });
    assert.equal(runtime.latest("workflow-runtime").activity.pass, 2);

    for (const action of ["list", "get", "status", "wait", "send", "cancel", "stop"]) {
      await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", args: { action, agent: "plan-critic" } });
      assert.equal(runtime.latest("workflow-runtime").activity.pass, 2, action);
    }
    await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", args: { agent: "code-critic" } });
    assert.equal(runtime.latest("workflow-runtime").activity.pass, 2);
    await runtime.emit("tool_execution_start", { toolName: "bash", args: { agent: "plan-critic" } });
    assert.equal(runtime.latest("workflow-runtime").activity.pass, 2);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("managed primary cwd owns ticket context and plan reads", async () => {
  const source = await mkdtemp(join(tmpdir(), "rules-source-"));
  const managed = await project();
  const previous = process.env.PI_AGENT_HUB_PRIMARY_CWD;
  try {
    process.env.PI_AGENT_HUB_PRIMARY_CWD = managed;
    const runtime = harness(source);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.equal(runtime.name, "Metadata redesign");
    assert.deepEqual(runtime.latest("pi-agent-hub-context").ticket, {
      id: "meta-001",
      subtitle: "Simplify cross package session context",
      description: "User can rely on one context.",
    });
    assert.deepEqual(runtime.latest("workflow-runtime").lens.progress, { completed: 0, total: 1, unit: "tasks" });
    assert.equal("cwd" in runtime.latest("workflow-runtime"), false);
    assert.equal("cwd" in runtime.latest("pi-agent-hub-context"), false);
  } finally {
    if (previous === undefined) delete process.env.PI_AGENT_HUB_PRIMARY_CWD; else process.env.PI_AGENT_HUB_PRIMARY_CWD = previous;
    await rm(source, { recursive: true, force: true });
    await rm(managed, { recursive: true, force: true });
  }
});

test("queued workflow skills become active only when their user message is delivered", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");

    await runtime.emit("input", {
      source: "interactive",
      text: "/skill:review meta-001",
      streamingBehavior: "followUp",
    });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");
    assert.match(runtime.renderWorkflow(80), /◉ Execute ─ · Review/);

    await runtime.emit("message_start", {
      message: {
        role: "user",
        content: [{ type: "text", text: '<skill name="review" location="/skills/review/SKILL.md">\nReview instructions can mention </skill> syntax.\n</skill>\n\nmeta-001' }],
      },
    });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "review");
    assert.match(runtime.renderWorkflow(80), /✓ Execute ─ ◉ Review/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("queued focus does not affect Execute until delivery", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await runtime.emit("input", {
      source: "interactive",
      text: "/skill:focus meta-001",
      streamingBehavior: "followUp",
    });
    assert.equal(runtime.latest("workflow-runtime").execution, undefined);
    assert.match(runtime.renderWorkflow(80), /◉ Execute ─ · Review/);

    await runtime.emit("message_start", {
      message: {
        role: "user",
        content: [{ type: "text", text: '<skill name="focus" location="/skills/focus/SKILL.md">\nFocus instructions\n</skill>\n\nmeta-001' }],
      },
    });
    assert.equal(runtime.latest("workflow-runtime").execution.mode, "focus");
    assert.match(runtime.renderWorkflow(80), /[◇◆] Focus ─ · Review/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("raw queued workflow skill messages also activate on delivery", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await runtime.emit("input", {
      source: "interactive",
      text: "/skill:review meta-001",
      streamingBehavior: "steer",
    });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");

    await runtime.emit("message_start", {
      message: { role: "user", content: "/skill:review meta-001" },
    });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "review");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("undelivered queued workflow skills do not change later turns", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await runtime.emit("input", {
      source: "interactive",
      text: "/skill:review meta-001",
      streamingBehavior: "followUp",
    });
    await runtime.emit("agent_settled");

    await runtime.emit("message_start", {
      message: {
        role: "user",
        content: [{ type: "text", text: '<skill name="review" location="/skills/review/SKILL.md">\nReview instructions\n</skill>\n\nmeta-001' }],
      },
    });
    assert.equal(runtime.latest("workflow-runtime").activeStep, "execute");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("workflow widget uses positional full and bounded narrow markers", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:review" });
    assert.match(runtime.renderWorkflow(80), /^✓ Plan ─ ✓ Execute ─ ◉ Review ─ · Reflect ─ · Commit$/);
    assert.equal(runtime.renderWorkflow(8), "3/5 ◉ RV");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute" });
    assert.match(runtime.renderWorkflow(80), /^✓ Plan ─ ◉ Execute ─ · Review ─ · Reflect ─ · Commit$/);
    await runtime.emit("input", { source: "interactive", text: "/skill:review" });
    await runtime.tools.get("set_workflow_activity").execute("done", { activityId: "review-complete" }, undefined, undefined, runtime.ctx);
    assert.match(runtime.renderWorkflow(80), /^✓ Plan ─ ✓ Execute ─ ✓ Review ─ · Reflect ─ · Commit$/);
    assert.equal(runtime.renderWorkflow(8), "3/5 ✓ RV");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("agent clear requires completed Commit and releases the ticket name across reload", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const call = (tool, params = {}) => runtime.tools.get(tool).execute(tool, params, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await call("set_workflow_activity", { activityId: "review-complete" });
    await assert.rejects(call("clear_workflow"), /completed Commit/);
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    await assert.rejects(call("clear_workflow"), /completed Commit/);
    await call("complete_workflow");
    await call("set_orchestration", { tickets: [{ id: "other-001", state: "running" }] });
    await assert.rejects(call("clear_workflow"), /orchestration/);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
    await call("set_orchestration", { tickets: [] });
    await call("clear_workflow");
    assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(runtime.name, "Metadata redesign");
    await call("set_session_name", { name: "Sidebar Layout" });
    const resumed = harness(cwd, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "reload" });
    assert.equal(resumed.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(resumed.name, "Sidebar Layout");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("complete workflow retains all-check terminal state until replacement or clear", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    const result = await runtime.tools.get("complete_workflow").execute("done", {}, undefined, undefined, runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").currentStepComplete, true);
    assert.equal(runtime.latest("workflow-runtime").activity.label, "Commit complete");
    assert.match(result.content[0].text, /retained/);
    const advance = runtime.shortcuts.get("ctrl+shift+right");
    await advance.handler(runtime.ctx);
    await advance.handler(runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").activeStep, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket.id, "meta-001");
    await assert.rejects(runtime.tools.get("set_session_name").execute("name", { name: "Still linked" }), /ticket title/i);
    await runtime.commands.get("wf-clear").handler("", runtime.ctx);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("activity passes persist on resume and reset on same-skill reinvocation", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    const activity = runtime.tools.get("set_workflow_activity");
    await activity.execute("1", { activityId: "reviewing-plan" }, undefined, undefined, runtime.ctx);
    const result = await activity.execute("2", { activityId: "reviewing-plan" }, undefined, undefined, runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").activity.pass, 2);
    assert.equal(result.content[0].text, "Workflow activity: Reviewing plan (pass 2).");

    const resumed = harness(cwd, runtime.branch, "Metadata redesign");
    await resumed.emit("session_start", { reason: "resume" });
    assert.equal(resumed.latest("workflow-runtime").activity.pass, 2);
    await resumed.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await resumed.tools.get("set_workflow_activity").execute("4", { activityId: "reviewing-plan" }, undefined, undefined, resumed.ctx);
    assert.equal(resumed.latest("workflow-runtime").activity.pass, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("hand_off publishes explicit handoffs with recommendation, reply and evidence", async () => {
  const cwd = await project();
  try {
    await mkdir(join(cwd, "agent-work/tickets/meta  001"), { recursive: true });
    await writeFile(join(cwd, "agent-work/tickets/meta  001/validation.md"), "ok\n");
    const runtime = harness(cwd, [], "Existing");
    const handOff = runtime.tools.get("hand_off");
    const result = await handOff.execute("call-ready", {
      kind: "ready",
      title: "  Send form\n steers ",
      text: "  Send form   supports Steer ",
      recommendation: "Commit,\n then reload",
      reply: ` Yes,\n commit it. ${"x".repeat(134)} `,
      artifact: "agent-work/tickets/meta  001/validation.md",
    }, undefined, undefined, runtime.ctx);
    const ready = runtime.latest("pi-agent-hub-context").attention;
    assert.deepEqual(ready, {
      requestId: ready.requestId,
      kind: "ready",
      text: "Send form supports Steer",
      title: "Send form steers",
      recommendation: "Commit, then reload",
      reply: `Yes, commit it. ${"x".repeat(134)}`,
      artifact: join(cwd, "agent-work/tickets/meta  001/validation.md"),
    });
    assert.match(ready.requestId, /^[0-9a-f]{64}$/);
    assert.match(result.content[0].text, /final response/i);

    await handOff.execute("call-blocked", { kind: "blocked", title: "Short title", text: "Needs a token", artifact: "https://github.com/o/r/pull/1" }, undefined, undefined, runtime.ctx);
    const blocked = runtime.latest("pi-agent-hub-context").attention;
    assert.equal(blocked.kind, "blocked");
    assert.equal(blocked.artifact, "https://github.com/o/r/pull/1");
    assert.equal(blocked.recommendation, undefined);
    assert.equal("reply" in blocked, false);
    assert.notEqual(blocked.requestId, ready.requestId);

    const resumed = harness(cwd, runtime.branch, "Existing");
    await resumed.emit("session_start", { reason: "resume" });
    assert.deepEqual(resumed.latest("pi-agent-hub-context").attention, blocked);
    await handOff.execute("call-spaces", { kind: "ready", title: "Short title", text: "Done", artifact: "agent-work/tickets/meta  001/validation.md" }, undefined, undefined, runtime.ctx);
    const reloaded = harness(cwd, runtime.branch, "Existing");
    await reloaded.emit("session_start", { reason: "reload" });
    assert.equal(reloaded.latest("pi-agent-hub-context").attention.artifact, join(cwd, "agent-work/tickets/meta  001/validation.md"));

    await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ready hand_off restores a done label the step already reached", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const activity = (id) => runtime.tools.get("set_workflow_activity").execute(id, { activityId: id }, undefined, undefined, runtime.ctx);
    const handOff = (kind) => runtime.tools.get("hand_off").execute(`call-${kind}`, { kind, title: "Handed back", text: "Handed back" }, undefined, undefined, runtime.ctx);
    const question = () => runtime.emit("tool_execution_start", { toolCallId: "q", toolName: "ask_user_question", args: { questions: [{ question: "Ticket?" }] } });
    const current = () => runtime.latest("workflow-runtime");

    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await activity("writing-plan");
    await handOff("ready");
    assert.equal(current().activity.id, "writing-plan");
    assert.equal(current().currentStepComplete, undefined);

    await activity("plan-ready");
    await question();
    assert.equal(current().activity.id, "clarifying-requirements");
    await handOff("blocked");
    assert.equal(current().activity.id, "clarifying-requirements");
    await handOff("ready");
    assert.equal(current().activity.id, "plan-ready");
    assert.equal(current().currentStepComplete, true);

    await runtime.emit("input", { source: "interactive", text: "/skill:review meta-001" });
    await handOff("ready");
    assert.equal(current().activity.id, "reviewing-implementation");
    await activity("review-complete");
    await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", args: { agent: "code-critic" } });
    assert.equal(current().activity.id, "reviewing-implementation");
    await handOff("ready");
    assert.equal(current().activity.id, "review-complete");
    assert.equal(current().currentStepComplete, true);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("hand_off rejects invalid input without publishing", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Existing");
    const handOff = runtime.tools.get("hand_off");
    const cases = [
      [{ kind: "ready", text: "Done" }, /title/i],
      [{ kind: "ready", title: "   ", text: "Done" }, /title/i],
      [{ kind: "ready", title: "x".repeat(61), text: "Done" }, /title/i],
      [{ kind: "ready", title: "Done", text: "   " }, /text/i],
      [{ kind: "ready", title: "Done", text: "x".repeat(151) }, /text/i],
      [{ kind: "ready", title: "Done", text: "Done", recommendation: "x".repeat(151) }, /recommendation/i],
      [{ kind: "ready", title: "Done", text: "Done", reply: "x".repeat(151) }, /reply/i],
      [{ kind: "blocked", title: "Done", text: "Done", reply: " \n " }, /reply/i],
      [{ kind: "ready", title: "Done", text: "Done", artifact: "missing/file.md" }, /artifact.*not found|does not exist/i],
      [{ kind: "ready", title: "Done", text: "Done", artifact: "agent-work/\u001b[31mplans" }, /artifact/i],
      [{ kind: "ready", title: "Done", text: "Done", artifact: `/${"x".repeat(1_024)}` }, /artifact/i],
      [{ kind: "question", title: "Done", text: "Done" }, /kind/i],
    ];
    for (const [params, message] of cases) {
      await assert.rejects(handOff.execute("bad", params, undefined, undefined, runtime.ctx), message);
    }
    assert.equal(runtime.latest("pi-agent-hub-context"), undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("hand_off ends focus so the handoff survives the turn", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    await runtime.tools.get("start_focus").execute("focus", {}, undefined, undefined, runtime.ctx);
    assert.ok(runtime.latest("workflow-runtime").execution);
    const before = runtime.operations.length;
    await runtime.tools.get("hand_off").execute("call", { kind: "blocked", title: "Short title", text: "Needs credentials" }, undefined, undefined, runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").execution, undefined);
    assert.ok(runtime.operations.slice(before).some((item) => item.kind === "notify" && /Focus mode ended: blocked/.test(item.message)));
    await runtime.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", content: "Blocked." }] });
    await settle();
    assert.equal(runtime.operations.slice(before).filter((item) => item.kind === "send-message" || item.kind === "send-user").length, 0);
    assert.equal(runtime.latest("pi-agent-hub-context").attention.kind, "blocked");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("Plan lens counts answered and waiting questions per step run", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const ask = (id, questions) => runtime.emit("tool_execution_start", { toolCallId: id, toolName: "ask_user_question", args: { questions: questions.map((question) => ({ question })) } });
    const answer = (id, isError = false) => runtime.emit("tool_execution_end", { toolCallId: id, toolName: "ask_user_question", isError });
    const list = () => runtime.latest("workflow-runtime").lens.list;
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await ask("q1", ["Scope?", "Timing?"]);
    assert.deepEqual(list().items.at(-1), { state: "attention", text: "2 waiting: Scope?" });
    await answer("q1");
    await ask("q2", ["Keep the reply button?"]);
    assert.deepEqual(list().items.slice(1, 3), [{ state: "done", text: "2 answered" }, { state: "attention", text: "1 waiting: Keep the reply button?" }]);
    await answer("q2", true);
    assert.deepEqual(list().items.at(-1), { state: "done", text: "2 answered" });
    assert.equal(list().head, "1 phase · 1 task");
    assert.equal(runtime.latest("workflow-runtime").stepFacts.questions.waiting, undefined);

    // Reload keeps the answered count but clears an open question.
    await ask("q3", ["Ship it?"]);
    const reloaded = harness(cwd, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "resume" });
    assert.deepEqual(reloaded.latest("workflow-runtime").stepFacts.questions, { answered: 2 });
    await reloaded.emit("tool_execution_end", { toolCallId: "q3", toolName: "ask_user_question", isError: false });
    assert.deepEqual(reloaded.latest("workflow-runtime").stepFacts.questions, { answered: 2 });

    // A completion after a step change does not count, and the step change resets the counts.
    await ask("q4", ["Late?"]);
    await runtime.tools.get("set_workflow_step").execute("step", { stepId: "execute" }, undefined, undefined, runtime.ctx);
    await answer("q4");
    assert.equal(runtime.latest("workflow-runtime").stepFacts, undefined);
    await runtime.tools.get("set_workflow_step").execute("step", { stepId: "plan-md" }, undefined, undefined, runtime.ctx);
    await answer("q4");
    assert.equal(runtime.latest("workflow-runtime").stepFacts, undefined);

    await ask("q5", ["Again?"]);
    await answer("q5");
    // A question during critic review keeps the critic stage and its active pass.
    await runtime.tools.get("set_workflow_activity").execute("a", { activityId: "reviewing-plan" }, undefined, undefined, runtime.ctx);
    await ask("q6", ["Keep it?"]);
    assert.equal(runtime.latest("workflow-runtime").activity.id, "reviewing-plan");
    assert.deepEqual(list().items, [{ state: "done", text: "plan written" }, { state: "done", text: "1 answered" }, { state: "attention", text: "1 waiting: Keep it?" }]);
    await answer("q6");
    await runtime.commands.get("wf-ticket").handler("clear", runtime.ctx);
    assert.equal(runtime.latest("workflow-runtime").stepFacts, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

function gitRepo(path, ...files) {
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  execFileSync("git", ["-C", path, "config", "user.email", "t@example.com"]);
  execFileSync("git", ["-C", path, "config", "user.name", "T"]);
  for (const file of files) execFileSync("sh", ["-c", `echo ${file} > ${file} && git add ${file} && git commit -qm "Add ${file}"`], { cwd: path });
}

function shortHead(path) {
  return execFileSync("git", ["-C", path, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
}

test("Commit lens records commits per repo from reflogs, plus closeout and push", async () => {
  const root = await mkdtemp(join(tmpdir(), "rules-commit-"));
  try {
    const workspace = join(root, "workspace");
    const app = join(root, "app");
    const lib = join(root, "lib");
    const empty = join(root, "empty");
    gitRepo(app, "a.txt");
    gitRepo(lib, "b.txt");
    gitRepo(empty);
    await mkdir(join(workspace, "agent-work/plans"), { recursive: true });
    await writeFile(join(workspace, "agent-work/features.yaml"), "- id: meta-001\n  status: pending\n  title: Meta\n  plan_file: agent-work/plans/meta-001.md\n");
    await writeFile(join(workspace, "agent-work/plans/meta-001.md"), "### Phase 1: Foundation\n- [x] Add contract\n");
    await symlink(app, join(workspace, "app"));
    await symlink(lib, join(workspace, "lib"));
    await symlink(empty, join(workspace, "empty"));
    // An unrelated worktree of the same repo is not part of the workspace.
    const other = join(root, "other");
    execFileSync("git", ["-C", app, "worktree", "add", "-q", "-b", "other", other]);

    const runtime = harness(workspace, [], "Meta");
    let call = 0;
    const bash = async (command, isError = false, effect = () => {}) => {
      const toolCallId = `bash-${++call}`;
      await runtime.emit("tool_execution_start", { toolCallId, toolName: "bash", args: { command } });
      effect();
      await runtime.emit("tool_execution_end", { toolCallId, toolName: "bash", isError });
    };
    const run = (cwd, script) => () => execFileSync("sh", ["-c", script], { cwd });
    const commits = () => runtime.latest("workflow-runtime").stepFacts?.commits ?? [];
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });

    await bash("bash archive_plan.sh agent-work/plans/meta-001.md lens", true);
    await bash("$SKILLS_ROOT/commit/scripts/archive_plan.sh agent-work/plans/meta-001.md lens");
    await bash("$SKILLS_ROOT/_lib/features_yaml.sh complete meta-001 --plan-file x.md");
    assert.deepEqual(runtime.latest("workflow-runtime").stepFacts.closeout, { archived: true, ticketDone: true });

    await bash("git log --grep=commit", false, run(other, "echo o > o && git add o && git commit -qm 'Other worktree'"));
    await bash("git -C app commit -m nothing", true);
    assert.deepEqual(commits(), []);

    // App commits, lib fails, in one call that exits with an error.
    await bash("git -C app commit -am x && git -C lib commit -m y", true, run(app, "echo 2 > a.txt && git commit -qam 'Change app'"));
    await bash("cd empty && git commit -m init", false, run(empty, "echo e > e && git add e && git commit -qm 'Initial empty'"));
    await bash("git -C lib commit --amend", false, run(lib, "git commit -q --amend -m 'Add b.txt again'"));
    await bash("git -C lib commit --amend", false, run(lib, "git commit -q --amend -m 'Add b.txt final'"));
    assert.deepEqual(commits(), [
      { repo: "app", hash: shortHead(app), subject: "Change app" },
      { repo: "empty", hash: shortHead(empty), subject: "Initial empty" },
      { repo: "lib", hash: shortHead(lib), subject: "Add b.txt final" },
    ]);

    // A checkout to an existing child commit in the same call as a failed commit is not recorded.
    run(app, "echo 3 > a.txt && git commit -qam 'Child' && git checkout -q HEAD~1")();
    await bash("git -C app commit -m z", true, run(app, "git checkout -q main"));
    assert.equal(commits().length, 3);

    // Overlapping calls finish together: each merges into the latest state, so neither drops the other's commit.
    const start = (toolCallId) => runtime.emit("tool_execution_start", { toolCallId, toolName: "bash", args: { command: "git commit -m p" } });
    await start("par-1");
    run(app, "echo 4 > a.txt && git commit -qam 'Parallel app'")();
    await start("par-2");
    run(lib, "echo 4 > b.txt && git commit -qam 'Parallel lib'")();
    await Promise.all(["par-1", "par-2"].map((toolCallId) => runtime.emit("tool_execution_end", { toolCallId, toolName: "bash", isError: false })));
    assert.deepEqual(commits().slice(-2).map((item) => item.subject).sort(), ["Parallel app", "Parallel lib"]);

    const lens = runtime.latest("workflow-runtime").lens;
    assert.equal(lens.list.head, "5 commits");
    assert.deepEqual(lens.list.items.slice(0, 2), [{ state: "done", text: "Plan archived" }, { state: "done", text: "Ticket meta-001 done" }]);
    assert.deepEqual(lens.stages.map((stage) => stage.label), ["archive", "record"]);

    await runtime.tools.get("set_workflow_activity").execute("a", { activityId: "pushing-changes" }, undefined, undefined, runtime.ctx);
    await runtime.tools.get("complete_workflow").execute("done", {}, undefined, undefined, runtime.ctx);
    const done = runtime.latest("workflow-runtime").lens;
    assert.deepEqual(done.stages, [{ label: "archive", state: "done" }, { label: "record", state: "done" }, { label: "push", state: "done" }]);
    assert.equal(done.list.items.length, 8);

    const reloaded = harness(workspace, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "reload" });
    await reloaded.emit("tool_execution_end", { toolName: "edit" });
    assert.deepEqual(reloaded.latest("workflow-runtime").lens, done);

    // A call still running when the step changes cannot write into the next Commit run.
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    await runtime.emit("tool_execution_start", { toolCallId: "late", toolName: "bash", args: { command: "archive_plan.sh p.md x && git -C app commit -m late" } });
    await runtime.tools.get("set_workflow_step").execute("s", { stepId: "reflect" }, undefined, undefined, runtime.ctx);
    await runtime.tools.get("set_workflow_step").execute("s", { stepId: "commit" }, undefined, undefined, runtime.ctx);
    run(app, "echo 5 > a.txt && git commit -qam 'Late'")();
    await runtime.emit("tool_execution_end", { toolCallId: "late", toolName: "bash", isError: false });
    assert.equal(runtime.latest("workflow-runtime").stepFacts, undefined);
    // Restarting the same step before any facts exist also drops calls in flight.
    await runtime.emit("tool_execution_start", { toolCallId: "late-2", toolName: "bash", args: { command: "archive_plan.sh p.md x && git -C app commit -m late" } });
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    run(app, "echo 6 > a.txt && git commit -qam 'Late again'")();
    await runtime.emit("tool_execution_end", { toolCallId: "late-2", toolName: "bash", isError: false });
    assert.equal(runtime.latest("workflow-runtime").stepFacts, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Commit lens reads repositories from a bound worktree record", async () => {
  const root = await mkdtemp(join(tmpdir(), "rules-commit-bound-"));
  try {
    const source = join(root, "source");
    const primary = join(root, "wt", "primary");
    const extra = join(root, "wt", "extra");
    const stray = join(root, "stray");
    gitRepo(source, "s.txt");
    await mkdir(join(root, "wt"));
    execFileSync("git", ["-C", source, "worktree", "add", "-q", "-b", "task", primary]);
    gitRepo(extra, "x.txt");
    gitRepo(stray, "y.txt");
    await mkdir(join(primary, "agent-work/plans"), { recursive: true });
    await writeFile(join(primary, "agent-work/features.yaml"), "- id: meta-001\n  status: pending\n  title: Meta\n  plan_file: agent-work/plans/meta-001.md\n");
    await writeFile(join(primary, "agent-work/plans/meta-001.md"), "### Phase 1: A\n- [x] a\n");
    // A symlink in the session cwd is ignored when a record is bound.
    await symlink(stray, join(primary, "stray"));
    const recordPath = join(root, "worktree.json");
    await writeFile(recordPath, JSON.stringify({
      version: 1, id: "rec", revision: 1, owner: "rules", ticket: "meta-001", recordPath, primaryRepository: "primary",
      authoredRoot: primary, state: "active", updatedAt: new Date().toISOString(), repositories: [
        { label: "primary", source, worktree: primary, branch: "task", role: "primary", state: "active" },
        { label: "extra", source: extra, worktree: extra, branch: "main", role: "additional", state: "active" },
      ],
    }));
    const runtime = harness(primary, [], "Meta");
    await runtime.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    await runtime.emit("tool_execution_start", { toolCallId: "c", toolName: "bash", args: { command: "git commit -am all" } });
    for (const [repo, file] of [[primary, "p"], [extra, "e"], [stray, "s"]]) execFileSync("sh", ["-c", `echo 1 > ${file} && git add ${file} && git commit -qm 'Commit ${file}'`], { cwd: repo });
    await runtime.emit("tool_execution_end", { toolCallId: "c", toolName: "bash", isError: false });
    assert.deepEqual(runtime.latest("workflow-runtime").stepFacts.commits.map((item) => item.subject), ["Commit p", "Commit e"]);
    // A broken bound record records nothing rather than scanning the cwd's unbound repositories.
    await rm(recordPath);
    await runtime.emit("tool_execution_start", { toolCallId: "c2", toolName: "bash", args: { command: "git commit -am again" } });
    for (const [repo, file] of [[primary, "p2"], [stray, "s2"]]) execFileSync("sh", ["-c", `echo 1 > ${file} && git add ${file} && git commit -qm 'Commit ${file}'`], { cwd: repo });
    await runtime.emit("tool_execution_end", { toolCallId: "c2", toolName: "bash", isError: false });
    assert.deepEqual(runtime.latest("workflow-runtime").stepFacts.commits.map((item) => item.subject), ["Commit p", "Commit e"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("orchestration refreshes titles from each bound backlog across reloads", async () => {
  const cwd = await project();
  try {
    const engine = join(cwd, "engine");
    const app = join(cwd, "app");
    for (const root of [engine, app]) await mkdir(join(root, "agent-work"), { recursive: true });
    const backlog = (root, id, title) => writeFile(join(root, "agent-work/features.yaml"), `- id: ${id}\n  title: ${title}\n`);
    await backlog(engine, "meta-001", "Event history");
    await backlog(app, "other-001", "Browser history");
    const publish = async (runtime, tickets) => {
      await runtime.tools.get("set_orchestration").execute("run", { tickets }, undefined, undefined, runtime.ctx);
      return runtime.latest("workflow-runtime").lens.run.tickets.map((ticket) => ticket.title);
    };
    const runtime = harness(cwd, [], "Events");
    const tickets = ["meta-001", "other-001", "extra-001"].map((id) => ({ id, state: "queued" }));
    assert.deepEqual(await publish(runtime, [
      { ...tickets[0], repoRoot: engine, fallbackTitle: "Not the backlog title" },
      { ...tickets[1], repoRoot: app },
      { ...tickets[2], fallbackTitle: "Ad hoc" },
    ]), ["Event history", "Browser history", "Ad hoc"]);
    const reloaded = harness(cwd, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "reload" });
    await backlog(engine, "meta-001", "Event timeline");
    tickets[0].state = "running";
    assert.deepEqual(await publish(reloaded, tickets), ["Event timeline", "Browser history", "Ad hoc"]);
    await assert.rejects(publish(reloaded, [{ ...tickets[0], repoRoot: "engine" }]), /absolute/);
    await reloaded.tools.get("set_orchestration").execute("clear", { tickets: [] }, undefined, undefined, reloaded.ctx);
    const missing = await reloaded.tools.get("set_orchestration").execute("run", { tickets }, undefined, undefined, reloaded.ctx);
    assert.match(missing.content[0].text, /extra-001.*repoRoot/);
    assert.doesNotMatch(missing.content[0].text, /meta-001|other-001/);
    await backlog(engine, "extra-001", "Integration work");
    await publish(reloaded, [tickets[0], tickets[1], { ...tickets[2], repoRoot: engine }]);
    assert.deepEqual(await publish(reloaded, tickets), ["Metadata redesign", "Other ticket", "Integration work"]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("kickoff sets the run name and drops a previous session goal even across reload", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    await runtime.tools.get("set_session_name").execute("name", { name: "Other Task", goal: "Finish other work" });
    const run = { name: "Map Epic", goal: "Pick the pilot", tickets: [{ id: "meta-001", state: "running" }] };
    await runtime.tools.get("set_orchestration").execute("run", run, undefined, undefined, runtime.ctx);
    assert.equal(runtime.name, "Map Epic");
    assert.equal(runtime.latest("workflow-runtime").orchestration.name, undefined);
    await assert.rejects(runtime.tools.get("set_session_name").execute("name", { name: "Map Epic", goal: "Unrelated" }), /orchestration/i);
    assert.equal(runtime.latest("pi-agent-hub-context").progress, undefined);
    const attention = { kind: "blocked", text: "Choose a direction" };
    const stale = { type: "custom", customType: "pi-agent-hub-context", data: { version: 1, updatedAt: 1, attention, progress: { goal: "Older goal", updatedAt: 1 } } };
    const resumed = harness(cwd, [...runtime.branch, stale], "Map Epic");
    const start = resumed.branch.length;
    await resumed.emit("session_start", { reason: "reload" });
    const updates = resumed.branch.slice(start).filter(entry => entry.customType === "pi-agent-hub-context");
    assert.equal(updates.length, 1);
    assert.equal(resumed.latest("pi-agent-hub-context").progress, undefined);
    assert.deepEqual(resumed.latest("pi-agent-hub-context").attention, attention);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a clear during a backlog read cancels the run and its rename", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "My Session");
    const kickoff = runtime.tools.get("set_orchestration").execute("start", {
      name: "Map Epic", goal: "Choose a direction", tickets: [{ id: "meta-001", state: "queued" }],
    }, undefined, undefined, runtime.ctx);
    await runtime.commands.get("wf-clear").handler("", runtime.ctx);
    await assert.rejects(kickoff, /changed/);
    assert.equal(runtime.name, "My Session");
    assert.equal(runtime.latest("workflow-runtime").orchestration, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("run goal survives updates and reload until the run clears", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd);
    const tickets = [{ id: "meta-001", state: "running" }];
    const publish = (r, params) => r.tools.get("set_orchestration").execute("run", params, undefined, undefined, r.ctx);
    const ask = (r, text) => r.emit("input", { source: "interactive", text });
    await ask(runtime, "/skill:workflow-orchestrator meta-001");
    await publish(runtime, { tickets, goal: "Choose a direction" });
    await ask(runtime, "Continue");
    runtime.branch.push({ type: "message", message: { role: "user", content: "Continue" } });
    await runtime.emit("agent_end", { messages: [] });
    await publish(runtime, { tickets, doing: "Waiting for review" });
    const resumed = harness(cwd, runtime.branch, "Map Art Epic");
    await resumed.emit("session_start", { reason: "reload" });
    await resumed.emit("agent_end", { messages: [] });
    assert.equal(resumed.latest("workflow-runtime").orchestration.goal, "Choose a direction");
    await publish(resumed, { tickets, goal: "Build the pilot" });
    assert.equal(resumed.latest("workflow-runtime").orchestration.goal, "Build the pilot");
    await assert.rejects(publish(resumed, { tickets, goal: "x".repeat(121) }), /goal/);
    await publish(resumed, { tickets: [] });
    await resumed.emit("agent_end", { messages: [] });
    await publish(resumed, { tickets });
    assert.equal(resumed.latest("workflow-runtime").orchestration.goal, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").progress, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("only the worker links a ticket, even while the parent plans it or uses Focus", async () => {
  const cwd = await project();
  try {
    const parent = harness(cwd, [], "Map Art Epic");
    const call = (tool, params) => parent.tools.get(tool).execute(tool, params, undefined, undefined, parent.ctx);
    const input = (text) => parent.emit("input", { source: "interactive", text });
    const ticket = { ticketId: "meta-001" };
    await call("set_orchestration", { tickets: [{ id: ticket.ticketId, state: "queued" }] });
    await assert.rejects(call("set_workflow_ticket", ticket), /orchestrat/i);
    await parent.commands.get("wf-ticket").handler(ticket.ticketId, parent.ctx);
    assert.equal(parent.operations.at(-1).level, "warning");
    await input("/skill:focus meta-001");
    assert.ok(parent.latest("workflow-runtime").execution);
    await input("/skill:plan-md meta-001");
    assert.equal(parent.latest("workflow-runtime").heldStep, "plan-md");
    assert.equal(await parent.emit("before_agent_start", { systemPrompt: "base" }), undefined);
    assert.equal(parent.planWidget, undefined);
    assert.equal(parent.name, "Map Art Epic");
    assert.ok(parent.branch.every(entry => !entry.data?.ticketId && !entry.data?.ticket));

    const worker = harness(cwd);
    await worker.tools.get("set_workflow_ticket").execute("t", ticket, undefined, undefined, worker.ctx);
    assert.equal(worker.name, "Metadata redesign");
    assert.equal(worker.latest("pi-agent-hub-context").ticket.id, ticket.ticketId);
    await call("set_orchestration", { tickets: [] });
    assert.equal(parent.latest("workflow-runtime").ticketId, undefined);
    await call("set_workflow_ticket", ticket);
    assert.equal(parent.name, worker.name);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("kickoff and reload release a previous ticket and binding without losing the run or blocker", async () => {
  const { cwd, worktree, recordPath, readBinding } = await boundProject();
  try {
    const parent = harness(cwd, [], undefined, readBinding);
    const call = (tool, params) => parent.tools.get(tool).execute(tool, params, undefined, undefined, parent.ctx);
    await call("set_workflow_ticket", { ticketId: "meta-001", worktreeRecord: recordPath });
    await call("set_workflow_step", { stepId: "execute" });
    await call("start_focus", {});
    const linked = parent.latest("pi-agent-hub-context");
    const run = { goal: "Choose a direction", tickets: [{ id: "meta-001", state: "parked", note: "Which map?" }] };
    await call("set_orchestration", run);
    const workflow = parent.latest("workflow-runtime");
    const context = parent.latest("pi-agent-hub-context");
    assert.ok(workflow.execution);
    assert.equal(workflow.ticketId, undefined);
    assert.equal(workflow.worktreeRecord, undefined);
    assert.equal(context.ticket, undefined);
    assert.equal(context.worktree.cleared, true);
    assert.equal(context.attention.kind, "blocked");
    assert.equal(parent.planWidget, undefined);

    // Older runs published both a ticket link and a run. Restore only the run.
    parent.branch.push(
      { type: "custom", customType: "workflow-runtime", data: { ...workflow, ticketId: "meta-001", worktreeRecord: recordPath } },
      { type: "custom", customType: "pi-agent-hub-context", data: { ...linked, attention: context.attention } },
    );
    const resumed = harness(cwd, parent.branch, parent.name, () => assert.fail("read stale binding"));
    await resumed.emit("session_start", { reason: "reload" });
    assert.equal(resumed.latest("workflow-runtime").ticketId, undefined);
    assert.equal(resumed.latest("workflow-runtime").worktreeRecord, undefined);
    assert.deepEqual(resumed.latest("workflow-runtime").orchestration, workflow.orchestration);
    assert.equal(resumed.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(resumed.latest("pi-agent-hub-context").worktree.cleared, true);
    assert.deepEqual(resumed.latest("pi-agent-hub-context").attention, context.attention);
    await resumed.tools.get("set_session_name").execute("name", { name: "Map Art Epic" }, undefined, undefined, resumed.ctx);
    await resumed.tools.get("set_orchestration").execute("clear", { tickets: [] }, undefined, undefined, resumed.ctx);
    const ended = harness(cwd, resumed.branch, resumed.name);
    await ended.emit("session_start", { reason: "resume" });
    assert.equal(ended.name, "Map Art Epic");
    assert.equal(ended.latest("pi-agent-hub-context").ticket, undefined);
    assert.equal(ended.latest("workflow-runtime").ticketId, undefined);
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(worktree, { recursive: true, force: true });
  }
});

test("set_orchestration publishes a lens-only entry once the parent's step completes", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const orchestrate = (id, params) => runtime.tools.get("set_orchestration").execute(id, params, undefined, undefined, runtime.ctx);
    const activity = (id) => runtime.tools.get("set_workflow_activity").execute(id, { activityId: id }, undefined, undefined, runtime.ctx);
    const current = () => runtime.latest("workflow-runtime");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await orchestrate("o1", { doing: "Running 1 ticket", tickets: [{ id: "meta-001", state: "running", step: "execute", gates: 1 }, { id: "other-001", state: "queued" }] });
    // The run owns the card from the first call, while the parent still plans.
    assert.deepEqual([current().activeStep, current().heldStep, current().activity.id], [undefined, "plan-md", "inspecting-code"]);
    assert.equal(current().lens.doing, "Running 1 ticket");
    assert.equal(current().lens.list.label, "TIX");
    await activity("plan-ready");
    assert.equal(current().activeStep, undefined);
    assert.equal(current().heldStep, "plan-md");
    assert.equal(current().lens.doing, "Running 1 ticket");
    assert.equal(current().lens.summary, "1 running · 1 queued");

    const reloaded = harness(cwd, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "reload" });
    await reloaded.tools.get("set_workflow_activity").execute("a", { activityId: "plan-ready" }, undefined, undefined, reloaded.ctx);
    assert.equal(reloaded.latest("workflow-runtime").heldStep, "plan-md");
    assert.equal(reloaded.latest("workflow-runtime").lens.doing, "Running 1 ticket");
    // A new planning step keeps the run on the card and the step held.
    await reloaded.tools.get("set_workflow_step").execute("plan", { stepId: "plan-md" }, undefined, undefined, reloaded.ctx);
    assert.equal(reloaded.latest("workflow-runtime").activeStep, undefined);
    assert.equal(reloaded.latest("workflow-runtime").heldStep, "plan-md");
    assert.equal(reloaded.latest("workflow-runtime").ticketId, undefined);
    assert.equal(reloaded.latest("workflow-runtime").lens.doing, "Running 1 ticket");
    assert.equal(reloaded.latest("workflow-runtime").orchestration.tickets.length, 2);
    await reloaded.tools.get("set_workflow_activity").execute("a", { activityId: "plan-ready" }, undefined, undefined, reloaded.ctx);
    assert.equal(reloaded.latest("workflow-runtime").lens.list.label, "TIX");

    // Ticket lines name each ticket's title from the backlog; an unknown ticket keeps its id alone.
    assert.deepEqual(reloaded.latest("workflow-runtime").lens.list.items.map((item) => item.text), ["meta-001  Metadata redesign · EX", "other-001  Other ticket · queued"]);
    await reloaded.tools.get("set_orchestration").execute("o1b", { tickets: [{ id: "meta-001", state: "running", step: "review" }, { id: "gone-001", state: "queued" }] }, undefined, undefined, reloaded.ctx);
    assert.deepEqual(reloaded.latest("workflow-runtime").lens.list.items.map((item) => item.text), ["meta-001  Metadata redesign · RV", "gone-001  queued"]);
    await reloaded.tools.get("set_orchestration").execute("o2", { tickets: [] }, undefined, undefined, reloaded.ctx);
    assert.equal(reloaded.latest("workflow-runtime").orchestration, undefined);
    assert.equal(reloaded.latest("workflow-runtime").activeStep, "plan-md");
    assert.equal(reloaded.latest("workflow-runtime").lens, undefined);
    await assert.rejects(reloaded.tools.get("set_orchestration").execute("o3", { tickets: [{ id: "x", state: "queued" }] }, undefined, undefined, reloaded.ctx), /id like/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("orchestrator questions and critic launches keep the orchestration card after plan-ready", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const orchestrate = (id) => runtime.tools.get("set_orchestration").execute(id, { tickets: [{ id: "meta-001", state: "running", step: "execute" }, { id: "other-001", state: "queued" }] }, undefined, undefined, runtime.ctx);
    const current = () => runtime.latest("workflow-runtime");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await runtime.tools.get("set_workflow_activity").execute("a", { activityId: "plan-ready" }, undefined, undefined, runtime.ctx);
    await orchestrate("o1");
    assert.equal(current().lens.list.label, "TIX");
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", toolCallId: "q1", args: { questions: [{ question: "Merge now?" }] } });
    assert.equal(runtime.latest("pi-agent-hub-context").attention.kind, "question");
    await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", toolCallId: "t1", args: { agent: "plan-critic" } });
    await runtime.emit("tool_execution_end", { toolName: "ask_user_question", toolCallId: "q1" });
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    await orchestrate("o2");
    assert.equal(current().activeStep, undefined);
    assert.equal(current().heldStep, "plan-md");
    assert.equal(current().lens.list.label, "TIX");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an orchestrator's planning questions and critic passes are tracked in its held step without changing the run's card", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    const current = () => runtime.latest("workflow-runtime");
    await runtime.emit("input", { source: "interactive", text: "/skill:plan-md meta-001" });
    await runtime.tools.get("set_orchestration").execute("o1", { tickets: [{ id: "meta-001", state: "queued" }, { id: "other-001", state: "queued" }] }, undefined, undefined, runtime.ctx);
    const card = current().lens;
    assert.equal(card.doing, "Planning");
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", toolCallId: "q1", args: { questions: [{ question: "Merge now?" }] } });
    assert.equal(current().activity.id, "clarifying-requirements");
    assert.equal(current().stepFacts.questions.waiting.text, "Merge now?");
    await runtime.emit("tool_execution_end", { toolName: "ask_user_question", toolCallId: "q1", result: { details: { answers: [{}] } } });
    assert.equal(current().stepFacts.questions.waiting, undefined);
    for (const id of ["t1", "t2"]) await runtime.emit("tool_execution_start", { toolName: "tmux_subagent", toolCallId: id, args: { agent: "plan-critic" } });
    assert.deepEqual([current().activity.id, current().activity.pass], ["reviewing-plan", 2]);
    assert.deepEqual([current().activeStep, current().heldStep], [undefined, "plan-md"]);
    assert.deepEqual(current().lens, card);

    // A reload restores the unfinished step under the card, and keeps counting from where it was.
    const reloaded = harness(cwd, runtime.branch, runtime.name);
    await reloaded.emit("session_start", { reason: "reload" });
    const after = () => reloaded.latest("workflow-runtime");
    await reloaded.emit("tool_execution_start", { toolName: "tmux_subagent", toolCallId: "t3", args: { agent: "plan-critic" } });
    assert.deepEqual([after().activity.id, after().activity.pass, after().stepFacts.questions.answered], ["reviewing-plan", 3, 1]);
    assert.deepEqual([after().activeStep, after().heldStep, after().lens.doing], [undefined, "plan-md", "Planning"]);
    // Ending the run hands the card back to the step.
    await reloaded.tools.get("set_orchestration").execute("end", { tickets: [] }, undefined, undefined, reloaded.ctx);
    assert.deepEqual([after().activeStep, after().heldStep, after().lens.doing, after().lens.pass], ["plan-md", undefined, "Reviewing plan", 3]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a parked ticket raises one blocked request that persists until it leaves parked", async () => {
  const cwd = await project();
  try {
    const runtime = harness(cwd, [], "Existing");
    const orchestrate = (id, tickets) => runtime.tools.get("set_orchestration").execute(id, { tickets }, undefined, undefined, runtime.ctx);
    const attention = () => runtime.latest("pi-agent-hub-context")?.attention;
    const parked = [{ id: "s-014", state: "parked", note: "Which tile CDN?" }, { id: "s-015", state: "queued" }];
    await orchestrate("park-1", parked);
    const first = attention();
    assert.deepEqual(first, { requestId: first.requestId, kind: "blocked", text: "s-014 parked · Which tile CDN?" });
    // Republishing the same parked episode keeps its request ID.
    await orchestrate("park-1b", [{ ...parked[0], note: "Which tile CDN?" }, { id: "s-015", state: "running", step: "execute" }]);
    assert.equal(attention().requestId, first.requestId);
    await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.deepEqual(attention(), first);

    // A newer question keeps priority while open; the parked request returns after it clears.
    await runtime.emit("tool_execution_start", { toolName: "ask_user_question", toolCallId: "q1", args: { questions: [{ question: "Proceed?" }] } });
    assert.equal(attention().kind, "question");
    await orchestrate("park-1c", parked);
    assert.equal(attention().kind, "question");
    await runtime.emit("tool_execution_end", { toolName: "ask_user_question", toolCallId: "q1" });
    assert.deepEqual(attention(), first);
    await runtime.tools.get("hand_off").execute("h1", { kind: "ready", title: "Short title", text: "Done" }, undefined, undefined, runtime.ctx);
    assert.equal(attention().kind, "ready");
    await runtime.emit("before_agent_start", { systemPrompt: "base" });
    assert.deepEqual(attention(), first);

    const reloaded = harness(cwd, runtime.branch, "Existing");
    await reloaded.emit("session_start", { reason: "reload" });
    await reloaded.emit("before_agent_start", { systemPrompt: "base" });
    assert.deepEqual(reloaded.latest("pi-agent-hub-context").attention, first);

    await reloaded.tools.get("set_orchestration").execute("unpark", { tickets: [{ id: "s-014", state: "running", step: "execute" }] }, undefined, undefined, reloaded.ctx);
    assert.equal(reloaded.latest("pi-agent-hub-context").attention, undefined);
    // Parking again after the earlier request was dismissed issues a new request ID.
    await reloaded.tools.get("set_orchestration").execute("park-2", { tickets: [{ id: "s-014", state: "parked", note: "Which tile CDN?" }] }, undefined, undefined, reloaded.ctx);
    const second = reloaded.latest("pi-agent-hub-context").attention;
    assert.equal(second.text, first.text);
    assert.notEqual(second.requestId, first.requestId);

    await reloaded.commands.get("wf-clear").handler("", reloaded.ctx);
    assert.equal(reloaded.latest("workflow-runtime").orchestration, undefined);
    assert.equal(reloaded.latest("pi-agent-hub-context").attention, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("what is left to do outlives the workflow, the ticket, a reload and a branch move, until the agent changes it", async () => {
  const cwd = await project();
  const call = (runtime, name, params = {}) => runtime.tools.get(name).execute("call", params, undefined, undefined, runtime.ctx);
  const left = (runtime) => runtime.latest("pi-agent-hub-context")?.remaining;
  const move = async (runtime, entries) => {
    runtime.branch.splice(0, runtime.branch.length, ...structuredClone(entries));
    await runtime.emit("session_tree", { newLeafId: "new", oldLeafId: "old" });
  };
  const merge = [{ label: "Merge", detail: "PR #42" }];
  try {
    const runtime = harness(cwd, [], "Metadata redesign");
    await runtime.emit("session_start", { reason: "startup" });
    await runtime.emit("input", { source: "interactive", text: "/skill:commit meta-001" });
    const before = structuredClone(runtime.branch);
    await call(runtime, "set_remaining", { items: [{ kind: "merge", detail: " PR   #42 " }] });
    const pending = structuredClone(runtime.branch);
    assert.deepEqual(left(runtime), merge);
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined, "a fact, not a request");
    await call(runtime, "complete_workflow");
    assert.match((await runtime.emit("before_agent_start", { systemPrompt: "Base" })).systemPrompt, /ticket: meta-001\n\nLeft to do in this session: Merge \(PR #42\)/);
    await call(runtime, "clear_workflow");
    assert.deepEqual(left(runtime), merge);
    assert.match((await runtime.emit("before_agent_start", { systemPrompt: "Base" })).systemPrompt, /^Base\n\nLeft to do/);
    await call(runtime, "set_workflow_ticket", { ticketId: "other-001" });
    assert.deepEqual(left(runtime), merge);

    const resumed = harness(cwd, runtime.branch, runtime.name);
    await resumed.emit("session_start", { reason: "resume" });
    await resumed.emit("before_agent_start", { systemPrompt: "Base" });
    assert.deepEqual(left(resumed), merge);

    // An older branch neither loses open work nor brings finished work back, also after a restart there.
    await move(resumed, before);
    assert.deepEqual(left(resumed), merge);
    await call(resumed, "set_remaining", { items: [{ kind: "cleanup" }, { kind: "check", detail: "rules" }] });
    assert.deepEqual(left(resumed), [{ label: "Clean up" }, { label: "Check", detail: "rules" }]);
    await call(resumed, "set_remaining", { items: [] });
    assert.equal(left(resumed), undefined);
    await move(resumed, pending);
    assert.equal(left(resumed), undefined);
    const again = harness(cwd, resumed.branch, resumed.name);
    await again.emit("session_start", { reason: "resume" });
    await again.emit("before_agent_start", { systemPrompt: "Base" });
    assert.equal(left(again), undefined);

    const fork = harness(cwd, pending, "Metadata redesign");
    await fork.emit("session_start", { reason: "fork" });
    assert.equal(left(fork), undefined, "the original session still owns the work");

    // Hub's ordinary fork copies the entries into a newer file and starts Pi on it; resuming that fork later is the same.
    const copy = harness(cwd, pending, "Metadata redesign");
    copy.ctx.sessionManager.getHeader = () => ({ timestamp: new Date(Date.now() + 1000).toISOString() });
    await copy.emit("session_start", { reason: "startup" });
    assert.equal(left(copy), undefined);
    assert.equal(copy.latest("pi-agent-hub-context").ticket.id, "meta-001", "the ticket stays, as before");
    const original = harness(cwd, pending, "Metadata redesign");
    original.ctx.sessionManager.getHeader = () => ({ timestamp: new Date(Date.now() - 60_000).toISOString() });
    await original.emit("session_start", { reason: "startup" });
    assert.deepEqual(left(original), merge);

    // A Focus turn sees the list too.
    await call(original, "set_workflow_step", { stepId: "execute" });
    await call(original, "start_focus");
    assert.match((await original.emit("before_agent_start", { systemPrompt: "Base" })).systemPrompt, /Left to do in this session: Merge/);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("moving to another branch restores its step and ticket, and never renames, resumes Focus or reopens a request", async () => {
  const cwd = await project();
  // Pi replaces the active branch, then waits for these handlers.
  const move = async (runtime, entries) => {
    runtime.branch.splice(0, runtime.branch.length, ...structuredClone(entries));
    runtime.operations.length = 0;
    await runtime.emit("session_tree", { newLeafId: "new", oldLeafId: "old" });
  };
  const tool = (runtime, name, params) => runtime.tools.get(name).execute("call", params, undefined, undefined, runtime.ctx);
  const count = (runtime) => runtime.branch.length;
  try {
    const runtime = harness(cwd, [], "My work");
    await runtime.emit("session_start", { reason: "startup" });
    const start = structuredClone(runtime.branch);
    await tool(runtime, "set_session_name", { name: "Cache Repair", goal: "Fix stale cache entries" });
    await tool(runtime, "set_workflow_step", { stepId: "plan-md" });
    const planning = structuredClone(runtime.branch);
    await tool(runtime, "set_workflow_ticket", { ticketId: "meta-001" });
    await tool(runtime, "set_workflow_step", { stepId: "execute" });
    const executing = structuredClone(runtime.branch);
    await tool(runtime, "start_focus", {});
    const focused = structuredClone(runtime.branch);
    await tool(runtime, "end_focus", { outcome: "completed", summary: "done" });
    await tool(runtime, "set_workflow_step", { stepId: "review" });
    await tool(runtime, "hand_off", { kind: "ready", title: "Ready", text: "Ready for review" });
    assert.ok(runtime.latest("pi-agent-hub-context").attention?.requestId);
    const reviewing = structuredClone(runtime.branch);
    const name = runtime.name;

    // Back before the ticket: its step and goal, no ticket.
    await move(runtime, planning);
    assert.match(runtime.renderWorkflow(80), /◉ Plan/);
    assert.equal(count(runtime), planning.length, "an unchanged branch gains no entry");
    assert.equal(runtime.planWidget, undefined);
    assert.equal(await runtime.emit("before_agent_start", { systemPrompt: "base" }), undefined);
    assert.equal(count(runtime), planning.length, "the next turn publishes nothing stale");
    // An unlinked session can be renamed; a linked one cannot.
    await tool(runtime, "set_workflow_activity", { activityId: "writing-plan" });
    assert.equal(runtime.latest("workflow-runtime").ticketId, undefined);
    assert.equal(runtime.latest("pi-agent-hub-context").progress.goal, "Fix stale cache entries");

    // Before any workflow: nothing is left of it.
    await move(runtime, start);
    assert.equal(runtime.renderWorkflow(80), undefined);
    assert.equal(count(runtime), start.length);

    // Forward again: the ticket and plan return, under the name the session has.
    runtime.externalName("Kept name");
    await move(runtime, executing);
    assert.match(runtime.renderWorkflow(80), /◉ Execute/);
    assert.match(runtime.planWidget, /0\/1 tasks/);
    assert.match((await runtime.emit("before_agent_start", { systemPrompt: "base" })).systemPrompt, /meta-001/);
    assert.equal(runtime.name, "Kept name");
    assert.equal(count(runtime), executing.length);

    // A branch left during Focus comes back stopped, and continues nothing.
    await move(runtime, focused);
    assert.equal(runtime.latest("workflow-runtime").execution, undefined);
    await runtime.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    await settle();
    assert.deepEqual(runtime.operations.filter(({ kind }) => ["send-message", "send-user", "name"].includes(kind)), []);

    // The request belonged to a turn the reader has moved on from.
    await move(runtime, reviewing);
    assert.match(runtime.renderWorkflow(80), /◉ Review/);
    assert.equal(runtime.latest("pi-agent-hub-context").ticket.id, "meta-001");
    assert.equal(runtime.latest("pi-agent-hub-context").attention, undefined);
    assert.equal(runtime.name, "Kept name");
    assert.notEqual(name, undefined);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("moving before a bound ticket clears its worktree, and a second move abandons the first one's read", async () => {
  const cwd = await project();
  const recordPath = join(cwd, "record.json");
  const snapshot = { version: 1, recordId: "r", producer: "rules", revision: 1, updatedAt: 1, repositories: [
    { sourcePath: cwd, worktreePath: cwd, branch: "task", role: "primary", state: "active" },
  ] };
  let gate = Promise.resolve();
  try {
    const runtime = harness(cwd, [], "Metadata redesign", async () => { await gate; return { recordPath, recordId: "r", ticket: "meta-001", authoredRoot: cwd, snapshot }; });
    await runtime.emit("session_start", { reason: "startup" });
    const start = structuredClone(runtime.branch);
    await runtime.tools.get("set_workflow_ticket").execute("t", { ticketId: "meta-001", worktreeRecord: recordPath }, undefined, undefined, runtime.ctx);
    await runtime.emit("input", { source: "interactive", text: "/skill:execute meta-001" });
    const bound = structuredClone(runtime.branch);
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.recordId, "r");

    let release;
    gate = new Promise((resolve) => { release = resolve; });
    runtime.branch.splice(0, runtime.branch.length, ...structuredClone(bound));
    const first = runtime.emit("session_tree", {});
    await settle();
    runtime.branch.splice(0, runtime.branch.length, ...structuredClone(start));
    await runtime.emit("session_tree", {});
    const length = runtime.branch.length;
    release();
    await first;
    assert.equal(runtime.branch.length, length, "the abandoned read writes nothing");
    assert.equal(runtime.renderWorkflow(80), undefined);
    const context = runtime.latest("pi-agent-hub-context");
    assert.deepEqual([context.ticket, context.worktree.cleared, context.worktree.recordId], [undefined, true, "r"]);

    runtime.branch.splice(0, runtime.branch.length, ...structuredClone(bound));
    await runtime.emit("session_tree", {});
    assert.equal(runtime.latest("pi-agent-hub-context").worktree.cleared, undefined);
    assert.ok(runtime.latest("pi-agent-hub-context").worktree.revision > context.worktree.revision, "newer than the clear Hub already saw");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
