# Coordinator

Coordinator runs many [Claude Code](https://claude.com/claude-code) agents at once, across your repos and your machines, from one panel in [Herdr](https://herdr.dev).

It's a mod for the Herdr app. You file issues and start agents on them; each agent works in a git worktree of its own, asks you what only you can decide, and lands its work when it's done.

## What it does

- **Issues, slots and groups.** An issue is a piece of work in one repo. An agent takes it on in a slot: its own branch, worktree and space in Herdr. Groups keep slots that belong together, and one of them can lead the rest.
- **Runbooks.** A slot's work is a list of steps, handed to its agent one at a time: read, plan, build, check, land. You can edit them, or write your own.
- **You decide what matters.** Plans, questions and landings wait for you in the panel, and a gated issue lands only once you say so.
- **Landing.** Agents never push. Coordinator lands each branch, straight to the default branch or as a pull request, one at a time per repo.
- **Many machines, one hub.** One machine you choose is the hub, which keeps everything. Agents run on any machine you switch on, and starts are held on one that runs short of memory.
- **Secrets stay with you.** The hub keeps each repo's secrets. No agent is given a value: only a script you read and approved runs with them.

## What you need

- **The Herdr app** on your own computer.
- **A hub:** a Mac or Linux machine (WSL counts) that stays on, with [Tailscale](https://tailscale.com) running and MagicDNS and HTTPS certificates turned on. It can be your own computer.
- **On the hub and every machine agents run on:** Node 18 or newer, git, Claude Code signed in, and GitHub's `gh`. Coordinator checks each machine and says what's missing and how to get it.

## Install

There's no packaged release: the mod goes into the app from a clone of this repo.

1. Make a layout of your own in Herdr, since a new mod docks only into one that isn't Herdr's:

   ```sh
   herdr-app do layout.clone '{"name":"main","as":"coordinator"}'
   ```

2. Copy the mod in:

   ```sh
   git clone https://github.com/celsoft-com/coordinator.git
   rsync -a coordinator/app/mods/coordinator/ ~/.config/herdr-app/mods/coordinator/
   ```

3. In the Coordinator panel, open Settings, Hub, and choose your hub. Coordinator sets it up, and then each machine you switch on.
4. Sign in to GitHub under Settings, GitHub, and add your first repo from Repos.

## More

- [app/README.md](app/README.md): how the parts fit together, where everything is kept, and how to develop it.
- [app/ARCHITECTURE.md](app/ARCHITECTURE.md): the design.
- [CLAUDE.md](CLAUDE.md): what agents working on this repo follow, starting with its tenets.

## License

[MIT](LICENSE)
