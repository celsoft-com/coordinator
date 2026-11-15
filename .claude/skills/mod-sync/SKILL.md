---
name: mod-sync
description: "MUST READ before changing Mod sync (app/mods/coordinator/sync.js), its timer in main.js, or anything the mod does as a copy starts or on a tick that writes files, shared state, or into the app's folder. Covers why Herdr reloaded the mod in a loop (the UI flashing every few seconds), the rules that keep it from coming back, and how to test and diagnose it."
---

# Mod sync without reload loops

Mod sync copies a mod from the repo into the user's Herdr app. Done wrong, it makes Herdr reload the mod over and
over, which shows as every Coordinator view flashing every few seconds.

## Why it looped

1. **Herdr reloads a mod when any file in its folder changes,** even only its time or mode, and starts every copy of
   it (the panel, each view, each dialog) fresh.
2. **macOS's rsync with `-a` sets times and modes again on every run,** even on files whose content didn't change.
3. **So a sync at load reloaded the mod,** whose fresh copies synced again, reloading it again: a loop every ~2 seconds.
4. **Anything a copy does as it starts runs again on every reload.** A write there (a file, shared state, a settings
   reload that probes machines) feeds the same loop.

## Rules

1. **Compare versions, nothing else.** Read `shared/version.json` there and here; rsync a mod only when they differ.
   Never compare listings, times or hashes, and never sync because a copy started.
2. **Write nothing when nothing changed.** No file, no shared state (`setShared` redraws every view), at load or on a
   tick. Status is written only when it changes.
3. **Leave folder times alone** (`-O`): putting a mod folder's time back counts as a change.
4. **Never touch Herdr's files in a mod** (`jsconfig.json`, `*.d.ts`, excluded): deleting them each sync is a change.
5. **Never sync a layout.** A layout in the app is the user's, and Herdr writes it.
6. **Watch only the file you mean.** Coordinator's settings reload only when `settings.json` itself changes, never for
   other files in its folder.
7. **Every mod change raises the version** (`mise run app-version`), or Mod sync never sees it.

## Testing

1. `app/tests/mod.test.js` "Mod sync reads each mod's version..." holds rules 1 to 5: no rsync and nothing shared
   written while versions match, a fresh Syncer included. Extend it with any change to `sync.js`.
2. `app/tests/timers.test.js` holds which mod files may run a timer and that settings reload only for `settings.json`.
3. Tests can't see Herdr reload. After a change, check in the app: the views stay still for a minute, and Herdr's log
   shows each copy starting once (`coordinator load:` lines appear once per load).
