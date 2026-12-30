# Project Structure

## Where changes belong

| Change | Location | Boundary |
|---|---|---|
| Rules contributor guidance | Root `AGENTS.md` | Repo-local instructions; never deployed. |
| Shared global instructions | `prompts/AGENTS.md` | Native `AGENTS.md` or `CLAUDE.md` for Pi/Codex/Claude; Cursor gets an always-applied `.mdc` rule. Mark [Pi-only text](DEVELOPMENT.md#pi-only-text), here and in skills. |
| Explicit command prompts | `prompts/*.md` except `AGENTS.md` | Claude commands and Pi prompts; generated Codex skills with Cursor links. See [prompt format](DEVELOPMENT.md#prompts). |
| Shared workflow instructions | `skills/*/SKILL.md` | One installation in `~/.agents/skills`, with individual Claude links. Pi-only skills, including orchestration, belong in `pi/skills/` with distinct names. |
| Deterministic ticket or worktree operations | `skills/_lib/` | Use the helpers rather than duplicating mutation logic in prompts or extensions. See [ticket helpers](../skills/_lib/features-yaml.md) and [worktree helpers](../skills/_lib/worktrees.md). |
| Reviewer and specialist agents | `agents/` | Pi Markdown sources; generated native Claude/Cursor Markdown and Codex TOML. |
| Deployment | `sync-prompts.sh`, `bin/stage-prompts.py` | Stage formats and preflight conflicts first; reuse manifest-based sync and prune. Never replace personal skill roots or traverse directory links during retirement. |
| Pi runtime behavior | `extensions/` | Keep runtime implementation here, not in Pi core; shared skills may conditionally call its tools. Workflow state, ticket-linked naming, and the workflow UI belong to `extensions/workflow-runtime/`. See [Workflow runtime](WORKFLOW_RUNTIME.md) for its state, tools and published entries. |

Edit sources here, not deployed copies under harness home directories. `sync-prompts.sh` deploys shared assets and separate Pi-only assets; see [How setup works](DEVELOPMENT.md#how-setup-works).

## Rules and Hub ownership

Rules works without Hub. The workflow runtime publishes documented Pi entries; Hub is one consumer. Hub inputs such as `PI_AGENT_HUB_PRIMARY_CWD` are optional. Do not depend on Hub-specific behavior or formats, such as its default session titles. Publishing context does not transfer Git or worktree ownership.

Rules-owned worktrees use `skills/_lib/worktrees.sh` and an exact external `worktree.json` record. Hub-owned worktrees remain under Hub operations; do not duplicate them in Rules records. Workflow completion does not mean a worktree was merged or removed.
