# Rollout Plan: bus-repair, piece pipe

A client that hangs up mid-request is one quiet line on the bus server and the Web Page's server, never a traceback; a bus op whose reply was lost or late raises `bus.Unanswered` and is never asked again.

## What it does to the live system

- **Quiet line.** `busserver.BusHandler` and `web.Handler` now derive from `serving.Handler`. A `ConnectionError` (BrokenPipeError, ConnectionResetError, ConnectionAbortedError) while serving a request prints one stdout line to the server's pane and `tmp/web/events.log`, for example `bus=client-gone doing="op agent.get" caller=maintainer error=BrokenPipeError` or `web=client-gone doing="POST /pair" caller=unpaired error=ConnectionResetError`. The caller is the agent the request's token or Session names (`system` without one), or `sean` / `unpaired` on the Web Page. Every other exception still goes to socketserver's `handle_error` and prints its traceback. The MCP stream (GET /mcp) already swallowed OSError and is unchanged. `web follow` passes the new line to the Overwatcher's Monitor like any other events.log line.
- **No op applied twice.** `bus.Remote` raises `bus.Unanswered` (an OSError) for a timeout, a connection cut mid-reply, or an unreadable reply, after the server had the whole request. Before, the same cases raised raw TimeoutError, ConnectionResetError, or `http.client.IncompleteRead` (not an OSError, so a Watcher would have exited on it). `Client` still asks again only on `Busy`. The client-side timeout is now the constant `bus.TIMEOUT` (30 seconds, unchanged).
- **Action tool timeout message.** `actions.run` names the action and its caller and says a killed command may have partly run.
- **No new bus op, key, or MCP tool.** Nothing is served differently on success.

## Every retry path, checked

- **`bus.Client.call`:** retries only `Busy`. `Busy` comes from `Local._locked` (the lock was not taken, so `fn` never ran) and from `Remote` on a URLError whose reason is ConnectionRefusedError (nothing listened). urllib raises URLError only while connecting and sending (`AbstractHTTPHandler.do_open` wraps `h.request`, not `h.getresponse`), and the server reads the whole body before running anything, so no URLError follows a run.
- **POST /bus:** one `bus.get().call` per request on the server, which holds the lock for life, so `Busy` cannot arise there; any error reply becomes `Refused` on the client, never `Busy`.
- **Server ops (`agent.start`, `agent.may_start`):** a URLError means `ServerDown` (nothing ran); a read past the op's own timeout is now `Unanswered`. `herdr.start_agent` catches only `ServerDown`, so a timed-out start surfaces and is never started again.
- **MCP tools/call:** the server runs each POST once. Its only 401 comes before the tool runs, which is the one case Claude Code re-sends (after re-running the headersHelper). Unchecked: that Claude Code never re-sends a tools/call on a timeout or a cut connection is from its documented behavior, not read from its code. An action tool's CLI process (`actions.execute`) has its own `TIMEOUT` (900 seconds) and is killed, not retried; its refusal now reads `<action> for <caller> took over 900 seconds and was killed; it may have partly run, so check what it changed before running it again`, in place of `was stopped`, which read as nothing happened and invited a second run.
- **Other loops:** `bus-token` (reads a file), `agents.choose` and `agents.settle` (Herdr keys and reads), `launch.wait_for_prompt`, `throttle.start` (polls a pid): none resends a bus op.
- **A request id the server remembers was not needed,** since no path asks again after a run.

## Live state migration

None: no state shape changes.

## How it was tested without live state

- `mise run test` in this worktree: 698 passed after the rebase onto main (28b3d8d), the 8 new tests included.
- `tests/test_hangups.py`, all against the test's private bus and real servers on port 0:
  - a raw socket sends POST /bus, waits until the op is running, resets the connection (SO_LINGER 0), then lets the op finish: one `bus=client-gone doing="op test.count" caller=system` line, no traceback, the op ran once;
  - the same for an MCP tools/call with a registered agent's token: the line names the tool and `caller=w1`;
  - the Web Page's server, reset while reading a POST /pair body: one `web=client-gone doing="POST /pair" caller=unpaired` line;
  - a handler raising RuntimeError still prints its traceback;
  - `tests/test_actions.py`: an action tool past its timeout is refused saying it may have partly run, naming the action and caller;
  - through `bus.Client` with the server published in `server.json`: a reply past `bus.TIMEOUT`, a connection shut mid-reply, and a server op past its own timeout each raise `Unanswered`, and the op ran exactly once.
- With the catch in `serving.Handler` disabled, the three client-gone tests fail, so they test the fix.
- Nothing ran from this worktree against the main checkout's `tmp/` or the live bus.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-pipe`.
2. **Check the landed head (Maintainer).** `git -C $MAIN log --oneline -4` shows this branch's commits at the top.
3. **Restart the web server on the landed code (Maintainer),** since both handlers run in its process: `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. CLI processes and Watchers pick up the new `bus.Remote` at their next start; an old one keeps the old error types, which is harmless.
4. **Check the server (Maintainer).** `mcp__bus__agents_check` answers, and the Web Page loads.
5. **Check the quiet line (Maintainer).** Unchecked from a Herdr pane: `grep -c client-gone $MAIN/tmp/web/events.log` counts lines as clients hang up, and `grep -n "Traceback" $MAIN/tmp/web/events.log | tail -3` shows no new BrokenPipeError traceback after the restart's `web=serving` line.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-pipe, newest first>`, then `mise run test`; the Overwatcher lands it with `mise run coord -- --maintenance bus-repair land <worker>`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **State (Maintainer).** None; no bus state changed.
