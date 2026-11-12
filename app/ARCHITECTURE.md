# Architecture

Draft: the roles, terms and trust Coordinator is built on. Nothing here says how; only what each part is and owns.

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

1. **Mod to hub:** the hub's HTTPS API, over the user's tailnet, with the user's token. Herdr is used only to install and update the hub.
2. **Agent to hub:** MCP to the hub over the same HTTPS, each agent with its own token given at launch, so the hub knows which slot is speaking and can cut off one agent alone.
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
