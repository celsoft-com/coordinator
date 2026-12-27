# Coordinator on the Herdr app

Coordinator is a mod for the Herdr app, and the `coord` command it installs. [The repo's README](../README.md) says what it does and how to install it.

- `mods/coordinator/`: the mod, as it goes into the app's `~/.config/herdr-app/mods/`, and `coord`, the command it installs on the hub and every machine.
- `tests/`: every test (`mise run app-test`); `mise run app-check` parses every file and checks the shipped skills bundle; `mise run herdr-core-check` checks what Coordinator relies on from herdr-core against the real one, and app-check fails once herdr-core updates until it's run.
- [ARCHITECTURE.md](ARCHITECTURE.md): the design and its build steps.

## How it fits together

1. **The mod** is the user's view, in the Herdr app on any computer. It holds nothing but its own settings: it reaches the hub through the hub's API, asks it for every piece of work, and draws what the hub's State says; the hub opens every slot's space in Herdr.
2. **The hub** is one machine the user chooses in Settings, Hub. It holds everything (issues, messages, slot records, documents, profiles, repos, skills, the user's GitHub accounts) and its server (`coord serve`) runs everything: the API, landings and the PRs they open, the throttle, and giving the user's accounts to machines.
3. **Machines** are where agents run: those the user switches on in Settings, Hub, Machines, the hub's own computer listed like any other. The hub reaches each through its own herdr-core (with the hub's SSH key) and keeps `coord` there current. A machine has no server: the hub runs `coord` there for each piece of local work (`coord step <name>`: a landing's git work, pushing a branch, a work PR; `coord stats` for the throttle; `coord slot receive` for a launch file).
4. **Agents** each work in one slot (`repo@group`: a repo's place in a group the user made), on the machine the user picked. Each has one MCP server, the Port, with one tool, `send(type, body)`, beside the user's own MCP servers; every type is a request the hub answers as that slot alone, known by the agent's own token. The hub delivers messages to agents through herdr-core (`hc send`).

## Where things live

| What | Where | Versioned |
|---|---|---|
| Shipped code (`coord`, the server, the mod) | This repo. The mod installs it on the hub, which installs it on each machine, at `~/.local/share/coordinator`; never edited there. | By us |
| Repo config (how it lands, landing scripts, whether its pushes are checked for private names) and a team's profiles | `.coordinator/settings.json` and `.coordinator/profiles/<name>.json` in each repo, read from its default branch | By the repo's owners |
| The hub's settings (development folder, machines, throttle, GitHub by org), the user's profiles, the repos list, the skill installs, the user's own settings per repo | The hub, `~/.local/state/coordinator/hub/`: `settings.json`, `profiles/`, `repos.json`, `skills.json`, `repos/<repo>.json` | By the user, if they choose (the folder can be a git repo) |
| Issues, with their plans and documents | The hub: `hub/issues/<slug>/`, never in a team's repo | As the hub's settings |
| Messages, slot records, Change Summaries, landings being watched, throttles | The hub: `~/.local/state/coordinator/` (`messages.jsonl`, `slots/`, `changes/`, `state.json`, `throttle.json`) | Never |
| Tokens | The hub keeps only hashes: the user's (`hub/api.json`, the mod keeps the token on its computer), each agent's (`hub/agents.json`, the token itself only in the slot's launch file on its machine, mode 600), and each paired browser's (`hub/browsers.json`, the secret only in that browser's cookie) | Never |
| Worktrees (one per slot) | `~/.herdr/worktrees/<repo>/<group>` on the slot's machine, where Herdr's own worktree mod puts them | Git |
| A slot's launch file | Its machine: `~/.local/state/coordinator/launch/<repo>/<group>/launch.json`, written by the hub at each start and resume | Never |
| Secrets | The hub: `hub/secrets/secrets.json` (600, in a 700 folder), one list for every repo, set from the mod as input only; no other machine keeps a copy: each reaches only a managed script the user approved that names it, as input to its process (`script` on the bus) | Never |
| GitHub accounts | gh on the hub, signed in from Settings, GitHub; given by the hub to each machine's gh (what a machine got is in its `~/.local/state/coordinator/github.json`) | Never |
| This computer's own (sidebar lists, Mod sync, the chosen hub and its API token) | `~/.config/herdr-app/coordinator/settings.json`, beside Herdr's own `settings.json` | Never |

## Developing on another machine

The app runs on your own computer; the code lives on the machine you develop on, which the app has as a machine (Settings, Machines).

1. On your own computer, make a layout of your own from Herdr's main (Herdr docks a new mod only into a layout that isn't its own), then copy Coordinator into the app; it adds its panel, views and buttons to that layout, which is yours from then on:

   ```sh
   herdr-app do layout.clone '{"name":"main","as":"coordinator"}'
   rsync -a <machine>:<checkout>/app/mods/coordinator/ ~/.config/herdr-app/mods/coordinator/
   ```

2. In Coordinator's Settings, under Mod sync, pick the machine and type the folder of mods there (`<checkout>/app/mods`, `~/` allowed). Mod sync pulls with rsync over SSH, as this computer's Herdr reaches that machine, so it must be one reached by SSH.
3. A change to the mod leaves its one version (`shared/version.json`) as it was: landing raises it (`app/pre-land.mjs`), so branches never clash on it; in a checkout Mod sync syncs from that isn't landed to, run `mise run app-version` to raise it. Mod sync mirrors a mod into the app with rsync only when its version there differs from the app's, deleting what the repo no longer has (never a layout: the app's layouts are yours, and Herdr writes them), and it reloads within two seconds. The mod then copies coord to the hub, the hub's server restarts on it, and the hub brings every machine's copy up to date before it next runs coord there. Run `herdr-app check ~/.config/herdr-app/mods/<name>` after a change.
