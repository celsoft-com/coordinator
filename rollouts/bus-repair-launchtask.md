# Rollout Plan: bus-repair, piece launchtask

DESIGN.md principle "An agent starts with its Task": every launch delivers the brief and the Task as one opening message, and a launch without a Task is refused. Twice on 2026-11-01 a fresh Maintenance Agent asked for its piece before its Task arrived, because `spawn` sent the brief and the Task followed as a separate `tell`.

## What it does to the live system

- **`cli.spawn` refuses a start with no Task.** The check runs first, before the bus takes a Slot, a pane opens, or anything is enlisted, so a refused spawn leaves nothing behind.
- **`coord spawn` takes `--task TEXT` or `--task-file PATH`** (both at once is refused). The MCP `spawn` tool gains `task` and `task_file` (an absolute path, since the tool runs the CLI from the main checkout).
- **Every Roster start now sends one message.** `harness start` and `harness audit` pass `harness.kickoff(task)` to `spawn` instead of a second `messages.brief`; `coord maintainer` starts the Maintainer with `cli.MAINTAINER_TASK`; `architect.start` with no Task uses `architect.MEETING` (so `coord architect start` and a revived Architect start on a meeting with Sean, as they already worked in practice).
- **Unchanged, already one message:** Rotation (its brief carries the Handoff Note), Quality Review, `plan new`, Coordinator `launch`, and the Architect Queue's and meeting's starts.
- **Files.** `src/coordinator/cli.py`, `architect.py`, `actions.py` (none is in `routing.BUS_FILES`, so Landing records no Diagram Debt), `roles/maintainer.md`, `.claude/skills/coordinate/SKILL.md`, `.claude/skills/overwatch/SKILL.md`, CLAUDE.md, FAILURES.md, tests. No bus op, bus state, or job changes.
- **Guards kept.** Nothing moved between processes; every check `spawn` made (Maintenance Effort, Roster name, Slot, Soft Limit) is unchanged and runs after the new Task check.

## Live state migration

None: no state is read, written, or reshaped.

## How it was tested without live state

- `mise run test` in this worktree: all passed.
- [tests/test_workers.py](../tests/test_workers.py): spawn with no, empty, or blank Task is refused before the bus records the agent or a pane starts; `--task` with `--task-file` is refused; `--task-file` and `--task` each deliver one message ending with the Task; the parser takes both flags; `coord maintainer` passes `MAINTAINER_TASK`.
- [tests/test_harness.py](../tests/test_harness.py): `harness start` and `harness audit` send exactly one message holding the brief and the Task.
- [tests/test_architect_agent.py](../tests/test_architect_agent.py): `architect start` sends one message ending with `architect.MEETING`.
- [tests/test_actions.py](../tests/test_actions.py): the existing parser test runs the `spawn` tool's new `task` and `task_file` through `cli.parser`.
- No code from this worktree ran against the main checkout's `tmp/`, the live bus, or Herdr.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-launchtask` and effort `maintenance:bus-repair`.
2. **Briefs and skills (nobody).** Landing's `files` change tells the Maintainer to re-read roles/maintainer.md, Coordinators the coordinate skill, the Overwatcher the overwatch skill, and every agent CLAUDE.md.
3. **Restart the web server so the `spawn` tool takes `task` (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Open Sessions holding the MCP stream get `notifications/tools/list_changed` and list the new arguments with no restart; no agent is started, restarted, or resumed for it.
4. **Check the tool is served (Maintainer).** `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' http://127.0.0.1:8788/mcp | grep -o '"task_file"'` prints one match.
5. **Check an open Session got it (Maintainer).** At its next piece, the Maintainer calls `mcp__bus__spawn` with `task` in the one call and confirms with `mcp__bus__brief` that the worker's first message holds its piece and it never asks for it. Unchecked: a Session whose stream gave up keeps the old schema until its next start; the server still runs the new CLI, which refuses its taskless call with the message naming `--task`, so nothing starts without a Task.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-launchtask, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`, so the `task` arguments leave every open Session's tool list by notice.
3. **State (nobody).** None to undo.
