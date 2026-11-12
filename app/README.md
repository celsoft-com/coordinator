# Coordinator on the Herdr app

A clean-room rebuild of Coordinator as Herdr app mods, built one small piece at a time. Nothing here uses the old code in `src/`.

- `mods/`: the mods, one folder each, as they go into the app's `~/.config/herdr-app/mods/`.
- `mods/mod-sync/`: a development mod that mirrors `mods/` (itself included) and `layouts/` from the machine you develop on into the app, so a save there hot-reloads the mod in the app.
- `layouts/coordinator.json`: Herdr's main layout with Coordinator and Mod sync in the sidebar.

## Where things live

Like Herdr: control on the user's own computer, holding nothing it can't find again; the work and its state on each machine it runs on; the user's work on **hubs**, the machines they switch on as hubs in Coordinator's Settings. Each hub is its own world (its agents, issues and settings); nothing passes between hubs. A machine is a hub while its hub folder is there, so every computer with Herdr sees the same hubs; switched off, the folder is kept and comes back when it's switched on again.

| What | Where | Versioned |
|---|---|---|
| Shipped code (`coord`, its server, the mods) | This repo. The mod installs it on each machine at `~/.local/share/coordinator`; never edited there. | By us |
| Repo config (how it lands, landing scripts) and a team's profiles | `.coordinator/settings.json` and `.coordinator/profiles/<name>.json` in each repo, read from its default branch | By the repo's owners |
| A hub's settings (its development folder, throttle, repo overrides) and the user's profiles | That hub: `~/.local/state/coordinator/hub/settings.json` and `hub/profiles/<name>.json` | By the user, if they choose (the hub folder can be a git repo) |
| This computer's own (the sidebar lists, Mod sync's source) | `~/.config/herdr-app/coordinator/settings.json`, beside Herdr's own `settings.json` | Never |
| Issues (one folder each, its slug its track) | Its hub: `~/.local/state/coordinator/hub/issues/`, never in a team's repo | As a hub's settings |
| Worktrees (one per slot, `<repo>@<track>`) | Where Herdr makes them: `~/.herdr/worktrees/<repo>/<track>` on the agents' machine, through Herdr's own worktree dialog | Git |
| State (messages, landings, slot records, documents, change summaries) | Each machine's server: `~/.local/state/coordinator/` | Never |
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
