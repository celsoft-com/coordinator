# Coordinator on the Herdr app

A clean-room rebuild of Coordinator as Herdr app mods, built one small piece at a time. Nothing here uses the old code in `src/`.

- `mods/`: the mods, one folder each, as they go into the app's `~/.config/herdr-app/mods/`.
- `loader/mod-sync/`: a development mod that mirrors `mods/` from the machine you develop on into the app, so a save there hot-reloads the mod in the app.

## Developing on another machine

The app runs on your own computer; the code lives on the machine you develop on, which the app has as a machine (Settings, Machines).

1. Copy the loader into the app once, on your own computer:

   ```sh
   scp -r <machine>:<checkout>/app/loader/mod-sync ~/.config/herdr-app/mods/
   herdr-app check ~/.config/herdr-app/mods/mod-sync
   ```

2. In the Mod sync panel, pick the machine and type the folder of mods there (`<checkout>/app/mods`, `~/` allowed), then Start syncing.
3. Every mod under it lands in the app and reloads within two seconds of a save. Run `herdr-app check ~/.config/herdr-app/mods/<name>` after a change.
