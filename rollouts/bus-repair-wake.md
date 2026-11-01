# Rollout Plan: bus-repair-wake

Repair for Failure f6: no missed wake-up is raised for an agent that left its Lifecycle, and retire deletes a landed branch even for a re-attached worker.

## What it does to the live system

- **Waker.** `wake.plan` skips any agent it no longer wakes (Lifecycle not starting, running, or released; no pane; not Claude; or held by a pause or stop) before looking for missed wake-ups, so none is raised for it.
- **Leaving the Lifecycle.** Every `agent.state` move to a state the waker does not wake (stopping, stopped, exited, reaped, failed, retired, throttled, setting-up) drops the agent's pending wake-up record (`lifecycle.leave`), so a later start never finds an old one overdue. A move to retired also marks its unread routed changes (`files`, `lifecycle`, `report`, `failure`, `decision`, `brief`, `plan`) read with `dropped: "retired"`; messages from other agents stay unread. Stopped, exited, reaped, and throttled agents keep their Inbox for when they come back.
- **Landing.** `coord land` retires the Maintenance or Harness Agent before it publishes the landed files, so the worker is never told. The landed Journal entry now follows the retired one.
- **Retire.** `cli.retire` (used by land, `harness close`, and the `retire` Repair Tool) takes the branch from the bus record first, then a `worktree:` mode; a Roster `mode` of `attached` no longer hides it.
- **Docs.** CLAUDE.md (Wake-up, Maintainer) and a FAILURES.md entry.

## Live state migration

None needed: no new fields beyond `dropped` on messages, which old code ignores.

Dry run on a copy, never the live `tmp/`: I copied the main checkout's `tmp/bus` to my scratchpad, deleted the copy's `server.json` and `lock` so nothing could reach the live server, and ran the new `wake.plan` from this worktree's `src` with `COORD_BUS_DIR=<copy>/bus` and `COORD_AGENT_TOKEN` empty, twice. Both runs: no wake-up pending unacknowledged, and no missed wake-up to raise. The old missed record for bus-repair-p3 (w123) stays on the bus and is harmless.

## Bring-up after Landing (run from the main checkout)

Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-wake`. It retires bus-repair-wake and deletes `maint/bus-repair-wake`.
2. **Bus server and waker (Maintainer).** The waker and the `agent.state` op run in the web server process: `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **Stale branch (Maintainer).** `git -C /Users/seanodell/Development/repos/seanodell/coordinator branch -d maint/bus-repair-p3` (it equals main, so `-d` succeeds; `maint/bus-repair-p4` stays by design).
4. **Close f6 (Maintainer).** `mcp__bus__failure_close` with `{"id": "f6", "note": "repaired by bus-repair-wake: no missed wake-up for an agent out of its Lifecycle; landed branch deleted"}`.
5. **Check (Maintainer).** `git -C /Users/seanodell/Development/repos/seanodell/coordinator branch --list 'maint/bus-repair-*'` shows `maint/bus-repair-p4` only; `mcp__bus__failures` shows no `missed-wake` Failure for bus-repair-wake a minute after Landing; `mcp__bus__where` shows bus-repair-wake `retired`.

## How it was tested without live state

- `mise run test`: 435 passed, on a private bus (`tests/conftest.py`), failing on any real Herdr call.
- **tests/test_wake.py:** a wake-up typed to two agents, then one retired and one stopped: no missed Failure, both wake records gone, the retired agent's `files` change marked `dropped` and its message from another agent still unread, the stopped agent's Inbox untouched; an exited agent started again is woken fresh, not found overdue.
- **tests/test_repair.py:** a worker re-attached with mode `attached` has its landed branch deleted by `retire`, with real git on a temp main checkout.
- **tests/test_land.py, tests/test_workers.py:** land retires the worker before publishing, so it is not among those told.
- **Live reads only:** the live `tmp/bus/state.json` and `git branch`/`git worktree list` were read; the dry run above used a copy.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout, `git revert --no-edit <commits of maint/bus-repair-wake, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **State (nobody).** `dropped` marks on read messages and removed wake records need nothing; the old code treats them as read messages and as no pending wake-up.
