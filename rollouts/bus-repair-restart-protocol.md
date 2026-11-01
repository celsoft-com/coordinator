# Rollout Plan: bus-repair, piece restart-protocol

Finding 4 of the web restart design review (`tmp/maintenance/bus-repair/reviews/review-web-restart.md`): the restart protocol had no owner. Built on server-status, which is landed.

## What it does to the live system

- **One owner.** `start`, `stop`, `restart`, and `serve` (with `start_held`, `settle`, `closed`, `server_pane`, `server_command`, `serve_until_stopped`) move from [web.py](../src/coordinator/web.py) to [server.py](../src/coordinator/server.py). The restart order is written once, in server.py's docstring, five steps. web.py keeps the page, its request handling, `make_server`, and `follow`.
- **The stopping server withdraws first.** On SIGTERM the server's stop (`server._stopping`, which replaces `BusServer.hand_off`) runs in this order:
  - stops accepting on the bus port;
  - marks server.json `{"state": "stopping"}` (`bus.withdraw`, only while it names its own pid);
  - gives the listening socket to a restart holding the port;
  - drains the requests it already took (`server.DRAIN_SECONDS`, was `busserver.DRAIN_SECONDS`, still 10);
  - then closes the page port and exits; `bus.unpublish` still removes server.json at the end.
- **Routing.** `server.published()` never returns a stopping record, so `Client.route` sends every call under the lock (Busy, asked again for up to 30 seconds) until the next server publishes. `server.leaving()` names a stopping server.
- **Status.** `status()` reads a stopping server as DOWN `pid N is stopping`, or RESTARTING while a restart holds the start lock, as before.
- **Restart no longer waits on the old process.** The `exited()` wait is gone. Restart waits for the page port to close and for the old pid to stop being routed to: immediate for a server on this protocol, and until exit only for a server from before it (the live one, once).
- **Callers moved:** `cli.cmd_web` and `restart.shutdown` / `restart.start` call `server.*`. No op, MCP tool, or bus state changes. server.py and busserver.py are in `routing.BUS_FILES`, so this Landing records Diagram Debt, which the Architect Queue handles by itself.

### Guards kept (role rule 18)

| Old check | Where it is now |
|---|---|
| restart: page port closed within `START_SECONDS` | same loop, in `server.restart` |
| restart: old pid exited before any bus call of its own | not needed: no client is routed to a stopping server; for a pre-protocol server, the same loop waits until its pid is no longer published (its exit) |
| `serve_until_stopped`: hand-off runs before the page port closes | same, `serve` passes `_stopping` as `then` |
| `hand_off`: shutdown, give, drain | `_stopping`: shutdown, withdraw, give, drain |
| `busserver.start` publishes last, after its own port answers | unchanged |
| stop gate (`closed`, `_close_gate`) | moved unchanged |
| start lock around start and restart | unchanged |

## Live state migration

None. server.json gains an optional `state` key only while a server stops; a record without it is read as before. The running server (old code) never writes it.

Mixed versions between Landing and bring-up: the old server keeps running and new-code clients route to it by server.json as before. The one cross-version step is the bring-up restart below, where new-code `restart` stops an old-code server; the test `test_a_restart_replaces_a_server_from_before_the_protocol` drives exactly that.

## How it was tested without live state

- `mise run test`: full suite. Every test runs on conftest's sandbox bus and per-test `tmp/web` paths.
- [tests/test_restart_repeat.py](../tests/test_restart_repeat.py), end to end, 20 real restarts of real `server.serve` processes on spare ports and a sandbox bus, with the hand-off holder made slow and descriptor collection running:
  - a thread writes `bus.append(["probe"], n)` throughout; none fails, and the bus holds exactly the writes that succeeded, in order (none lost, none twice);
  - a thread reads `status()` every 50 ms: never DOWN;
  - the same thread records which pid `published()` routes to and which is `leaving()`: no pid is routed to after it was seen stopping;
  - the `exited()` wait is deleted and all 20 still pass.
- `test_a_restart_replaces_a_server_from_before_the_protocol`: a server whose stop never withdraws (`RESTART_OLD_PROTOCOL`) is restarted by the new code; restarted, old pid gone, new server UP and answering.
- [tests/test_server.py](../tests/test_server.py): `_stopping` has withdrawn (published None, leaving names it) at the moment it gives the socket; a stopping record reads DOWN `is stopping`, RESTARTING under the start lock, and routes clients to `Local`; `withdraw` never touches another pid's record.
- [tests/test_handoff.py](../tests/test_handoff.py), [tests/test_web.py](../tests/test_web.py), [tests/test_stopgate.py](../tests/test_stopgate.py): unchanged behavior, now through `server.*`.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-restart-protocol`, effort `maintenance:bus-repair`, and the approved head. The land itself does not restart the server.
2. **Replace the running server (Maintainer).** `mise -C $MAIN run coord -- web restart`. This is the landed restart stopping the old-code server: it waits until the old pid exits (it never withdraws), then starts the new-code server in the same pane. It must print `"web": "restarted"`. Needs only a shell in `$MAIN`; refused, naming it, while a Landing or a change to main is under way (add `--wait 600` to wait instead).
3. **Check the new protocol (Maintainer).**
   - `mise -C $MAIN run coord -- web restart` once more: this one is new code on both sides and must print `"web": "restarted"`.
   - `grep -c 'web=serving' $MAIN/tmp/web/events.log` went up by 2, and `grep handoff-flushed $MAIN/tmp/web/events.log` shows nothing new.
   - Ask the Overwatcher (`mcp__bus__send`) whether its `web follow` printed `web=down`, or its `coord overwatch` printed `server=down`, during either restart. Neither may.
   - Any bus MCP tool call (for example `mcp__bus__whoami`) answers.
4. **Watchers and Sessions:** nothing to restart. No tool changed, so no Session needs a notice; Watchers read `server.status()`, whose interface is unchanged.

## Rollback

1. **Revert (Maintainer, in a fresh Maintenance Agent's worktree, landed by the Overwatcher).** `git revert <the piece's commits>` on a branch from main, `mise run test`, then `mcp__bus__land` as in step 1.
2. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The reverted restart waits on the old pid's exit (`exited()`), which works with a new-protocol server too: it withdraws, hands off, drains, and exits as before.
3. **State:** none. A server.json left `stopping` by a crashed server names a dead pid and is ignored by both versions, and the next server overwrites it.
