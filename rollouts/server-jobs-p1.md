# Rollout Plan: server-jobs, piece p1

Gap 1 of DESIGN.md's Server jobs: every agent start goes through the web server and is refused when the server is unreachable.

## What it does to the live system

- **Starts.** `herdr.start_agent` no longer runs `herdr agent start` in the caller's process: it asks the bus for the new server op `agent.start`, which only the web server runs (outside the bus lock, timeout 90 seconds), checking the Soft Limit there exactly as before.
- **Server down.** With no `tmp/bus/server.json` for a live pid, or a server that refuses the connection, every start (`launch`, `new`, `spawn`, `rotate`, `plan new|resume`, revive, `quality review`, `start` restores) is refused with `StartRefused`: "the web server is down, so no agent may start; the Overwatcher brings it back with `coord start`, then try again".
- **Exempt.** The Throttle's restart of the Overwatcher (`force=True`) still starts in its own process, with no server and no limit check. `coord start` is not refused: it brings the server up first, and the web server now takes the bus before binding the page's port, so `web.start`'s wait on that port means the bus is serving before any restore.
- **Errors.** A Herdr error in the server (such as `agent_not_ready`) reaches the caller as a `HerdrError`, so `start_in_pane`'s folder-trust handling works as before.
- **Window after Landing.** Until the web server restarts (step 2), it runs the old code, which has no `agent.start` op, so every start is refused with "the bus has no op agent.start". Step 2 follows Landing at once.
- **Docs.** CLAUDE.md's Throttle bullet says how starts reach the server.

## Live state migration

None: no state is added or changed; the op reads `throttle.level` as before. No dry run needed.

## Bring-up after Landing (run from the main checkout)

Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-p1`.
2. **Web server (Maintainer).** The op lives in the server process: `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **Check through the server (Maintainer).** `mise run coord -- web start` prints `already running` with the new pid; the next real start (the next Maintenance Agent spawn) starts normally, and `mcp__bus__where` shows that agent `running`. No test agent is started for this alone.
4. **Check the refusal (Maintainer).** Not run live: stopping the server to test it would refuse every start system-wide; tests cover it (below).

## How it was tested without live state

- `mise run test`: 451 passed, on a private bus (`tests/conftest.py`), failing on any real Herdr call.
- **tests/test_start.py:** a real bus server in the test process, reached over HTTP: a start goes through it and runs `herdr agent start` with the same arguments as before; a soft level makes the server refuse it; a Herdr error comes back as a `HerdrError`, not a refusal; with no server, a start is refused naming `coord start` and Herdr is never called; a server port that refuses the connection is `ServerDown`; the forced Overwatcher restart starts with no server.
- **tests/test_limits.py:** the existing Soft Limit refusal and forced restart still pass, now through the server op on the test's own bus.
- **tests/test_web.py:** `web.start` still waits on, and stops, the detached server.
- **Live reads only:** nothing from this worktree ran against the live `tmp/` or bus; only `coord doing` ran, from the main checkout's landed code.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout, `git revert --no-edit <commits of maint/server-jobs-p1, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **State (nobody).** Nothing was written to state, so nothing to put back.
