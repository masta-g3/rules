# Agent Rules

Skills and instructions that give coding agents a steady way to work: plan, build, review, record, commit. Each step stops so you can check the result before the next one.

Rules works with Pi, Claude Code, Cursor and Codex. Pi gets the most: a progress bar for the steps, ticket links, and a state that [pi-agent-hub](https://github.com/masta-g3/pi-agent-hub) can show.

- **A plan you can read** before any code changes.
- **A review against that plan** before the commit.
- **A record in your repository**, in `agent-work/`, so a new session can continue the work.

## With pi-agent-hub

Rules works without Hub. Together, Hub shows for each Pi session:

- its ticket and current step, on the session's card and on the workflow board
- progress through the plan
- when the agent needs an answer, is blocked, or has work ready for you

## Setup

**Setup changes your agent configuration. Back it up first.**

- It **replaces** `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.pi/agent/AGENTS.md` with [`prompts/AGENTS.md`](prompts/AGENTS.md). Only Pi gets its Pi-only parts. It makes no backup. If you set `CODEX_HOME`, it writes there instead of `~/.codex`.
- It adds the instructions, without the Pi-only parts, to Cursor as a rule that is always on.
- It adds skills, prompts and agents for Claude, Cursor, Codex and Pi. If one of yours has the same name, setup stops and names the file.
- It adds extensions and the [pi-tmux-subagents](https://github.com/masta-g3/pi-tmux-subagents) package to Pi. An extension of yours with the same file name is replaced.
- It removes four old Rules items from `~/.pi/agent/`, even if you made your own with the same name: `skills/focus`, `skills/long-execute`, `extensions/long-execute.ts` and `extensions/workflow-indicator.ts`.
- It copies a status line script to `~/.claude/statusline/minimal.sh`. If you have `~/.claude/settings.json`, it sets Claude to use that script.

The instructions in `prompts/AGENTS.md` are the author's own, including how agents should write to him. Read the file and change it to suit you before you run setup.

In Pi, the three critic agents use an OpenAI Codex model, and the designer, second opinion and ticket runner use a Claude Code model. If you do not have both in Pi, change the `model` lines in `agents/*.md` before you run setup, or remove them to use Pi's default model. Claude, Cursor and Codex use their own models.

You need Bash 4.3 or later (macOS comes with 3.2), `rsync`, `jq` and [uv](https://docs.astral.sh/uv/). In Pi, the critic agents and `workflow-orchestrator` also need `tmux`; see the [subagent requirements](https://github.com/masta-g3/pi-tmux-subagents#requirements).

```bash
git clone https://github.com/masta-g3/rules.git
cd rules
bash ./sync-prompts.sh
```

Then run `/reload` in open Pi sessions. To update, pull the repository and run the script again. There is no uninstall command.

## First use

Open a project and ask for a plan:

```text
/skill:plan-md add a dark mode
```

That is the Pi form. In the other tools, ask in words: "Use plan-md to plan a dark mode." Read the plan, then ask for the next step:

`plan-md` → `execute` → `review` → `reflect` → `commit`

To run several steps without stopping, say so: "plan and execute this".

### Work with a backlog

1. **New project:** run `project-init`. It creates the project files and an empty backlog, and makes the first commit. **Existing project:** create `agent-work/features.yaml` with `[]` in it.
2. Add a ticket with `ticket-init`, or split a large feature into tickets with `epic-init`.
3. Run `next-feature`. It suggests a ticket that is ready. Then plan it with `plan-md`.

Tickets live in `agent-work/features.yaml`, active plans in `agent-work/plans/` and finished plans in `agent-work/history/`. A plan is named after its ticket, such as `auth-001.md`, or after the change if there is no ticket, such as `DARK_MODE.md`. HTML explainers go in `agent-work/decks/`, and evidence for a ticket in `agent-work/tickets/`.

## Skills

| Skill | What it does |
|---|---|
| **Workflow** | |
| `next-feature` | Suggests the next ready ticket |
| `plan-md` | Writes the plan |
| `execute` | Builds it and runs the checks |
| `review` | Checks the work against the plan |
| `reflect` | Updates lasting docs and agent guidance |
| `commit` | Commits, archives the plan and closes the ticket |
| **Project setup** | |
| `project-init` | Sets up a project with a backlog |
| `context-md` | Writes or refreshes `CONTEXT.md`, the project summary |
| `epic-init` | Splits a large feature into tickets |
| `ticket-init` | Adds tickets |
| **Writing and design** | |
| `explain-html` | Makes a visual HTML explainer |
| `frontend-design` | Guides and critiques visual design |
| `unslop` | Removes AI writing patterns from a draft |
| `write-pr` | Writes a pull request title and body |
| **Upkeep** | |
| `test-coverage` | Finds test gaps and proposes tests |
| `docs-health` | Checks docs for errors and clutter |
| **Pi only** | |
| `workflow-orchestrator` | Runs one ticket or a whole epic through subagents, and checks each step. Several tickets run in separate worktrees, with an integration branch that it pushes and one draft pull request |

There is also a short prompt, `/answer-style` (`$answer-style` in Codex), which asks for a plain, concise answer.

## Workflow in Pi

A bar shows the current step: `plan-md → execute → review → reflect → commit`. It shows position only. It does not prove that the earlier steps ran.

| Command or key | Action |
|---|---|
| `/skill:plan-md engine-003` | Start a step with a ticket. The session keeps the ticket until you clear it |
| `/wf-ticket <ticket-id>` | Link a ticket and name the session from its title |
| `/wf-ticket clear` | Unlink the ticket but keep the workflow step |
| `/wf-clear` | Clear the workflow and the ticket link. Ticket files and the session name stay unchanged |
| `/session-name-refresh` | Reread the linked ticket's title. For an unlinked session, use `/name` |
| `/wf-todos` or `Ctrl+Alt+T` | Open the linked plan's read-only checklist |
| `Ctrl+Shift+Right` twice | Run the next workflow skill, with the linked ticket. On `commit`, dismiss the rail and keep the ticket linked. Ignored while Pi is busy or the editor holds unsent text |

**Focus** lets the agent continue an approved task across turns, during Execute or outside a workflow. The rail shows a pulsing `◆ Focus`. `Esc` pauses it and your next message resumes it. It ends when the agent reports the work completed or blocked, or when the step changes. Focus does not start or advance steps unless you ask.

**Forks.** Hub's `f` keeps the ticket link. Native Pi forks and Hub's **Fork and compact** clear it in the copy. If Hub cannot confirm that reset, check that the workflow extension is enabled and that Hub and Rules are up to date. For historical forks, use `/reload` in the source Pi session after updating either extension. After updating Hub, also restart the dashboard.

On macOS, Pi also sends a silent notification when it waits for you. Run `/notify-test` to check that notifications are allowed.

## More

- [Principles](PRINCIPLES.md): the ideas behind these rules
- [Workflow runtime](docs/WORKFLOW_RUNTIME.md): the state Rules publishes for dashboards
- [Development](docs/DEVELOPMENT.md): how setup works, file formats and tests
- [Structure](docs/STRUCTURE.md): where each change belongs

## License

[MIT](LICENSE)
