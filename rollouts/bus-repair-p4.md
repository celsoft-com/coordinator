# Rollout Plan: bus-repair p4

Every agent action is a bus MCP tool, the Overwatcher can be restarted in place, and a handed-off Planner leaves its Lifecycle.

## What it does to the live system

- **Bus MCP tools.** `tools/list` adds one tool per agent action (`actions.ACTIONS`: report_set, hold, decide, note, resolve, spawn, tell, brief, choose, approve, plan_ask, plan_handoff, plan_answer, land, restart_overwatcher, and the rest). A call is checked for role, Effort, and lead in the server, then runs the landed CLI from the main checkout as a child of the web server, with the caller's token, pane, and Effort; it holds no bus lock while it runs.
- **Overwatcher restart.** `restart_overwatcher` (tool) and `coord restart-overwatcher` (CLI) start a detached process that waits up to 10 minutes for the Overwatcher's turn to end, types `/exit`, starts `claude --model <table model> --remote-control overwatch -n overwatch --resume <its Session>` in its own pane (`force`, past the Soft Limit), and briefs it through the bus; a failure is raised to it as a Failure.
- **Settled exits.** The waker loop gains `lifecycle.step`: with a fresh, ok mirror of Herdr, an agent `stopping` with no agent in its pane becomes `stopped`, and so does a `running` Planner whose Plan is past `draft`; `plan handoff` now moves the Planner to `stopping` as it queues `/exit`. On first run it settles planner-architect (see migration).
- **Guard.** A Coordinator's `coord` command other than `watch` is refused with the tool to use; a Planner's shell is read-only (`coord plan` is refused). Takes effect at Landing, as hooks do.
- **Hook and message text.** The Stop hook's report reminders, the Decision hooks' resolve lines, Harness Tasks, Sean's web answers to a Harness Agent, routed pieces, and reaped notes name `mcp__bus__*` tools.
- **Docs.** CLAUDE.md, GLOSSARY.md, the overwatch and coordinate skills, and roles/maintainer.md, maintenance.md, planner.md, harness.md name the tools by one rule (command words joined by underscores). FAILURES.md gains four entries.

## Live state migration

No state changes shape. The only live change is `agent.settle` moving planner-architect from `running` to `stopped` (its pane w2D:pS is a shell and Plan architect is past draft). Dry run on a copy:

- `cp /Users/seanodell/Development/repos/seanodell/coordinator/tmp/bus/state.json <scratch>/bus/` and `cp -R .../tmp/plans <scratch>/plans`.
- A script run in this worktree with `COORD_BUS_DIR=<scratch>/bus` set `bus._bus = bus.Local(<scratch>/bus/state.json, seed=False)` and `plans.PLANS = <scratch>/plans`, then called `lifecycle.step(<the copy's mirror time>)`.
- First run: `settled: ["planner-architect"]`, `planner-architect: running -> stopped`, nothing else changed. Second run: `settled: []`, nothing changed (idempotent).

## Bring-up after Landing (run from the main checkout)

No running Session has the new tools until its next start, since Claude Code lists a server's tools once at start; so the Maintainer's steps here use the CLI, run from `/Users/seanodell/Development/repos/seanodell/coordinator`, for this rollout only.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-p4`.
2. **Bus server and waker (Maintainer).** The tools and the settle step run in the web server process: `mise run coord -- web stop` then `mise run coord -- web start`.
3. **Planner settled (Maintainer).** Within 10 seconds, `mcp__bus__where` shows planner-architect `stopped`.
4. **Coordinators (Maintainer).** For each `coordinator` that `mcp__bus__where` shows running (none at the time of writing): `mise run coord -- stop <slug>` then `mise run coord -- launch <slug>`, which resumes its Session with the new tools; until then its Guard refuses `coord` commands, saying to ask for a restart.
5. **The Overwatcher (Maintainer).** `mise run coord -- restart-overwatcher`; once its turn ends it is exited and resumed in its own pane (w2D:p3) with its Session. Check: `mcp__bus__where` shows overwatch `running` in w2D:p3 with Session 2f8f8916-b671-4ec3-8504-bc171bc9e495, and `mcp__bus__failures` has no `restart` Failure.
6. **Workers (nobody).** Maintenance and Repo Agents (architect-p1, bus-repair-p3, harness-attribution) are not Guard-bound and keep working; they get the tools at their next start.
7. **The Maintainer (Overwatcher).** Nothing can rotate itself, so once step 5 is done the Maintainer asks with `mcp__bus__send`, and the Overwatcher calls `mcp__bus__rotate` with `agent maintainer` when the Maintainer is idle.
8. **Docs (nobody).** Landing tells each running agent which changed briefs, skills, CLAUDE.md, and GLOSSARY.md to re-read.
9. **Check (Maintainer, after step 7).** `mcp__bus__report_show` with `effort bus-repair` returns the Maintenance Effort's report (a tool runs as its caller); `mcp__bus__doing` updates the Maintainer's card; `mcp__bus__failures` shows nothing new; the Web Page still renders and its health box shows fresh Watchers.

## How it was tested without live state

- `mise run test` (485 tests), every test on a private bus with Herdr faked; `tests/conftest.py` now also isolates Effort folders.
- `tests/test_actions.py`: role and scope refusals, lead checks, Planner slug handling, argument to CLI word mapping, every tool's command parsed by the real CLI parser (`cli.parser`), a tool run as its caller (token, pane, Effort in the env), and an end-to-end `hold` through the MCP endpoint that runs the CLI in a child process against the test bus; the Coordinator Guard naming the tool.
- `tests/test_restart.py`: the restart is queued detached without the Overwatcher's token, waits for idle, exits, resumes with `--resume <session>` and `force`, and briefs; a turn that never ends raises a Failure.
- `tests/test_lifecycle.py` and `tests/test_plans.py`: a handoff moves the Planner to `stopping` and the step settles it; a starting Planner, an unasked exit, and a stale or failed mirror are never settled.
- The migration dry run above, on a copy of the live `tmp/`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout, revert every commit of this piece, newest first: `git revert --no-edit $(git log --format=%H --grep 'Plan bus-repair, piece p4' | tr '\n' ' ')`, then `mise run test`.
2. **Server (Maintainer).** `mise run coord -- web stop` then `mise run coord -- web start`.
3. **State (nobody).** planner-architect stays `stopped`, which is true (its pane is a shell); `plan resume architect` starts it again from there either way.
4. **Sessions (Maintainer).** Agents started while the tools were live keep them listed until they exit; a call to a removed tool returns "no tool", and the reverted docs send them back to the CLI.
