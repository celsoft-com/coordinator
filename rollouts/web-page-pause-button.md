# Rollout Plan: web-page, piece pause-button (Plan follow-ups, piece p4)

Sean pauses and unpauses each Effort from the Web Page. The old branch `maint/follow-ups-p4` (b8de3fc) ran `coord stop` and `coord launch` and hid a paused Effort's Decisions; it is superseded, not rebased: this piece is rebuilt on today's main around the bus `pause` op (holds.py), the same op as `coord pause <slug>`.

## What it does to the live system

- **New `Effort.pause(on)`** ([effort.py](../src/coordinator/effort.py)): calls the bus `pause` op with the page's bus token, then logs `paused` or `resumed` in its Journal. `coord pause <slug>` and `coord resume <slug>` now go through it (same op, same Journal line as before); the whole-system pause is unchanged.
- **Web Page button** ([web.py](../src/coordinator/web.py)): every page's head (Effort, Maintenance Effort, Harness, Architect; never the Overwatcher's) shows `Pause`, or `Unpause` while paused, as a form posting `effort=<bus token>`, `on=1|0`, and the CSRF token to `/pause`.
- **`POST /pause`**: passes the existing host, Origin, cookie, and CSRF checks, finds the page by its bus token among `Effort.every()` (400 for any other token), runs `Effort.pause` in the web server with no agent identity, so the op records it `by: sean`; a `bus.Refused` is a 409 with its reason; success redirects to the page's view and prints `web=pause effort=<token> paused=<bool>` to events.log.
- **Paused by Sean** card is unchanged; Decisions stay visible (the old branch hid them; the bus pause does not).
- **No bus file changed** (holds.py untouched), so no Diagram Debt and no new bus MCP tool.
- **Docs:** CLAUDE.md, Pause and stop.

## Live state migration

None: no state shape changes. The button writes the same `paused` setting `coord pause <slug>` already writes.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-pause-button`, effort `maintenance:web-page`, and the approved `head`.
2. **Restart the web server so it serves the button and route (Maintainer).** `mise -C $MAIN run coord -- web restart`. No agent is started, restarted, or resumed; no tool changed.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job running and ok. Open the Web Page (needs Sean's cookie, so unchecked from a worker): each page head shows Pause.
4. **Check the op end to end on a throwaway page (Maintainer), unchecked from a worker.** `mise -C $MAIN run coord -- paused` before and after Sean taps Pause then Unpause on a page with no running agents (for example a done Maintenance Effort): it shows that token under `efforts` with `by: sean`, then not; the page's Activity shows paused, then resumed.

## How it was tested without live state

- `mise run test` (794 passed), all on conftest's private bus and temp dirs, including tests/test_phone_width.py (the button in every page head at 390px) and the poll_dom.js run in tests/test_web.py.
- New tests in tests/test_web.py: the button renders, the post needs the cookie, CSRF token, and a real Origin, refuses unknown and empty tokens, pauses and unpauses through the op (`by: sean`), the view flips to Paused by Sean and Unpause, the Journal logs paused then resumed; Maintenance, Harness, and Architect pages pause by their tokens and the Overwatcher's never.
- tests/test_holds.py and tests/test_hook.py cover `coord pause` and `resume` through `Effort.pause`.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** any Effort Sean paused from the page stays paused after a rollback; release each with `mise -C $MAIN run coord -- resume <token>` (Maintainer), listed by `mise -C $MAIN run coord -- paused`.
