# Rollout Plan: architect-meetings, piece p3

Quiet meeting timeout: a meeting left waiting on Sean for 10 quiet minutes is ended by the server, with why recorded.

## What it does to the live system

- **New server job `quiet-meeting`.** Registered in `jobs.registry` beside the Throttle and the Reaper, every 60 seconds (`architect.QUIET_EVERY`), running `architect.quiet_step` in [architect.py](../src/coordinator/architect.py). No new loop.
- **Waiting on Sean (`architect.quiet`).** The Architect's bus record is `running` with a pane and no `dialog`, the Herdr mirror shows that pane `idle` or `done` (the Reaper's `AT_PROMPT`) with the Architect's own Session, and its last sign of life (`seen`, else `lifecycle_at`) is `QUIET_SECONDS` (600) old or more.
- **Not a review.** Any item with `state: running` in the bus's `architect_queue` means a Plan review (p4's definition: the Slot held with no running item is a meeting), so nothing is ended. Before p4 lands that key is absent, so every Architect Session counts as a meeting.
- **Checked twice.** Due on the cached mirror, then again on `mirror.refresh()` and a fresh bus record before acting, as the Reaper does.
- **Ends through p2's `finish`, so through `ending.end`.** `/exit`, SIGTERM fallback, Lifecycle `stopping` then `stopped` with `quiet meeting: waited on Sean <N> minutes`, Journal `ended` (or `end-failed`) on the Architect page.
- **Never with unsaved DESIGN.md edits.** `git status --porcelain -- DESIGN.md` in the main checkout not empty keeps the Session and logs `quiet-unsaved` on the Architect page's Journal, once per quiet spell (keyed by the `seen` it was quiet since); saving is the Architect's own, so no Decision for Sean.
- **Brief.** [roles/architect.md](../roles/architect.md) rule 18 says a quiet meeting is ended after 10 minutes unless DESIGN.md is unsaved, so save before waiting on Sean.
- **Health box.** `coord jobs` and the Web Page show a third job, `quiet-meeting`.
- **Diagram Debt.** `jobs.py` is a bus file (`routing.BUS_FILES`), so this Landing records a debt and messages the Architect.
- **Docs.** CLAUDE.md, Architect bullet.

## Guards kept

No job moved. The Reaper is unchanged and still never reaps the Architect (`lifecycle.NEVER_REAPED`); `architect_end` and `architect stop` are unchanged.

## Live state migration

None: no state shape changes; the job only reads `agents.architect`, `herdr`, and `architect_queue`, and writes through existing ops.

Read-only checks run from this worktree Session:
- `git -C $MAIN status --porcelain -- DESIGN.md` printed nothing, so DESIGN.md is clean today.
- `mcp__bus__where` shows `architect` `running` in pane `w2D:pY`: if it has sat quiet at its prompt 10 minutes when the server restarts, the job ends it within a minute. That is the intended behavior; the next start is fresh.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect-meetings land architect-meetings-p3`.
2. **Restart the web server so it runs the new job (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down.
3. **Check the job runs (Maintainer).** `mise -C $MAIN run coord -- jobs` lists `quiet-meeting` `running` with `ok: true` within a minute.
4. **Brief the Architect (nobody).** Landing's `files` change already tells it to re-read roles/architect.md; no restart is needed, since the job needs nothing from its Session.
5. **Check an end (Maintainer).** After the next quiet meeting: `mcp__bus__where` shows `architect` `stopped`, and the Architect page's Journal shows `ended` with `quiet meeting: waited on Sean <N> minutes`.

## How it was tested without live state

- `mise run test`: 502 passed, on a private bus (conftest), with no real Herdr call and no real signal.
- **tests/test_architect_agent.py.**
  - `quiet` is due only for a `running` Architect idle or done at its prompt in its own Session, with no Dialog, silent 10 minutes; not for working, blocked, a Dialog, `starting`, another Session in its pane, a failed mirror, a missing pane, a review, or 9 minutes.
  - `quiet_step` against a temp git repo: with DESIGN.md edited it keeps the Session twice and logs `quiet-unsaved` once; with a running `architect_queue` item it does nothing; saved and no review, it ends through `ending.exit_session`, the record ends `stopped` with the why, the Journal shows `ended` with `how: exited`, and a further step does nothing.
- **tests/test_jobs.py.** The registry lists `throttle`, `reaper`, `quiet-meeting`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p3, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`; the registry's start prunes the `quiet-meeting` entry from `jobs` on the bus.
3. **State (nobody).** Nothing to undo: an Architect `stopped` by the job is the same state `architect_end` leaves, and `quiet-unsaved` Journal entries are a record only.
