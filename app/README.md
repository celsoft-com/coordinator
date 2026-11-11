# Coordinator on the Herdr app

A clean-room rebuild of Coordinator as Herdr app mods, built one small piece at a time. Nothing here uses the old code in `src/`.

- `mods/`: the mods, one folder each, as they go into the app's `~/.config/herdr-app/mods/`.
- `mods/mod-sync/`: a development mod that mirrors `mods/` (itself included) and `layouts/` from the machine you develop on into the app, so a save there hot-reloads the mod in the app.
- `layouts/coordinator.json`: Herdr's main layout with Coordinator and Mod sync in the sidebar.

## Where things live

Like Herdr: control on the user's own computer, holding nothing it can't find again; the work and its state on each machine it runs on; what is the user's own on the **hub**, the machine they choose in Coordinator's Settings to work on. Each hub is its own world (its agents, settings, issues); nothing passes between hubs. A computer remembers which hub it works on, and a new one takes the only hub on its machines or lets the user pick.

| What | Where | Versioned |
|---|---|---|
| Shipped code (`coord`, its server, the mods) | This repo. The mod installs it on each machine at `~/.local/share/coordinator`; never edited there. | By us |
| Repo config (landing, and later profiles and the like) | `.coordinator/settings.json` in each repo | By the repo's owners |
| User config (preferences across repos: sidebar lists, development folder, later profiles and skills) | The hub: `~/.local/state/coordinator/hub/settings.json` | By the user, if they choose (the hub folder can be a git repo) |
| This computer's own (which hub it works on, Mod sync's source) | `~/.config/herdr-app/coordinator/settings.json`, beside Herdr's own `settings.json` | Never |
| Issues (next) | The hub, `~/.local/state/coordinator/hub/issues/`, never in a team's repo | As user config |
| Worktrees (one per slot, `<repo>@<track>`) | Where Herdr makes them: `~/.herdr/worktrees/<repo>/<track>` on the agents' machine, through Herdr's own worktree dialog | Git |
| State (messages, landings) | Each machine's server: `~/.local/state/coordinator/` | Never |
| Secrets (GitHub logins, SSH keys) | Each machine's own tools (`gh`, ssh); referenced, never copied | Never |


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
