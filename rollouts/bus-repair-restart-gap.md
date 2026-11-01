# Rollout Plan: bus-repair, piece restart-gap

Close the gap a planned `coord web restart` left on the bus port 127.0.0.1:8788, where an agent's MCP tool call got ECONNREFUSED (Overwatcher, 2026-11-01 07:19), which Claude Code never retries.

## Why this way

- **Chosen: the restart holds the listening socket.** `web restart` opens `tmp/bus/handoff.sock` for its run; the stopping server stops accepting, sends it its listening socket (SCM_RIGHTS), finishes the requests it already took, and exits; the new server, once it holds the bus lock, takes the socket and serves it. A connection made in between completes its handshake into the kernel's queue and waits there, and the new server answers it.
- **It keeps the one-writer rule as it is.** No process accepts a connection without holding the bus lock: the restart process only keeps a file descriptor and never accepts, and the new server takes the socket only after `bus.become_server`. Nothing new reads or writes bus state.
- **Rejected: SO_REUSEPORT with the new server bound first.** On macOS the kernel does not balance between the two listeners, so the old one could still take connections while dying; and the new one would accept before it holds the lock, so it would have to queue requests itself.
- **Rejected: an always-up front process holding the port.** A new process with its own Lifecycle, pane, and restart, which would have the same gap when it restarts, and one more hop on every bus call.

## What it does to the live system

- **New module** [handoff.py](../src/coordinator/handoff.py): `hold()` (the restart's holder), `give(sock)` (a stopping server), `take(port)` (a starting server).
- **`busserver.BusServer`:** takes a held socket for its port when a restart holds one, else binds as before; listens with a queue of 128 (`request_queue_size`, was Python's default 5); counts requests being answered (`Answering`); `hand_off()` stops accepting, gives the socket, and waits up to `DRAIN_SECONDS` (10) for requests already taken.
- **`web.serve`:** on SIGTERM calls the bus server's `hand_off()` before the page's port 8787 closes, so `web restart`, which waits for 8787 to close, starts the next server only after the bus socket is handed over.
- **`web.restart`:** holds the socket (`handoff.hold()`) for its whole run, inside the start lock.
- **Unchanged:** `web stop`, `web start`, `coord shutdown`, and `coord start` hold nothing, so a plain stop still closes the port, as a real outage should. `bus.Client`'s retry for the system's own processes is unchanged.
- **Timing.** The drain adds at most 10 seconds before 8787 closes, inside `web.START_SECONDS` (30) that a restart waits for it. A call waiting in the queue waits for the new server's start (a few seconds), well inside Claude Code's 60-second tool call cut.

## Live state migration

None: no bus state, file, or setting changes. `tmp/bus/handoff.sock` exists only while a `web restart` runs and is removed when it ends.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` for worker `bus-repair-restart-gap` on Maintenance Effort `bus-repair`; it answers with a run id and the result comes as a `run` message.
2. **Check main (Maintainer).** `git -C $MAIN log --oneline -3` shows this branch's commits at the top (it also carries piece follow, [bus-repair-follow.md](bus-repair-follow.md), whose bring-up runs first).
3. **First restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The server still running is the old code, which gives no socket, so this one restart still has the old gap; it brings up the new code, listening with a queue of 128.
4. **Check the restart closes the gap (Maintainer).** Unchecked: I may not touch the live bus, so this has run only against test servers. In one shell, ping the bus every 0.1 seconds and print any failure:

   ```sh
   for i in $(seq 1 300); do curl -s -m 20 -o /dev/null -w '%{http_code}\n' -X POST -H 'Host: 127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"ping"}' http://127.0.0.1:8788/mcp || echo refused; sleep 0.1; done | sort | uniq -c
   ```

   While it runs, in another: `mise -C $MAIN run coord -- web restart`. The loop's count shows only `200`, never `refused` or `000`.
5. **Check an open Session (Maintainer).** Right after step 4's restart, call `mcp__bus__whoami` from the Maintainer's own Session: it answers. `ls $MAIN/tmp/bus/handoff.sock` says no such file.
6. **Check the log (Maintainer).** `tail -20 $MAIN/tmp/web/events.log` shows `web=stopped` then `web=serving`, and no traceback.

No agent needs a restart: no MCP tool changed, and the brief and skill text are unchanged.

## How it was tested without live state

- `mise run test` (715 passed). Every test runs on conftest's private bus; conftest points `handoff.where` at a short temp directory under `/tmp` per test, since a Unix socket path is capped near 104 bytes.
- `tests/test_handoff.py`: a real `whoami` tools/call made while a restart holds the port connects, is not answered while no server runs, and is answered by the next server; the same with the old listener in another process that gave its socket and exited; a plain stop closes the port; a start with nothing held binds afresh; a stopping server waits for the requests it took.
- `tests/test_web.py`: the web server hands off the bus port while its own port still listens; the existing planned-restart test runs through `handoff.hold()`.

## Rollback

1. **Revert (Maintainer, through a Maintenance Agent and Landing as usual).** `git -C <worktree> revert --no-edit 2629db2` plus this branch's docs commits, landed with `mcp__bus__land`.
2. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The reverted restart holds nothing, so the running server's `give` finds no holder and the port closes as before; the new server binds it afresh.
3. **State (Maintainer).** `rm -f $MAIN/tmp/bus/handoff.sock` in case a restart was cut off mid-run; nothing else to undo.
