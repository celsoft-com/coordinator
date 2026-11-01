# Rollout Plan: bus-repair, piece reset

A restarted web server must answer on the bus port, or fail loudly at once; never serve its page while its bus port resets every connection (k10 worker, 3 of 40 sandbox restarts; the 07:38 crash of the Overwatcher's Watcher).

## Cause

- **The kernel shut the handed-off listener.** The stopping server sent its listening socket to the restart's holder and exited at once. When the holder had not accepted that message yet, the socket's only reference was in flight, and macOS's collector of descriptors in flight over Unix sockets flushed it: still LISTEN on its port, but receive side shut (state 0x20, rhiwat 0, SO_RCVBUF 0), so the kernel reset every connection. The new server took that socket and served it. Reproduced deterministically and in the sandbox (state seen with `netstat -anv`, `netstat -Lan`, and a thread dump of the stuck server, its bus thread idle in select).
- **The restart waited on itself.** Until the old process exited, its server.json routed the restart's own bus calls to the port the restart held, where only the next server, not yet started, answers: one sandbox restart failed after the 30-second timeout.

## What it does to the live system

- **[handoff.py](../src/coordinator/handoff.py):** `give` returns only once the holder replies `kept`; the holder closes its copy only once the taker replies `took`, and hangs up after; `take` refuses a listener the kernel shut (`flushed`), printing `bus=handoff-flushed` to events.log, and returns None so the port is bound afresh.
- **[busserver.py](../src/coordinator/busserver.py):** a request is counted from accept (`process_request`), not from inside `do_POST`, so a stopping server's drain waits for a connection it accepted whose handler had not started; open MCP streams count too and end as the server closes them. `answers(port=None)` asks one bus op of a port (default the published server's). `start` refuses with SystemExit, before the waker, jobs, or the page, when its own port does not answer.
- **[web.py](../src/coordinator/web.py):** `restart` waits for the stopped server's process to exit (`exited`, up to `START_SECONDS`) before any bus call of its own, and after the start checks `busserver.answers()`; on failure it exits naming why and leaves its mark unended (no write to a bus that does not answer).
- **Unchanged:** `web start`, `web stop`, `coord shutdown`, `coord start`, the restart mark's meaning, `down()`, and every bus op and MCP tool.

## Live state migration

None: no bus state, file, or setting changes. `tmp/bus/handoff.sock` still lives only while a `web restart` runs.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` for worker `bus-repair-reset` on Maintenance Effort `bus-repair`, with the approved head; the result comes as a `run` message.
2. **Check main (Maintainer).** `git -C $MAIN log --oneline -5` shows this branch's four commits at the top.
3. **First restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The server being stopped is still the old code, whose `give` sends and exits without waiting, so this one restart can still meet the kernel flush; the new server's `take` then refuses the shut listener and binds the port afresh (callers queued at that moment are reset once, never after). Check: `grep -c handoff-flushed $MAIN/tmp/web/events.log` is 0, or if it is 1, step 4 still answers.
4. **Check the bus answers (Maintainer).** `mcp__bus__whoami` from the Maintainer's own Session answers, and `tail -5 $MAIN/tmp/web/events.log` shows `web=stopped` then `web=serving` and no traceback.
5. **Check repeated restarts (Maintainer).** Unchecked against the live bus (I may not touch it; run only in sandboxes). In one shell, ping the bus every 0.1 seconds:

   ```sh
   for i in $(seq 1 600); do curl -s -m 20 -o /dev/null -w '%{http_code}\n' -X POST -H 'Host: 127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"ping"}' http://127.0.0.1:8788/mcp || echo failed; sleep 0.1; done | sort | uniq -c
   ```

   While it runs, in another: `for i in 1 2 3 4 5; do mise -C $MAIN run coord -- web restart || break; done`. Every restart prints `"web": "restarted"`, the ping count shows only `200`, and `grep -c handoff-flushed $MAIN/tmp/web/events.log` is unchanged from step 3.

No agent needs a restart or a re-read beyond what Landing sends: no MCP tool, brief, or skill changed (CLAUDE.md's Web Page text did, which Landing routes).

## How it was tested without live state

- `mise run test`: 751 passed. `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token` fails in this Session with main's `handoff.py`, `busserver.py`, and `web.py` too, so it is not this change; its cause is not investigated (it runs the helper with this Session's own env), and it is reported to the Maintainer.
- `tests/test_restart_repeat.py`: 20 real `web.restart`s, each server a real `web.serve` process ([tests/restart_server.py](../tests/restart_server.py)) on a private bus dir and spare ports with no jobs or Herdr, a caller reading the bus throughout, the holder slow to accept (0.3 s) and descriptors passed and closed all the while. With main's `handoff.py`, `busserver.py`, and `web.py` copied in, it failed on the first restart (ConnectionResetError), twice in two runs; with the fix it passed every run (more than 10 runs, 200+ restarts), about 19 seconds each.
- `tests/test_handoff.py`: a giver that exits at once with the holder slow and the collector run, then a real `whoami` answered by the next server; and the old send-and-exit give leaving a shut listener, which `take` refuses and the next server binds afresh and answers.
- Sandbox driver kept at [tests/repro/restart_reset/](../tests/repro/restart_reset/) (the k10 worker's `run.sh`, `driver.py`, and hit output); I pointed it at bus dir `/tmp/rrsb` and ports 28787/28788 with `COORD_BUS_DIR=/tmp/rrsb/bus EXP_PAGE=28787 EXP_BUS=28788 PYTHONPATH=<worktree>/src`, and with main's code it hit on the first and tenth loops.

## Rollback

1. **Revert (Maintainer, through a Maintenance Agent and Landing as usual).** `git -C <worktree> revert --no-edit <the four commits of this branch, newest first>`, landed with `mcp__bus__land`.
2. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. The running server's new `give` waits for `kept`, which the reverted holder never sends; the holder hangs up once it has the socket, so `give` returns at once (reporting not given) while the holder keeps it, and the reverted server takes it as before. This restart, like every reverted one, can again meet the kernel flush.
3. **State (Maintainer).** `rm -f $MAIN/tmp/bus/handoff.sock` in case a restart was cut off mid-run; nothing else to undo.
