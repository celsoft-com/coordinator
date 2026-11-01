# Rollout Plan: bus-repair, piece landlock

Twice on 2026-11-01 `coord land` failed its fast-forward because `architect save` committed DESIGN.md on main during the Landing's test run, and once a rebase left an ignored `__pycache__` of a deleted directory that failed `test_install`.

## What it does to the live system

- **One lock on main.** `mainlock.hold(root, who, wait)` takes a flock on `<main checkout>/tmp/main.lock` and writes who holds it and since when.
- **Land holds it.** `system.land` holds it from its first check through install and push; it waits `system.LAND_WAIT` (30 seconds) for a save, then refuses: `main is held by an architect save since <time>; ...; land again once it is done`.
- **Save waits on it.** `architect.save` (CLI `architect save`, MCP `architect_save`) holds it only for its add and commit, waiting `architect.SAVE_WAIT` (600 seconds, longer than a full test run of about a minute and under `actions.TIMEOUT` of 900); past that it refuses naming the Landing and leaves DESIGN.md unsaved.
- **Why a flock, not a bus op.** The kernel drops it when the holder dies, so a crashed Landing never leaves main locked, and it works with the web server down.
- **Leftovers.** After its own rebase, land runs `git clean -fdX` on only the directories the rebase deleted outright (`system.clear_leftovers`); a directory still holding a tracked file, and anything untracked but not ignored, is never touched; it runs in the worker's worktree only, never the main checkout.
- **Files.** `src/coordinator/mainlock.py` (new), `system.py`, `architect.py`, tests, CLAUDE.md, FAILURES.md. No bus op, MCP tool, or bus state changes; none of these is in `routing.BUS_FILES`, so no Diagram Debt.
- **Old code lands this one.** `coord land` runs main's code before its fast-forward, so this Landing itself is unlocked; the lock applies from the next Landing.

## Live state migration

None: `tmp/main.lock` is created empty on first use, and no existing state is read or changed.

## How it was tested without live state

- `mise run test` in this worktree: 639 passed.
- New tests in [tests/test_land.py](../tests/test_land.py), each on a temp main checkout, origin, and worktree from the `live` fixture:
  - `test_an_architect_save_during_a_landings_test_run_waits_so_main_never_moves_under_it`: a real `architect.save` during land's test step is refused naming `the Landing of maint/demo-p1`, and land fast-forwards.
  - `test_land_waits_for_a_save_holding_main_then_refuses_naming_it`: land refuses while a save holds main, before any test runs.
  - `test_land_clears_ignored_leftovers_of_directories_its_rebase_deleted_before_testing`: a deleted directory's `__pycache__` is gone at test time, a kept directory's stays; it fails with the cleanup removed.
- No code from this worktree ran against the main checkout's `tmp/` or the live bus.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-landlock` and effort `maintenance:bus-repair`.
2. **No restart (Maintainer).** Land and save both run the landed CLI in a fresh process (`actions` runs `coord` from the main checkout), so the next of each uses the new code; the web server, Watchers, and every agent are left as they are.
3. **Git check (Maintainer).** `git -C $MAIN log --oneline -3` shows this branch's commits at main's head.
4. **Lock check (Maintainer).** The next Landing leaves `$MAIN/tmp/main.lock` existing and empty (`test -f $MAIN/tmp/main.lock && test ! -s $MAIN/tmp/main.lock`); while one runs, `cat $MAIN/tmp/main.lock` names it.

## Rollback

1. **Revert (Maintainer).** `git -C $MAIN revert --no-edit <fix commit> <docs commit> <rollout commit>` on a branch from a Maintenance Agent, landed by the Overwatcher like any change.
2. **State (Maintainer).** `rm -f $MAIN/tmp/main.lock` once no Landing runs; nothing else to restore.
