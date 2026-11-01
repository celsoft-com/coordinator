# Rollout Plan: bus-repair, piece land-rebase

Two fixes: Landing rebases a worker branch main has moved past, and `coord web stop` reports cleanly. Plus a test guard: any test leaving a server job thread running fails.

## What it does to the live system

- **Land.** When main has commits the worker branch lacks (an Architect `architect save`), `coord land` runs `git rebase -q main` in the worker's worktree, then the tests, then the fast-forward. A conflicting rebase is aborted, leaving the worktree on its old head with nothing changed, and refused as `rebasing onto main conflicts in <files>`. A branch already on main, or one main fast-forwards to, is handled as before.
- **Web stop.** Reads the server's pane from the bus before sending SIGTERM, so it prints `{"web": "stopped", "pid": <pid>, "pane": <pane>}` and exits 0.
- **Tests only.** tests/conftest.py fails any test that leaves a `job-*` thread alive; nothing in the live system changes for it.
- **Docs.** CLAUDE.md (Landing) and three FAILURES.md entries.

## Live state migration

None: no bus or `tmp/` state changes shape. Nothing was dry-run, since nothing migrates.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-land`. This landing runs the old land code, so the branch is rebased onto local main before it is reported; if main moved since, the Maintainer has the worker rebase again. Landing tells agents to re-read CLAUDE.md.
2. **Nothing to restart.** `coord land` and `coord web stop` run in a fresh process each time, so the landed code is what runs next; the web server is not restarted for this change.
3. **Check (Maintainer).** `git -C $MAIN log --oneline -1` shows `30c3824`'s subject, and the next landing after an Architect save fast-forwards without a refusal; the next `mise -C $MAIN run coord -- web stop` (at the next planned restart, not run for this check) prints `{"web": "stopped", ...}` and exits 0.

## How it was tested without live state

- `mise run test`: 471 passed, five runs in a row, on a private bus, with no real Herdr call.
- **tests/test_land.py:** on real temp git repos, a branch behind a DESIGN.md commit on main is rebased, tested, fast-forwarded, and its worker retired; a branch whose DESIGN.md edit conflicts with main's is refused naming DESIGN.md, the worktree is clean and on its old head, and no tests ran.
- **tests/test_web.py:** stop's kill replaces `bus.read` with one that raises, as a dying server does, and stop still returns the pane read before the kill.
- **tests/conftest.py guard:** a throwaway test starting an unbounded job failed with `server job threads outlived the test: job-leak`; removed after.
- No code from this worktree ran against the main checkout's `tmp/` or the live bus.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** In a worker worktree off main: `git revert --no-edit <this piece's commits, newest first>`, then `mise run test`; the Overwatcher lands it with `mise run coord -- --maintenance bus-repair land <worker>`.
2. **State.** None to restore.
