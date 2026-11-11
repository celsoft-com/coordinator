# Coordinator on the Herdr app

A clean-room rebuild of Coordinator as Herdr app mods, built one small piece at a time. Nothing here uses the old code in `src/`.

- `mods/`: the mods, one folder each, as they go into the app's `~/.config/herdr-app/mods/`.
- `mods/mod-sync/`: a development mod that mirrors `mods/` (itself included) and `layouts/` from the machine you develop on into the app, so a save there hot-reloads the mod in the app.
- `layouts/coordinator.json`: Herdr's main layout with Coordinator and Mod sync in the sidebar.

## Developing on another machine

The app runs on your own computer; the code lives on the machine you develop on, which the app has as a machine (Settings, Machines).

1. Copy Coordinator, Mod sync, and the layout into the app once, on your own computer, and switch to the layout:

   ```sh
   scp -r <machine>:<checkout>/app/mods/coordinator <machine>:<checkout>/app/mods/mod-sync ~/.config/herdr-app/mods/
   scp <machine>:<checkout>/app/layouts/coordinator.json ~/.config/herdr-app/layouts/
   herdr-app do layout.switch '{"name":"coordinator"}'
   ```

2. In Coordinator's Settings, under Mod sync, pick the machine and type the folder of mods there (`<checkout>/app/mods`, `~/` allowed), then Save.
3. Every mod and layout lands in the app and reloads within two seconds of a save, Mod sync itself included. Run `herdr-app check ~/.config/herdr-app/mods/<name>` after a change.
