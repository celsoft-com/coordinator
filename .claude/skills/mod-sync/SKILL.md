---
name: mod-sync
description: "MUST READ before working on or with Mod sync: changing app/mods/coordinator/sync.js, its timer in main.js or its Settings section, developing the mod on one machine while the user's Herdr app runs on another, or anything the mod does as a copy starts or on a tick that writes files, shared state or into the app's folder. Covers how Mod sync works, how to develop with it, the rules that keep Herdr from reloading the mod in a loop, and how to test and diagnose it."
---

# Mod sync

Mod sync is how the user's Herdr app gets this repo's mods while they're developed on another machine. The app pulls;
nothing pushes to it.

## How it works

1. **Settings:** this computer's `~/.config/herdr-app/coordinator/settings.json` holds `sync: { machine, folder }`,
   set in Coordinator's Settings, Mod sync: the machine with the repo (reached by SSH through this computer's
   herdr-core, `machine ls`) and its folder of mods (`<checkout>/app/mods`, `~/` allowed).
2. **The tick:** `main.js` runs `syncer.tick` every 2 seconds from the copy that draws the panel's buttons, so it runs
   wherever Coordinator's layout is. Settings' Sync now runs the same tick; `syncer` is one per module, so they never
   overlap.
3. **The check:** each tick reads every mod's `shared/version.json` there and here (`VERSIONS` in `sync.js`). A mod
   whose versions match is left alone.
4. **The copy:** a mod whose version differs is mirrored with rsync over SSH: `-a -O -c --delete`, Herdr's own files
   excluded, `--delay-updates` so it lands nearly at once. Herdr then reloads the mod.
5. **What it shares:** `coordinator.sync` (where it pulls from, when a new version last came, each mod, the last
   error) for Settings, and `coordinator.syncing` (`gen`, `busy`) so `bootstrap.js` `coordFiles` never reads coord's
   files halfway through a sync. Both are written only when they change.

## Developing with it

1. Change a mod, then `mise run app-version` (the one version for the whole mod: its files and coord's folders). No
   raised version, no sync.
2. `mise run app-check` and `mise run app-test` before committing: a broken file synced is a broken mod.
3. The app has the change within a couple of seconds of the commit landing in the folder Mod sync reads (the main
   checkout, once landed). A new version also reaches the hub: the mod copies coord there when the hub's is older.
4. In the app, `herdr-app check ~/.config/herdr-app/mods/<name>` loads a mod once and reports what fails.

## Rules

Herdr reloads a mod whenever any file in its folder changes, even only a time or mode, and every copy of the mod (the
panel, each view, each dialog) starts fresh. Anything that writes as a copy starts therefore starts the next reload: a
loop that shows as every view flashing every few seconds. So:

1. **Compare versions, nothing else.** Never sync because a copy started, a listing or a time differs, or a timer
   fired.
2. **Write nothing when nothing changed.** No file, no shared state (`setShared` redraws every view), no settings
   reload, at load or on a tick.
3. **Leave folder times alone** (`-O`). macOS's rsync with `-a` sets times and modes again on every run, and putting a
   mod folder's time back counts as a change.
4. **Never touch Herdr's files in a mod** (`jsconfig.json`, `*.d.ts`, which Herdr writes as it loads a mod).
5. **Never sync a layout.** A layout in the app is the user's, and Herdr writes it.
6. **Watch only the file you mean.** Coordinator's settings reload only when `settings.json` itself changes.
7. **Only from the user's app, only over SSH.** A machine reached through a command (`via`) is refused, saying so.

## Testing

1. `app/tests/mod.test.js`, "Mod sync reads each mod's version...": against real rsync and a stand-in ssh, a mod
   pulled when missing or new, deletes, Herdr's files kept, no rsync and nothing shared written while versions match
   (a fresh Syncer included), a layout never touched, and its refusals. Extend it with any change to `sync.js`.
2. `app/tests/timers.test.js`: which mod files may run a timer, and settings reloaded only for `settings.json`.
3. `app/tests/views.test.js`, "Settings, Mod sync...": what Settings shows and what Sync now says.
4. Tests can't see Herdr reload. After a change, look in the app: views stay still for a minute, and Herdr's log
   shows each `coordinator load:` line once per load (`timing.js`); lines repeating mean the mod is reloading.
