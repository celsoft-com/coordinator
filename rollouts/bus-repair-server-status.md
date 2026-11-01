# Rollout Plan: bus-repair, piece server-status

One answer to "is the web server up": `server.status()`, from findings 1, 2, 3, 6, and 7 of the web restart design review (`tmp/maintenance/bus-repair/reviews/review-web-restart.md`). The restart hand-off order (finding 4) and the Watcher loops (finding 5) are left to later pieces.

## What it does to the live system

- **New module [server.py](../src/coordinator/server.py).** `status()` returns UP, RESTARTING, STARTING, or DOWN with why, the pid, both ports, whether the page port listens, and the pane. It reads only server.json, the bus lock, the start lock (`tmp/web/start.lock`), `tmp/web/place.json`, and the ports: no bus read, so it never waits.
  - **UP:** the server server.json names (pid alive, bus lock held) answers a bus op within `PROBE_SECONDS` (2).
  - **RESTARTING / STARTING:** the start lock is held by `a web restart` / `a web start`, not past `RESTART_SECONDS` (75); or a process holds the bus lock unpublished.
  - **DOWN:** anything else, including a published server whose bus port does not answer (a resetting port, or a stopping server).
- **"A restart is planned" is the start lock held.** The `server_restart` bus mark, `web.planned`, `web.restarting`, and the `ended` keeping are gone; `web restart` writes no bus state.
- **Removed or folded in:** `bus.running`, `bus.alive`, `web.running`, `web.down`, `bus.Local.coming_up`, `busserver.answers`, `web.holder` (lsof plus ps), `web.server()`. `web.starting` moves to `server.starting`, `web.RESTART` to `server.RESTART`.
- **Server found by server.json's pid** while it holds the bus lock (`server.published()`, used by `Client.route` and `web stop`), so a pid recycled after a crash is never routed to. The server removes server.json as it stops (`bus.unpublish`, in `web.serve`'s finally), only while it names its own pid.
- **Where it runs moves off the bus:** `web start` records pane, port, and local in `tmp/web/place.json` (`server.record`, `server.place()`) instead of the bus `server` key. `web.where()` reads the old bus record only while place.json does not exist yet (the first restart after Landing).
- **Client outcomes:** `Remote.call` maps every transport outcome to `Busy` (nothing ran: refused, or reset before the request was sent), `Unanswered` (may have run), or `Refused` (an error answer, including an HTTP error with no JSON body, which used to raise KeyError or ValueError). `ServerDown` is raised in `Client.call` alone, at once, for a server op while `status()` is DOWN; a non-server process's `Local` now raises `Busy` for a server op and leaves the decision to the Client.
- **`web start`** is started only once its page port listens and its bus answers (the check `restart` made, now for both).
- **herdr:** `start_agent` and `start_refusal` share one mapping (`herdr.not_served`).
- **Callers moved:** the Stop hook (`hook.server_down`, `hook.watchers`), `coord overwatch`'s `server=down` (`watch.server_lines`), and `web follow` read `server.status()`. `hook.py` no longer imports `web`.
- `server.py` is added to `routing.BUS_FILES`. No new op or MCP tool. This Landing records Diagram Debt, which the Architect Queue handles by itself.

### Guards kept (role rule 18)

| Old check | Where it reads now |
|---|---|
| `web.running`: page port listens | Reported as `status().page`; UP is decided by the bus answering |
| `web.planned`: mark not ended, pid alive | Start lock held; the kernel drops it when its holder dies |
| `web.planned`: not past `RESTART_SECONDS` | `server.start_holder` drops a holder past `RESTART_SECONDS`, from the time mainlock writes |
| `Local.coming_up`: bus lock held unpublished | `status()` STARTING |
| `web.holder`: port held by something not `coord web` | `web start` refuses a listening page port with no published server |
| `busserver.answers` self-check before the page opens | `server.answers`, same check |
| restart leaves its mark unended when the new bus does not answer | `start_held` refuses; once the restart exits its lock is free, and `status()` reads the unanswering server as DOWN |
| `Remote`: other URLError on a server op is `ServerDown` | `Busy`, then `Client.call` asks `status()` |

## Live state migration

None needed.
- **server.json:** same shape (`pid`, `port`); the running server's record is read as before.
- **Bus `server` key:** no longer written; read once by `web restart` (through `web.where()`) to find the pane before place.json exists. Left in place, unused after that.
- **Bus `server_restart` key:** no longer read or written; a leftover value is ignored.

Mixed versions between Landing and bring-up:
- **The old server keeps running.** New-code clients (hooks, MCP action tools, CLI) find it by server.json and its bus lock, as before, and `status()` reads it UP.
- **Old-code Watchers** (the Overwatcher's `coord overwatch` and `web follow`) still use the old `web.down()`, which knows only the `server_restart` mark. The new `web restart` writes no mark, so an old Watcher would print one false `server=down` / `web=down` during a restart. Bring-up therefore restarts the Watchers before the web server.
- **The old server stopping** leaves its server.json behind (old code has no unpublish). New code ignores it, since its pid is dead and the new server overwrites it.

## How it was tested without live state

- `mise run test`: full suite, 876 passed before the docs commit. Every test runs on conftest's sandbox bus and per-test `tmp/web` paths (`server.WEB`, `START_LOCK`, `PLACE` patched in `private_bus`).
- [tests/test_server.py](../tests/test_server.py), one case per window FAILURES.md names:
  - a page served while its bus port resets every connection is DOWN;
  - a server holding the bus unpublished is STARTING;
  - a restart holding the start lock in another process is RESTARTING, and DOWN once that process is SIGKILLed;
  - an old server alive after hand-off, published but not answering, is RESTARTING while the lock is held and DOWN after;
  - a recycled pid in a record left behind is no server, and the client routes to the file;
  - a start lock held past `RESTART_SECONDS` no longer hides an outage;
  - `status()` returns within a second while the bus is held unpublished;
  - a server op waits during a planned restart and is refused as `ServerDown` at once (under 2 seconds, not the 30-second wait) only once it ends, with `start_agent` and `start_refusal` giving the same text;
  - a table of `Remote.call` outcomes: refused, reset after the request, reset mid-reply, timeout, 409 with an error, 500 empty, 500 HTML; each is exactly `Busy`, `Unanswered`, or `Refused`.
- [tests/test_restart_repeat.py](../tests/test_restart_repeat.py): 20 real `web restart`s of real `web.serve` processes on spare ports and a sandbox bus, with a thread reading `status()` every 50 ms that must never see DOWN, and each restart must end UP.
- [tests/test_web.py](../tests/test_web.py) starts, stops, and restarts a stub server ([tests/stub_server.py](../tests/stub_server.py)) that holds the bus lock, answers bus ops, publishes server.json, and unpublishes on SIGTERM; the restart is RESTARTING at its start and UP after.
- `tests/repro/restart_reset/driver.py` now points `server`'s paths at its sandbox too, so running it never touches the live start lock or place.json.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-server-status`, effort `maintenance:bus-repair`, and the approved head.
2. **Restart the Overwatcher's Watchers onto the new code first (Overwatcher).** Stop its `coord overwatch` and `coord web follow` Monitors (TaskStop) and start them again under Monitor: `mise run coord -- overwatch`, `mise run coord -- web follow`. Done before step 3, so no old-code Watcher reads the restart as an outage. Coordinators' `coord watch` Watchers do not read server status and are restarted by the Landing's usual `files` notice.
3. **Restart the web server onto the new code (Maintainer).** `mise -C $MAIN run coord -- web restart`. It must print `"web": "restarted"`. It reads the pane from the old bus record, then writes `$MAIN/tmp/web/place.json`.
4. **Check (Maintainer).**
   - `test -f $MAIN/tmp/web/place.json && cat $MAIN/tmp/web/place.json` names the web pane.
   - `mise -C $MAIN run coord -- jobs` shows every job `running`.
   - Run `mise -C $MAIN run coord -- web restart` once more, then ask the Overwatcher (`mcp__bus__send`) whether its `web follow` printed `web=down` or its `coord overwatch` printed `server=down` between `web=stopped` and `web=serving`. Neither may.
   - The MCP tools need no restart of any Session: no tool changed, and the web restart keeps every open stream reconnecting as before.

## Rollback

1. **Revert (Maintainer, in a fresh Maintenance Agent's worktree, landed by the Overwatcher).** `git revert <the piece's commits>` on a branch from main, `mise run test`, then `mcp__bus__land` as in step 1.
2. **Watchers first (Overwatcher).** As in bring-up step 2, so old-code Watchers run before the old-code restart. The new-code restart writes no mark, but the reverted restart does, so the order matters less here; it keeps both sides on one version.
3. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The old code reads the bus `server` record for the pane. If this piece's start opened a new tab, that record still names the old pane, and the old code opens a new tab beside the Overwatcher, which is harmless.
4. **State (Maintainer).** `rm $MAIN/tmp/web/place.json` (unused by the old code; removing it keeps a later re-landing from reading a stale pane). The bus needs nothing: the old code finds no `server_restart` mark and reads that as no restart.
