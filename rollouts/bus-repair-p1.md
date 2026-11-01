# Rollout Plan: bus-repair, piece p1

## What it does to the live system

- **land works again:** `system.land` no longer calls the removed `reload_hints`, so tests, fast-forward, install, push, routed files change, piece log, and retirement all run.
- **Branch already on main:** `land` skips tests and merge, then installs, pushes, routes, logs, and retires as usual.
- **`land <agent> --since SHA`:** finishes a landing that crashed after its fast-forward, treating everything after SHA as what landed.
- **Released workers:** `land` finds a worker off the Roster by its bus record, and a `released` agent may now move to `retired`.
- **Worktree without a Herdr workspace:** `retire` removes it with `git worktree remove`, which refuses uncommitted work.

## Live state migration

- **None.** No bus or file format changes; the only state touched is through existing ops (journal, publish, agent.state, roster discharge).

## Bring-up, run by the Overwatcher from the main checkout

The running `coord` process imports the old `system.py` before it fast-forwards, so landing this piece crashes once more after its fast-forward, exactly like ownership-p1; step 2 finishes it with the new code. Main is at c63c2e4 before step 1; check with `git -C /Users/seanodell/Development/repos/seanodell/coordinator rev-parse --short HEAD` and use that value in step 2 if it differs.

1. `mise run coord -- --maintenance bus-repair land bus-repair-p1` (expect `NameError: reload_hints` after the fast-forward).
2. `mise run coord -- --maintenance bus-repair land bus-repair-p1 --since c63c2e4` (install, push, routes the files change, retires bus-repair-p1).
3. `mise run coord -- web stop && mise run coord -- web start` (the web server holds the bus and the old Lifecycle `MOVES`; without the restart a released worker cannot move to `retired`).
4. `mise run coord -- --maintenance ownership land ownership-p1 --since d628402` (finishes ownership-p1: install, push, routes c63c2e4's files change, logs Plan ownership piece p1, exits its Claude, removes workspace w2X, deletes maint/ownership-p1).
5. `mise run coord -- --maintenance message-bus land message-bus-build` (branch maint/message-bus is d628402, already on main: no tests, no commits, removes its worktree with git, deletes the branch).
6. Check:
   - `mise run coord -- where ownership-p1` and `mise run coord -- where message-bus-build` show `retired`.
   - `git branch --list maint/ownership-p1 maint/message-bus maint/bus-repair-p1` prints nothing.
   - `git rev-parse --short HEAD origin/main` prints the same commit twice.
   - The ownership and message-bus Maintenance pages show no worker; the ownership Journal has `landed` with piece p1.
7. If step 5 reports `"worktree"` missing, the git removal was refused: run `git -C /Users/seanodell/Development/worktrees/maint/message-bus/seanodell/coordinator status`, and close its Herdr pane w2T:p1 with `herdr pane close w2T:p1` if it is still open.

## How it was tested without live state

- **tests/test_land.py:** builds a temp main repo with a bare origin and a worker worktree, patches `ROOT`, fakes only `mise` (tests and install) and Herdr, and runs `cli.cmd_land` for real: full land, finishing with `--since` after a manual fast-forward, a branch already on main, a released worker known only to the bus, and refusals.
- **Proof it catches the crash:** putting the `reload_hints` call back fails `test_land.py` with the same `NameError`.
- **Live reads only:** I read `tmp/bus/state.json` (no code run against it) to find the two workers' records; no `coord` from this worktree touched the live bus or `tmp/`.
- **`mise run test`:** 404 passed.

## Rollback

- **Code:** `git -C /Users/seanodell/Development/repos/seanodell/coordinator revert --no-edit <this piece's commits, newest first>`, then `mise run coord -- install` and `git push origin main`; land is then broken again exactly as before.
- **State:** retired workers stay retired; to bring a worktree back, `git -C /Users/seanodell/Development/repos/seanodell/coordinator worktree add <its path> -b <its branch> main` (each branch equalled main, so nothing is lost).
