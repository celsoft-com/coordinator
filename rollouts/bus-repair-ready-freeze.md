# Rollout Plan: bus-repair, piece ready-freeze

Two bus findings from land run r28 (FAILURES.md, 2026-11-01): a worker changed its worktree after reporting ready, and a run was told `lost` and then its real result.

## What it does to the live system

- **Ready freezes the worktree** ([readiness.py](../src/coordinator/readiness.py)): a worker's passing `ready_check` on its own worktree records `ready: {head, at}` on its bus agent record (op `agent.ready`; only the worker itself or the system). While marked, the worker's Guard (`identity.refusal`, run by the PreToolUse hook in every spawned agent's settings from the main checkout's code) refuses any git command but a read, and Edit, Write, MultiEdit, or NotebookEdit on a file in its worktree, naming the head and how the mark is lifted. The bus is asked only for a call that would change something; an unreachable bus refuses nothing.
- **The mark clears** on a refused land (`cli.cmd_land`, a `LandError` or a Harness branch that strayed) with why, or through the new repair tool `ready_clear` (agent, why; the worker's lead or the Overwatcher, never the worker; also `coord repair ready_clear <agent> <why>`); op `agent.unready` tells the worker in its Inbox (type `ready-cleared`). A landed worker is retired, so its mark goes with it.
- **A run outlives a web restart** ([runs.py](../src/coordinator/runs.py)): inside a run, `actions.execute` runs the CLI through `runs.process`, in a session of its own (`start_new_session`) with stdout, stderr, and its exit code in `tmp/runs/<uuid>.out|err|code` beside its steps file, and its pid on the bus run (`run.detach` takes `pid` and `files`, new op `run.pid`). At server start `run.restarted` keeps a live run whose pid lives or whose `.code` exists (`runs.outlived`) and returns it under `kept`; `runs.adopt` puts it back in the server's running set (the same land stays refused), polls every second for its end, and gives its result; only a run with neither is `lost`, as before. `run.end` ignores a run already ended, so a draining old server's late answer is dropped and journaled nowhere. The files are removed once the result is on the bus. Outside a run `process` is plain `subprocess.run`, as before.
- **Bus files changed**: runs.py, repair.py, identity.py, bus.py, routing.py (BUS_FILES gains readiness.py), and the new readiness.py, so the land records Diagram Debt for the Architect Queue.
- **Docs**: CLAUDE.md (Repair tools, Long tool calls), GLOSSARY.md (Repair Tool), roles/maintenance.md (item 10), roles/maintainer.md (item 10), FAILURES.md.

## Guards kept

`runs` moved no job. The run guards stay: the same call refused while it runs (now also while an adopted run runs), still-running word and overdue Failure (an adopted run's `_watch` counts from its bus `at`), the land never killed (`UNTIMED`; a timed action's timeout now kills its whole session with `killpg`, where `subprocess.run` killed only the child).

## Live state migration

None needed: new keys only (`ready` on agent records, `pid` and `files` on runs). Dry run on a copy of the live bus, from this worktree:

- `cp $MAIN/tmp/bus/state.json $SCRATCH/bus/`, then a zsh script that unsets `PYTHONPATH VIRTUAL_ENV COORD_AGENT_ID COORD_AGENT_TOKEN`, sets `COORD_BUS_DIR=$SCRATCH/bus` (no `server.json` there, so the op ran under the copy's own lock), and runs `uv run --project <worktree> python dry.py`, which asserts `bus.DIR` is the copy and calls `run.restarted` twice.
- Pass 1: the copy's one live run, r30 (a land started by today's code, so no pid), was marked lost, exactly as today's code would. Pass 2: nothing live, `{"lost": [], "kept": []}`. Idempotent.
- So a run started before this lands has no pid and is still lost by a restart: step 2 below waits for no live runs.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-ready-freeze`, effort `maintenance:bus-repair`, and the approved `head`. The Guard change is live for every spawned worker at once (its hook runs main's code per call); nothing is marked until step 2, since `ready_check` runs in the web server.
2. **Restart the web server once no run is live (Maintainer).** `mcp__bus__run_list` with `live` true must be empty (a run from before this land has no pid and a restart would mark it lost); then `mise -C $MAIN run coord -- web restart`. That loads the new runs and readiness code and ops and sends every open Session `notifications/tools/list_changed`, bringing `ready_clear`. No agent is started, restarted, or resumed.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job running and ok; in your own Session, `ready_clear` is listed among the bus tools (the tool list refreshed by the notice).
4. **Check the freeze on the next worker (Maintainer).** When a worker next reports ready, `mcp__bus__worker_diff` as usual, and the bus record (`mcp__bus__where`, its entry) shows `ready` with the head it reported; before sending it back with fixes, `mcp__bus__ready_clear` with why, and its Inbox shows the notice.
5. **Check the next land's run (Maintainer).** The next land's run, listed by `mcp__bus__run_list`, carries `pid` and `files`; once it ends, `$MAIN/tmp/runs/` holds no `.out`, `.err`, or `.code` for it.

## How it was tested without live state

- `mise run test` after rebasing onto main (804ef9b): 846 passed, all on conftest's private bus and temp dirs.
- tests/test_runs.py: a real command in a run gets its own session, its pid and files on the run, and its files removed after; a failing command is refused with its stderr; a restart over a live process keeps the run, refuses the same land meanwhile, gives one `done` with one `land-done` Journal line once the result is written, and drops a late `run.end`; a result written before the restart is given, not lost; a dead pid with no result is lost.
- tests/test_readiness.py: which git commands change a worktree and which only read; edits count only inside the worktree; a worker's own passing `ready_check` freezes it (the lead's check does not), the Guard names the head and `ready_clear`, a read passes; only the lead or the Overwatcher clears it, never the worker, and the worker is told; only the worker marks itself; a refused land clears the mark and says why; `coord repair ready_clear`.
- The migration dry run above, on a copy.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`a run outlives a web restart`, `a worker's worktree is frozen`, and the docs commits), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then, with `mcp__bus__run_list` live empty, `mise -C $MAIN run coord -- web restart`.
3. **State:** none to undo: old code ignores `ready`, `pid`, and `files`. A worker left marked is unfrozen by the revert itself; tell it so.
