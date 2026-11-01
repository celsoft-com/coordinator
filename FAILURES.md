# Failure Record

Every failure the Maintainer causes or finds, newest first. Each entry gets a lasting change to the Maintainer's brief, a skill, or a tool, made through a Maintenance Agent, so the same failure cannot recur the same way.

Entry shape:

```
## <YYYY-MM-DD>: <what broke, in a few words>

- **What broke:** what stopped working or went wrong.
- **Impact:** who and what it affected, and for how long.
- **Root cause:** why it happened, not just what triggered it.
- **Fix:** what put the system back to 100 percent, with its commit.
- **Lasting change:** the brief, skill, or tool change that prevents it, with its commit.
```

## Entries

## 2026-11-01: land crashed after its fast-forward

- **What broke:** `coord --maintenance ownership land ownership-p1` fast-forwarded main to c63c2e4, then crashed in `system.land` with `NameError: name 'reload_hints' is not defined`.
- **Impact:** every land since a333532 was broken; ownership-p1 got no install, push, routed files change, piece log, or retirement, and message-bus-build was left open with its branch already on main, until bus-repair p1.
- **Root cause:** a333532 moved change routing to the bus and removed `reload_hints`, but left its call in `land`; every test stubbed `system.land`, so nothing ran its return path and the suite passed.
- **Fix:** e4e4db4 drops the call (the bus already routes the files change) and adds `land --since SHA` to finish a crashed landing; 9bd5370 lets `land` close a worker released from the Roster from its bus record; rollouts/bus-repair-p1.md finishes ownership-p1 and closes message-bus-build.
- **Lasting change:** tests/test_land.py (e4e4db4, 9bd5370) runs `land` end to end on a temp repo, faking only mise and Herdr, so a removed helper on any step fails the suite.
