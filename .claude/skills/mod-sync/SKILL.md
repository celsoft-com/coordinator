---
name: mod-sync
description: "MUST READ before getting a mod change into the user's Herdr app, diagnosing a Coordinator mod that won't load, loads slowly or keeps flashing, or changing Mod sync (app/mods/coordinator/sync.js) or anything the mod does as a copy starts or on a tick."
---

# Mod sync

Mod sync pulls this repo's mods into the user's Herdr app, a mod at a time, when its version differs. The user's app
usually runs on another computer: you can't see it, so ask the user to run commands there, each ending in `| pbcopy`
so they can paste the output back.

## Get a mod change into the app

1. Run `mise run app-version`. Without a raised version, Mod sync never pulls the change.
2. Run `mise run app-check` and `mise run app-test`. A broken file synced is a broken mod.
3. Commit and land. Mod sync reads the main checkout, so the app gets the change only once it lands.
4. Ask the user to confirm the new version arrived:
   `cat ~/.config/herdr-app/mods/coordinator/shared/version.json | pbcopy`

## Diagnose a mod that won't load, loads slowly or flashes

1. Ask for the app's version, Herdr's own check of the mod, and the mod's version:
   `{ herdr-app --version; herdr-app check ~/.config/herdr-app/mods/coordinator; cat ~/.config/herdr-app/mods/coordinator/shared/version.json; } 2>&1 | pbcopy`
2. Ask for the load timings:
   `grep -h "coordinator load:" $(find ~/Library/Logs ~/.config/herdr-app ~/.local/state -name 'herdr-app*.log' 2>/dev/null) | tail -40 | pbcopy`
3. Read them:
   1. **One set of lines per load:** look for the slow step (a machine's hub probe, an upkeep step, State).
   2. **The same lines again and again:** Herdr is reloading the mod in a loop. Something writes into the mod's folder,
      shared state or the settings file as a copy starts. Find it with the rules below.
4. After a Herdr update, read its changelog (`CHANGELOG.md` in herdrdev/herdr-app) for changes to mods.

## Change Mod sync, or what the mod does at load or on a tick

Herdr reloads a mod whenever any file in its folder changes, even only a time or mode, and starts every copy fresh.
Keep each of these true:

1. **Sync only when versions differ.** Never because a copy started, or because a listing, time or hash differs.
2. **Write nothing when nothing changed:** no file, no shared state (`setShared` redraws every view), no settings
   reload.
3. **Keep rsync's `-O`:** macOS's rsync sets times again on every run, and a mod folder's time counts as a change.
4. **Keep Herdr's own files in a mod excluded** (`jsconfig.json`, `*.d.ts`).
5. **Never sync a layout:** the app's layouts are the user's.

Then:

1. Extend the Mod sync test in `app/tests/mod.test.js` for the change. It runs real rsync and checks that nothing is
   synced or written while versions match.
2. Land, then have the user watch the app for a minute and send the load timings (step 2 above). Each line should
   appear once.
