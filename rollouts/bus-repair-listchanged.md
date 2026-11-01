# Rollout Plan: bus-repair, piece listchanged

DESIGN.md gap 9: new or changed bus MCP tools reach open Sessions by `notifications/tools/list_changed`, never by a restart.

## What it does to the live system

- **`initialize` declares `tools.listChanged`.** Claude Code registers its tool-list handler only for a server that declared it when the Session connected.
- **`GET /mcp` opens a stream** (MCP Streamable HTTP, `PROTOCOL` 2025-06-18; Claude Code asks for 2025-11-25 and gets it echoed, as before). It was a 405; a GET without `Accept: text/event-stream`, or to another path, still is.
- **Event ids carry the tool list.** Each id is `<tools_hash>.<random>`, `tools_hash` being the first 16 hex of the sha256 of the `tools/list` result. The first event primes the stream (`retry: 15000`, empty data).
- **When the list changes, open streams are told.** Each stream rechecks the hash every `KEEPALIVE` (15 seconds), sends `notifications/tools/list_changed` with the new hash when it differs, and otherwise writes a keepalive comment, so a gone client ends its thread.
- **A restart is covered by the reconnect.** `web stop` drops every stream; Claude Code reconnects twice (its SDK's `maxRetries: 2`), `retry` apart (15 seconds, so a restart up to 30 seconds, the same as `bus.RESTART_WAIT`, is covered), sending `Last-Event-ID`; an id from another list gets the notice at once. Claude Code also refetches tools when a listen stream reopens.
- **No bus state.** The hash rides in each Session's own Last-Event-ID, so nothing is stored on the bus; the brief suggested storing the hash there, which this makes unneeded.
- **Threads.** One sleeping `ThreadingHTTPServer` daemon thread per Session holding a stream (one per running Session with the bus tools, about 10 to 20 at a time), besides one per request as before.
- **Unchanged:** plain JSON `POST /mcp` replies, the 401 token rule, `/bus` ops.
- **Docs:** CLAUDE.md (Agent identity), roles/maintainer.md rule 27 and roles/maintenance.md rule 20 (tools by notice, never by restart), FAILURES.md entry for the restarts made only to hand out tools.

### The gap this Landing leaves

A Session that connected before this Landing saw no `listChanged`, so Claude Code never registered its handler for it; it keeps working over POST but gets new tools only at its next start (Rotation, reaping, `coord start`, or any other start). I proved this: forcing such a Session to re-initialize (a 400 that Claude Code answers by reconnecting) gave it a stream and the notice, but Claude Code still did not refetch, so that lever was dropped. No agent is restarted for it; each gets streams at its next natural start.

## Live state migration

None: no state file or bus key changes.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-listchanged`.
2. **Restart the web server so the bus serves the stream (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Agent starts are refused for the few seconds it is down; open Sessions' POSTs ride it out as before.
3. **Check the stream is served (Maintainer).** `curl -sN --max-time 3 -H 'Accept: text/event-stream' http://127.0.0.1:8788/mcp`. Expected: `id: <16 hex>.<12 hex>`, `retry: 15000`, `data: `, then exit 28 (the timeout, since the stream stays open). `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' http://127.0.0.1:8788/mcp` shows `"listChanged": true`.
4. **Check a Session started after Landing holds a stream (Maintainer).** After the next agent start (any worker, Planner, or a queued Architect): `lsof -nP -iTCP:8788 -sTCP:ESTABLISHED` shows a connection from that Session's `claude` pid that stays across two runs a minute apart (POSTs close at once; only a stream stays). Unchecked against live: the probe below showed it with the same Claude Code version.
5. **Live check that an open Session gets new tools without a restart (Maintainer).** At the next Landing that adds or changes a bus MCP tool (bus-repair p4b is next), after its web restart: a Session started after this Landing and still open lists the new `mcp__bus__` tools with no restart (ask it, or see the tool used). The Maintainer's own Session predates this Landing, so it is not the one to check until its next start; that next start is not to be forced for this.
6. **Every other agent (nobody).** Landing's `files` change tells the Maintainer and workers to re-read roles/maintainer.md and roles/maintenance.md; nothing restarts.

## How it was tested without live state

- **`mise run test`:** 520 passed. New tests in tests/test_identity.py drive the real server over HTTP on a free port with the test bus: open a stream, read the priming event, add a tool to `busserver.TOOLS`, read `notifications/tools/list_changed` with the new hash, and list the new tool; a reconnect with an old list's `Last-Event-ID` is told at once and one with the current id is not; a GET not asking for a stream is a 405; shutting the server ends its streams.
- **Real Claude Code 2.1.316 against a scratch server** (this worktree's `busserver.make` on port 18799, `COORD_BUS_DIR` pointed at a scratch dir, `tools/call` stubbed, so nothing reached the live bus or `tmp/`; scripts in my scratchpad, `probe.py`, `probe2.py`, `probe3.py`), with `claude -p --mcp-config <scratch>/mcp.json --strict-mcp-config`:
  - Tools changed 8 seconds into a Session: it opened `GET /mcp`, got the notice, sent `tools/list` again, and listed the new tool.
  - Server killed at 12 seconds and started 4 seconds later with an extra tool: Claude Code reconnected 15 seconds after the drop with `Last-Event-ID` of the old hash, got the notice, and sent `tools/list` again.
  - A Session first connected to a server without `listChanged`: it never refetched, even after re-initializing onto the new server (the gap above).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-listchanged, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. Sessions holding a stream get a 405 on reconnect, which Claude Code takes as no stream; their POSTs keep working.
3. **State (nobody).** None to undo.
