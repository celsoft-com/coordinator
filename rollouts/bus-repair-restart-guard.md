# Rollout Plan: bus-repair, piece restart-guard

`web restart` and `web stop` refuse, naming the run and its step, while a Landing or any change to main (`main.change`) is under way, decided in the server under the one lock a Landing run and a change take to start; `--wait SECONDS` waits instead. FAILURES.md, 2026-11-01, r41.

## What it does to the live system

- **New module [stopgate.py](../src/coordinator/stopgate.py):** the web server's stop gate, in-process state of the server only (nothing on the bus). Server ops `web.close` (who) and `web.reopen`. `web.close` is refused while anything is entered, naming each with its step; once closed, `enter` refuses every new one until the server exits (a new server starts open).
- **What enters it:** a Landing run (`runs.DETACHED`, so `land`) from `runs.call`'s registration through its result (`_over`), and an adopted Landing run after a restart (`runs.adopt`); every `main.change` op (`committer._change`) for its whole run. A land under a closed gate is refused as `[busy]`; any other change names the stop.
- **[web.py](../src/coordinator/web.py):** `stop(port, wait)` and `restart(port, local, wait)` close the gate first (`closed`), polling every `GATE_POLL` up to `wait`; refused as a SystemExit naming what is under way. A stop or restart that fails before its SIGTERM reopens the gate. A server with no `web.close` op (one from before this land) is stopped as before, so the first restart after Landing works.
- **CLI:** `coord web stop|restart --wait SECONDS`.
- **[restart.py](../src/coordinator/restart.py):** `coord shutdown` no longer cuts a Landing: when `web stop` is refused, the server stays up and its result's `web` says why.
- **routing.BUS_FILES** gains stopgate.py (a module that registers bus ops), so this land records Diagram Debt.
- **Docs:** CLAUDE.md (Web Page bullet), roles/overwatch.md, roles/maintainer.md, roles/maintenance.md (a restart step is just `web restart`, never a `run_list` check first), FAILURES.md.

## Guards kept

Not a moved job; `web stop` and `web restart` keep every check they made (start lock, handoff, old process exit, new server answering), and the gate comes before them.

## Live state migration

None: the gate is in-process server state, and no bus state changes shape.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-restart-guard`, effort `maintenance:bus-repair`, and the approved `head`.
2. **Check no run is live, this one time (Maintainer, needs `mcp__bus__run_list`).** `mcp__bus__run_list` with `live` true shows none, and no architect save or role save is in progress. The running server predates the gate, so this restart alone is unguarded.
3. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. No bus MCP tool is added or changed, so no Session needs new tools; no agent is started, restarted, or resumed.
4. **Check the guard is live (Maintainer, needs a shell in the main checkout), unchecked against the live server.** `mise -C $MAIN run coord -- web restart` again with nothing under way answers `restarted`; the next time a land runs, `mise -C $MAIN run coord -- web stop` refused names `the run land agent=<worker>: r<N>, <step>` (do not wait for one just to check).

From then on every Rollout Plan restart step is just `web restart` (add `--wait SECONDS` to wait out a Landing).

## How it was tested without live state

- `mise run test` on conftest's private bus (which serves server ops in the test's own process, so the gate is the test's): all pass.
- tests/test_stopgate.py, through `web.stop` and `web.restart` with server.json and SIGTERM faked: a stop refused while a land run is under way names the run id and its step, then stops once it ends; a closed gate refuses a land over MCP, a `main.change` land as `[busy]`, and a design save; a `main.change` under way refuses a restart; `--wait` waits for the land to end, and a wait that runs out says how long it waited; a restart that fails before its kill leaves the gate open; a server with no `web.close` op is stopped as before; with no server published nothing is closed.
- conftest reopens the gate around every test.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`web restart and stop refuse while a Landing`, and the docs commit), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then, with `mcp__bus__run_list` live empty, `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back.
