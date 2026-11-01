# Rollout Plan: bus-repair, piece land-judge

DESIGN.md gap 16, step 1: one fit-to-land judge, `candidate.check(worktree, role)`, which `ready_check` and Landing's first phase both call. Landing design review (tmp/maintenance/bus-repair/reviews/review-landing.md), finding 2, first half (no state change; the approval on the bus is step 2).

## What it does to the live system

- **New module [candidate.py](../src/coordinator/candidate.py):** `check` returns the branch, head, main, base, commits past main, and two lists of findings, each with its fix: `problems` (not a linked worktree, mid-rebase or another half-done git operation, detached head, uncommitted files, a Harness Agent's paths outside `harness.PATHS`) and `stale` (behind local main, no commits past it). `ready` (ready_check) refuses on both; `fit` (Landing's first phase) refuses on `problems` only, since Landing rebases. Every refusal is `LandError` kind `worker`, as before.
- **Moved out of system.py:** `unclean`, `UNFINISHED`, `UNSAVED_SHOWN`, and `ready` now live in candidate.py; `system.landing` calls `candidate.fit` instead of its own linked-worktree and unclean checks.
- **Moved out of cmd_land:** the Harness path rule. `cmd_land` passes the worker's Roster role to `system.land`, which carries it to the committer as the land arg `role`; the judge applies it inside the main lock. Nothing in `cmd_land` judges a branch.
- **`ready_check` changes behavior in two ways:** it now refuses a Harness Agent whose branch strays from its paths (by its bus record's role), and refuses a checkout that is not a linked worktree. Every worker today builds in a linked worktree, so no worker that passed before is refused now except a straying Harness Agent.
- **Refusal text:** the Harness stray refusal reads `[worker] <worktree> is not ready to land: it changed paths a Harness Agent may not: <paths>; send it back; ...` (was `[worker] <agent> changed paths ...`). Every other refusal keeps its text.
- **Docs:** CLAUDE.md (Landing, Repair tools).

## Guards kept

Every check the old places made, and where it now reads from:

- Linked worktree (`system.landing`): `candidate.check`, used by both ready_check and Landing.
- Half-done git operation, detached head, uncommitted files (`system.unclean`, in both): `candidate.check`.
- On top of local main, has commits (`system.ready`): `candidate.check`'s `stale`, refused by ready_check only, as before.
- Harness paths (`cmd_land`, outside the lock): `candidate.check` with role `harness`, now inside the lock and in ready_check too.
- Live checkout clean, approved head, `since` on main (`system.landing`): unchanged, still in `system.landing` (live checkout is the Landing's, not the branch's; the approval moves in step 2).

## Live state migration

None: no bus state changes shape. The committer's `land` change takes one new optional arg, `role`.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-land-judge`, effort `maintenance:bus-repair`, and the approved `head`. The land runs from the old `cmd_land` (the land's CLI process starts before the fast-forward), so it is judged by the old checks and passes no `role`, which the new `landing` defaults to none: this land itself is fine, and the next land runs entirely new code.
2. **Check no run is live (Maintainer, needs `mcp__bus__run_list`).** `mcp__bus__run_list` with `live` true shows none.
3. **Restart the web server, so `ready_check` (run in the server) uses the judge (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. No bus tool is added or changes its parameters, so no Session needs new tools; no agent is started, restarted, or resumed.
4. **Check (Maintainer, needs git read in the main checkout and `mcp__bus__ready_check`).** `git -C $MAIN log --oneline -3` shows the landed commit; `mcp__bus__ready_check` naming any running worker answers as before (or refuses naming the same findings).

## How it was tested without live state

- `mise run test` on conftest's private bus and temp git repos: 869 passed.
- tests/test_candidate.py, through `candidate` only: a clean branch has no findings; each problem (uncommitted file, detached head, Harness stray path) refuses both `ready` and `fit` with kind `worker`; a Harness branch inside its paths and any other role anywhere is fit; the main checkout is never a candidate; behind main or nothing past main is `stale`, refused by `ready` only. One end-to-end test: a Harness Agent's stray branch is refused by `repair.ready_check` (role from its bus record) and by `cmd_land` (role from its Roster) as `[worker]`, main untouched, ready mark cleared.
- tests/test_harness.py: the old cmd_land stray test is replaced by the above; fakes of `system.land` in test_core, test_plans, test_reporting, test_workers, and test_harness take `role`.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back.
