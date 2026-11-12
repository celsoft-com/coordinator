# Architecture

The roles, terms and trust Coordinator is built on, and the steps building it. Above "Building it", nothing says how; only what each part is and owns.

## Roles

1. **User:** one person. Coordinator is single-user; teams coordinate through their own tools (Jira, GitHub).
2. **Hub:** the user's one central place, on a machine they choose (now `2026-mac-mini`). It holds everything: the bus, issues, plans, documents, profiles, settings and the user's logins. It controls all work. If anything else is lost, the hub restores it.
3. **Machine:** any machine in the user's Herdr, the hub's own included and treated the same. A place agents run. It keeps only its worktrees' code, nothing that matters.
4. **Mod:** the user's view of the hub, from any computer running Herdr. It holds nothing; a new computer connects and sees everything as it was. The laptop can close at any time.
5. **Agent:** one Claude session working in a slot, on a machine.

## Terms

1. **Repo:** a GitHub repository work is done in.
2. **Issue:** a piece of work, kept on the hub with its plans, documents, comments and history.
3. **Track:** an issue's branch, the same in every repo working on it.
4. **Slot:** one repo's part of a track: its branch, its worktree on a machine, its current agent. On one machine until it's moved.
5. **Plan:** made by one slot's agent, kept on the hub with its issue; belongs to that slot. Its approval is told to that slot alone.
6. **Profile:** global on the hub, switched on for chosen repos: skills, agent setup, what agents are told at each event, actions, reminders.
7. **Secrets:** a repo's `.env.secrets`, kept by the hub, given to a slot's machine before its agent starts. No other ignored file is moved.
8. **Account:** a GitHub login, kept by the hub, given to machines.

## Moving a slot

The old agent pushes its branch and stops. The hub gives the new machine the slot's secrets, then starts a new agent there from the remote branch, briefed from what the hub keeps (issue, stage, plans, messages). Claude sessions are never moved.

## Talking

1. **Mod to hub:** the hub's API, HTTP over the user's tailnet (which encrypts it), with the user's token; the hub keeps only its hash, and a new one (`coord hub token`, through Herdr) ends the one before. Herdr is used only to install and update the hub, and to get the token.
2. **Agent to hub:** MCP to the hub over the same API, each agent with its own token given at launch, so the hub knows which slot is speaking and can cut off one agent alone.
3. **Hub to machine:** commands only, no server on machines. The hub runs them through its own herdr-core: set up a slot (worktree, branch, secrets, setup), start, restart and stop its agent; and the work agents hand it (landing, watching PRs), with the user's logins there.

## Trust

1. **Hub to machine:** the hub's own SSH key, added to each machine by the mod (which reaches every machine through the user's Herdr), and the machine added to the hub's herdr-core.
2. **Machine to hub:** only agents' tokens; no machine holds a key to the hub.
3. **Revoking a machine:** remove its key line and its agents' tokens.

## Keeping current

The mod installs and updates the hub; the hub installs and updates the commands on every machine before it runs them.

## Open

1. What the mod shows, and how the hub tells it of changes.
2. The hub's API and MCP tools, one by one.
3. Moving today's rebuild (per-machine servers, hubs as worlds, logins on the laptop) to this shape.

## Building it

Each step works on its own and is committed as it's done; the rest of the rebuild keeps working meanwhile.

1. **One hub, reached by its API:** the hub's `coord` server answers HTTP on the tailnet (encrypted by it) with the user's token; the mod talks to the hub that way, and Settings has one hub.
2. **Machines under the hub:** the hub adds each machine to its own herdr-core and keeps `coord` current there.
3. **Agents started by the hub, on any machine:** worktree, secrets, then the agent, connected back over MCP with its own token.
4. **Landing and PR watching,** run by the hub on the slot's machine.
5. **The user's logins,** sent by the hub to every machine.
6. **Moving a slot** from one machine to another.
