# Rollout Plan: web-page, piece throttle-bars

The Web Page's health box shows the Throttle's limits visually.

## What it does to the live system

- **New `limits.gauges(machine, limits)`** ([limits.py](../src/coordinator/limits.py)): a pure read. For available memory, swap, free disk, and load it returns the sample's current value, the Soft and Hard Limits resolved with `limits.resolve` (the same values `coord throttle status` shows), the bar's scale, and which limit that value alone has crossed. `limits.level` now shares its crossing test (`limits.crossed`); its result is unchanged.
- **`web.health()`** ([web.py](../src/coordinator/web.py)) adds `gauges` from the Throttle's newest sample on the bus (`throttle.latest`), and `level` is now `stale` when `limits.current()` reports no fresh level, rather than a made-up `ok`.
- **Health box**: a Throttle level row (ok, Soft Limit reached, Hard Limit reached, or no fresh sample), the memory row as before with the pressure limits written under it, then one bar per resource: the fill is the current value, the Soft Limit a dashed mark, the Hard Limit a solid mark, and the line under each bar writes out both limits (or No limit set); a crossed one says `past Soft` or `past Hard` beside the value; each bar has an `aria-label` with all of it. The old swap and load text rows and the one-line limit summaries are replaced by these bars.
- **No state written, no new op or MCP tool.** limits.py is in `routing.BUS_FILES`, so Landing records Diagram Debt; it is a read-only helper, so the Architect may clear it with `diagram_clear`.
- **Docs:** CLAUDE.md, Web Page (the health box).

## Live state migration

None: no state shape changes; the page reads `throttle.latest` and `throttle.level` as it already did.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-throttle-bars`, effort `maintenance:web-page`, and the approved `head`.
2. **Restart the web server so it serves the new health box (Maintainer).** `mise -C $MAIN run coord -- web restart`. No agent is started, restarted, or resumed; no tool changed.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows the throttle job running and ok; `mise -C $MAIN run coord -- throttle status` shows `thresholds`. On the Web Page (needs Sean's cookie, so unchecked from a worker) the health box shows Throttle level and four bars whose written limits match those thresholds.

## How it was tested without live state

- `mise run test` (847 passed after rebasing onto caff411) on conftest's private bus and temp dirs, including tests/test_phone_width.py (the health box drawn in Chrome at 390px from a sample past the Soft Limit with load past the cores, nothing overflows) and the poll_dom.js run in tests/test_web.py.
- New test in tests/test_page.py: `limits.gauges` values, marks, and crossed level; the rendered marks' positions, written limits, `aria-label`, No limit set, and the stale level. The existing health test now checks the written limits from a real sample.
- Light and dark screenshots of the box at 390px, taken in Chrome from a throwaway test, read by eye: every bar, mark, and line readable in both.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to undo.
