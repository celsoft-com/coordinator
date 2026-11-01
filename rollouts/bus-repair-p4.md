# Rollout Plan: bus-repair p4

Every agent action is a bus MCP tool, the Overwatcher can restart itself in place, and the Architect is held to its tools like a Coordinator. The handed-off Planner fix of this piece already landed through bus-repair gap6 (`7b26e2e`) and is not in this branch.

## What it does to the live system

- **Bus MCP tools.** `tools/list` adds one tool per agent action (`actions.ACTIONS`: report_set, hold, decide, note, resolve, doing, spawn, tell, brief, choose, approve, plan_ask, plan_handoff, plan_answer, plan_tell, land, restart_overwatcher, architect_save, architect_start, architect_stop, and the rest), served from `busserver.LOCAL` beside the repair and Architect tools. A call is checked for role, Effort, and lead in the server, then runs the landed CLI from the main checkout as a child of the web server, with the caller's token, pane, and Effort; it holds no bus lock while it runs. LOCAL tools now get the caller's token in their caller record (repair and Architect tools ignore it).
- **Overwatcher restart.** `restart_overwatcher` (tool) and `coord restart-overwatcher` (CLI) start a detached process that waits up to 10 minutes for the Overwatcher's turn to end, ends its Session through `ending.end` (`/exit`, SIGTERM fallback), starts `claude ... --resume <its Session>` in its own pane with its Agent Table flags (`force`, past the Soft Limit), and briefs it through the bus; a failure is raised to it as a Failure. `adopt` on the Overwatcher now points at it instead of at Sean.
- **Guard.** A Coordinator's or the Architect's `coord` command other than a Watcher is refused, naming the tool (page flags such as `--architect` or `--maintenance <slug>` no longer leak into the name); a Planner's and the Architect's shells are read-only. Takes effect at Landing, as hooks do.
- **Hook and message text.** The Stop hook's report reminders, the Decision hooks' resolve lines, Harness Tasks, Sean's web answers to a Harness Agent or the Architect, routed pieces, reaped and exited notes, and the unsaved-DESIGN.md refusals name `mcp__bus__*` tools.
- **Docs.** CLAUDE.md, GLOSSARY.md, the overwatch and coordinate skills, and roles/maintainer.md, maintenance.md, planner.md, harness.md, architect.md name the tools by one rule (command words joined by underscores). FAILURES.md gains four entries.

## Live state migration

None: no bus or file state changes shape, and nothing is written at Landing. planner-architect, which this piece was to settle, is already `stopped` on the bus (checked with `mcp__bus__where`).

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. No running Session lists the new tools until its next start, since Claude Code lists a server's tools once at start, so the Maintainer uses the CLI here, for this rollout only.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-p4b`.
2. **Restart the web server so it serves the tools (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down.
3. **Check the tools are served (Maintainer).** `curl -s -X POST -H 'Host: 127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' http://127.0.0.1:8788/mcp | grep -o '"name": *"[a-z_.]*"' | wc -l` prints 82, and the output of the same call without `wc` names `report_set`, `restart_overwatcher`, and `architect_save`. Unchecked: run from a worktree Session only against a test server.
4. **Coordinators (Maintainer).** For each `coordinator` that `mcp__bus__where` shows running (none at the time of writing): `mise -C $MAIN run coord -- stop <slug>` then `mise -C $MAIN run coord -- launch <slug>`, which resumes its Session with the new tools; until then its Guard refuses `coord` commands, saying to ask for a restart.
5. **The Architect (nobody).** It is `stopped` at the time of writing, and every `architect start` is a fresh Session, so it gets the tools at its next start. If it is running at Landing, the Overwatcher runs `mise run coord -- architect stop` once Sean is done with it, then `architect start` when he wants it back.
6. **The Overwatcher (Maintainer).** `mise -C $MAIN run coord -- restart-overwatcher`; once its turn ends it is exited and resumed in its own pane (w2D:p3) with its Session. Check: `mcp__bus__where` shows overwatch `running` in w2D:p3 with Session 2f8f8916-b671-4ec3-8504-bc171bc9e495 (or the newer one if it has changed), and `mcp__bus__failures` has no `restart` Failure. Unchecked: it types into a live Herdr pane, which no test reaches.
7. **Workers (nobody).** Maintenance and Repo Agents (harness-attribution, bus-repair-listchanged) are not Guard-bound and keep working; they get the tools at their next start.
8. **The Maintainer (Overwatcher).** Once step 6 is done the Maintainer asks with `mcp__bus__send`, and the Overwatcher calls `mcp__bus__rotate` with `agent maintainer` when the Maintainer is idle.
9. **Docs (nobody).** Landing tells each running agent which changed briefs, skills, CLAUDE.md, and GLOSSARY.md to re-read.
10. **Check (Maintainer, after step 8).** `mcp__bus__report_show` with `effort bus-repair` returns the Maintenance Effort's report (a tool runs as its caller); `mcp__bus__doing` updates the Maintainer's card; `mcp__bus__failures` shows nothing new; the Web Page still renders and its health box shows fresh Watchers.

## How it was tested without live state

- `mise run test` (598 tests), every test on a private bus with Herdr faked; `tests/conftest.py` isolates Effort folders and fails any test that would run an action's CLI as a process from the main checkout.
- `tests/test_actions.py`: role and scope refusals, lead checks, Planner and Architect scoping, argument to CLI word mapping, every tool's command parsed by the real CLI parser (`cli.parser`), a tool run as its caller (token, pane, Effort in the env, JSON output parsed), an end-to-end `hold` through the MCP endpoint that runs the CLI in process against the test bus, and the Guard naming the tool for a Coordinator and the Architect.
- `tests/test_restart.py`: the restart is queued detached without the Overwatcher's token, waits for idle, ends it through `ending.end`, resumes with `--resume <session>` and `force`, and briefs; a turn that never ends raises a Failure.
- `tests/test_architect_agent.py` and `tests/test_repair.py`: the Architect's Guard refuses the CLI, and `adopt` names `restart_overwatcher`.
- Live state was only read, with `mcp__bus__where`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** In that worker's checkout, revert every commit of this piece, newest first: `git revert --no-edit $(git log --format=%H main --grep 'Plan bus-repair, piece p4' --since 2026-11-01 | tr '\n' ' ')`, then `mise run test`; check the list excludes `7b26e2e` (gap6), which stays.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **State (nobody).** Nothing to roll back.
4. **Sessions (Maintainer).** Agents started while the tools were live keep them listed until they exit; a call to a removed tool returns "no tool", and the reverted docs and Guard send them back to the CLI.
