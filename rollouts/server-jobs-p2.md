# Rollout Plan: server-jobs, piece p2

Gap 2 of DESIGN.md's server-jobs safe order: the web server runs in its own Herdr pane, recorded on the bus, and a down server is caught in code.

## What it does to the live system

- **Web start.** `coord web start` no longer spawns a detached process. It opens the server in the pane it last ran in when that pane is back at a bare shell, else in a new `web` tab in the Overwatcher's workspace (found from the Overwatcher's pane on the bus, whoever runs the start), types `cd <main checkout> && mise run -q coord -- web serve --port 8787 2>&1 | tee -a tmp/web/events.log` there (`herdr pane run`), and records `{pane, port, local, at}` on the bus under `server`. It waits up to 30 seconds for the port.
- **Web stop.** Sends SIGTERM to the `coord web` process holding the port (`web.holder`, as before) and leaves the pane recorded, so the next start reopens the server there.
- **Up or down.** `web.running()` is the one check: something answers the recorded port. `tmp/web/server.json` is no longer read or written.
- **Watcher.** `coord overwatch` prints `server=down pane=<pane> run="mise run coord -- web start"` once per outage.
- **Stop hook.** The Overwatcher's Stop hook, once per stop and even while paused, says the web server is down and names `mise run coord -- web start` and the pane.
- **Unchanged.** `coord start` and `coord shutdown` call the same `web.start` and `web.stop`; `web follow` still tails `tmp/web/events.log`.
- **Docs.** CLAUDE.md (Web Page, Watchers) and the overwatch skill.

## Live state migration

None needed: the new bus key `server` is written by the first `web start`, and old code never reads it. The stale `tmp/web/server.json` is removed in bring-up step 4; new code ignores it.

I dry-ran the code on a copy, never the live `tmp/`. I copied the main checkout's `tmp/bus` to my scratchpad and deleted the copy's `server.json` and `lock`. Then I ran this worktree's `src` with `COORD_BUS_DIR=<copy>/bus` and an empty `COORD_AGENT_TOKEN`, twice, reading `web.server()`, the Overwatcher's pane, its workspace through `herdr pane get` (read-only), `web.listening(8787)`, and `web.holder(8787)`. Both runs returned the same results:

- `server` was empty.
- The Overwatcher's pane was `w2D:p3`, in workspace `w2D`.
- The port was up, and `holder` returned the live detached server's pid 5617, so `web stop` reaches the old process.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-p2`. Landing tells the Overwatcher to re-read the overwatch skill and CLAUDE.md.
2. **Watcher (Overwatcher).** Stop its running `coord overwatch` Monitor task and start `mise run coord -- overwatch` again under the Monitor tool (timeout_ms 1800000), so the Watcher runs the landed `server_lines`.
3. **Move the server into its pane (Maintainer).**
   1. Run `mise -C $MAIN run coord -- web stop`. It should print `{"web": "stopped", "pid": <old pid>, "pane": null}`.
   2. Once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, run `mise -C $MAIN run coord -- web start`. It should print `{"web": "started", "pane": "w2D:p<N>", ...}`.
   3. While the server is down (a few seconds), MCP bus calls and the waker pause, and the Watcher prints one `server=down` line.
4. **Stale file (Maintainer).** `rm $MAIN/tmp/web/server.json`.
5. **Check (Maintainer).**
   - `mise -C $MAIN run coord -- web start` prints `"already running"` with the same pane.
   - `herdr pane process-info --pane <that pane>` shows the `coord web serve` command, not a bare shell.
   - `mcp__bus__whoami` answers, so the bus is back.
   - `mise -C $MAIN run coord -- web follow` (run briefly) prints new lines.
   - Ask the Overwatcher to confirm its Watcher printed exactly one `server=down` during step 3 and nothing after.

## How it was tested without live state

- `mise run test`: 448 passed, on a private bus (`tests/conftest.py`), failing on any real Herdr call; a new autouse fixture makes `web.running` up by default, so no test reads the live server's port 8787.
- **tests/test_web.py:** a real stub server is started through a fake `herdr.run_in`; the test covers the following.
  - Start opens a `web` tab and records the pane on the bus.
  - A second start reports already running.
  - Stop kills the server and keeps the pane.
  - Start again reuses the bare pane with no new tab.
  - With the pane gone, start opens a tab in the Overwatcher's workspace from its pane on the bus, even when the caller's own workspace is set.
  - A foreign process on the port is refused.
  - `web.running` follows the recorded port.
- **tests/test_core.py:** the overwatch Watcher prints `server=down` once per outage across two outages, and nothing while up.
- **tests/test_hook.py:** the Overwatcher's Stop hook names the pane and `mise run coord -- web start`, once per stop, also while paused, never to a Coordinator, and stops once the server is up.
- **Live reads only:** `herdr pane get` on the Overwatcher's pane and `lsof`/`ps` on port 8787, plus one throwaway tab in my own workspace to check that `herdr pane run` types into the shell; I closed that tab.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout, run `git revert --no-edit <commits of maint/server-jobs-p2, newest first>`, then `mise run test`.
2. **Server (Maintainer).** Run `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. The old code detaches the server again and writes `tmp/web/server.json`. The `web` tab stays at a bare shell, harmless, and `coord close-pane` does not cover it.
3. **Watcher (Overwatcher).** Restart `mise run coord -- overwatch` under Monitor.
4. **State (nobody).** Old code ignores the bus key `server`.
