# Rollout Plan: architect-meetings, piece p4

Plan review queue: Architect work waits on the bus, and each item runs in a fresh Architect when no meeting holds the Slot.

## What it does to the live system

- **New bus state `architect_queue`** ({`ids`, `items`}), owned by [architect_queue.py](../src/coordinator/architect_queue.py), with ops `architect.queue` (read), `architect.next`, and `architect.started` (both refused to any agent; only the server job calls them).
- **How work enters.**
  - A Plan review: a Planner's `send` to `architect` queues one item for its Plan (`plan:<slug>`), unless one waits or runs for it. This is the existing path (roles/planner.md item 16), so there is still one.
  - Diagram Debt: never copied in. Open debt no run has covered is one item, built when read.
- **Architect stays in reach.** `routing.related` keeps the Architect in `talks_to` when it is out of its Lifecycle (stopped by `architect_end`, exited, reaped), and `send` to it is no longer refused for its own `stopped` Lifecycle. Sean's whole-system pause, or a pause or stop of the Architect page, still refuses.
- **New server job `architect`** in `jobs.registry`, every 15 seconds. Each look:
  - settles the running item: done once the Architect leaves its Lifecycle and its pane; taken but never started puts it back;
  - a debt run that ended with its debt still open raises a `debt-open` Failure to the Overwatcher, and that debt is not run again by itself;
  - when the Slot is free and nothing is paused, takes the next item (Plan reviews oldest first, then debt) and starts it with `architect.start(task=...)`; a refused start (Soft Limit, server op error, Slot full) puts it back with why.
- **Meetings.** The Slot held with no running item is a meeting: queued work waits until it ends.
- **Task text** names the Plan, the Planner, and `mcp__bus__architect_end` (landed with p2) to end once done. roles/architect.md says a Task-started Session does its one item and ends without asking Sean; roles/planner.md says its message queues a review.
- **One pane per Architect.** `architect.start` now closes every pane the last Architect had, by its Roster entry or its bus record, once no agent runs there, without waiting for Herdr to show a bare shell; a start right after a stop left the old pane as an empty tab (FAILURES.md, 2026-11-01). One still running by its bus record, even off the Roster, is reported `running`.
- **p3's quiet-meeting job** asks `architect.queue` whether the Architect is on queued work (`mode` `review`) instead of reading `architect_queue` raw, so the queue module stays its one owner; a review is never ended as a quiet meeting.
- **Web Page.** The Architect page gets an Architect card: Off, In a meeting with Sean, or Reviewing: <item>, and the queue.
- **Diagram Debt.** `routing.py`, `jobs.py`, and the new `architect_queue.py` (added to `routing.BUS_FILES`) are bus files, so this Landing records a debt and messages the Architect. That debt is itself the queue's first item once no meeting holds the Slot.
- **Docs.** CLAUDE.md (Architect Queue bullet), GLOSSARY.md (Architect Queue), roles/architect.md, roles/planner.md, FAILURES.md.

## Live state migration

None. `architect_queue` is created on the first Planner message or the first take; reading it creates nothing.

Dry run on a copy, never the live `tmp/` (Maintenance Agent, done):

- **How.** `cp $MAIN/tmp/bus/state.json $SCRATCH/copy/bus/state.json`, then `COORD_BUS_DIR=$SCRATCH/copy/bus COORD_AGENT_TOKEN= $MAIN/.venv/bin/python -I $SCRATCH/scripts/dry.py <this worktree>/src $SCRATCH/copy/bus/state.json`, which loads the copy into a dict and calls this worktree's `architect_queue._queue` and `_next` on it in memory. It saves nothing. `$SCRATCH` is this Session's scratchpad.
- **Run twice, same results.** Architect `running` in pane `w2D:pY`, holding the Slot; no open debt; no `architect_queue`; nothing paused. `architect.queue` gives `mode: meeting`, nothing waiting; `architect.next` gives `None`, so nothing starts while that Session runs.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect-meetings land architect-meetings-p4`.
2. **Restart the web server so the new ops and job run (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down.
3. **Check (Maintainer).**
   1. `mise -C $MAIN run coord -- jobs` lists `architect` as `running`, with a recent `last` and `ok`.
   2. `herdr tab list` (or the Overwatcher's workspace) shows no shell tab left by an earlier Architect; after the next Architect start, still exactly one Architect pane.
   3. The Architect page (`mise -C $MAIN run coord -- link`, then `#b-a-architect`): its Architect card shows In a meeting with Sean while the current Architect runs, and the queue lists the debt this Landing recorded. There is no CLI read of `architect_queue`; the page is the check.
4. **Check a run (Maintainer, once the running Architect has ended).** Within 15 seconds the Architect page shows Reviewing: Diagram debt d<N>, and `mise -C $MAIN run coord -- where architect` shows a new Session `starting` or `running`. When it ends itself with `architect_end`, the card shows Off.
5. **Tell the Overwatcher (Maintainer, through the bus).** Architect work now starts by itself when no meeting runs; a `debt-open` Failure means a debt run ended with debt still open, to be cleared with `diagram_clear` or a new `architect start`.

## How it was tested without live state

- `mise run test`: 516 passed after rebasing onto main with p2 and p3 landed, on a private bus (conftest), with no real Herdr call; `architect.start` is replaced in the job tests.
- **tests/test_architect_queue.py.**
  - A Planner's messages queue one review even while the Architect is stopped, and are delivered; a Maintainer's message queues nothing.
  - The job starts one item, holds the rest while it runs, and starts the next once the Architect leaves its Lifecycle; Plan reviews run before debt.
  - A meeting (Architect running, no item) holds the queue; an Architect out of its Lifecycle whose Claude still runs in its pane holds it too.
  - Debt is one item run once; still open after its run raises `debt-open` to the Overwatcher; newer debt is a new item.
  - A refused start puts the item back with why; an item taken but never started is taken again; a paused system starts nothing; agents may not call the job's ops.
  - The page shows Off, In a meeting, and Reviewing, and the queue.
- tests/test_jobs.py: the registry now lists `throttle`, `reaper`, `quiet-meeting`, `architect`.
- tests/test_architect_agent.py: a start right after a stop closes the old pane though it is not yet a bare shell, and closes the bus record's pane when the Roster entry is already gone, leaving one pane each time.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p4, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`; `coord jobs --prune` if `architect` still shows.
3. **State (nobody).** `architect_queue` left on the bus is never read by the old code. A review Session running at rollback ends with `architect_end` or `coord architect stop` (Overwatcher).
