# Architecture

The roles, terms and trust Coordinator is built on, and the steps building it. Above "Building it", nothing says how; only what each part is and owns.

This is a working record agents keep up to date, not a list of the user's decisions: the user doesn't read it. Treat anything here as a claim to check with the user before building on it, never as settled; when something here turns out wrong, fix it here.

## Roles

1. **User:** one person. Coordinator is single-user; teams coordinate through their own tools (Jira, GitHub).
2. **Hub:** the user's one central place, on a machine they choose (now `2026-mac-mini`). It holds everything: the bus, issues, plans, documents, profiles, settings and the user's logins. It controls all work. If anything else is lost, the hub restores it.
3. **Machine:** any machine in the user's Herdr switched on in Settings, Hub, Machines, with `coord` kept there by the hub. A place agents run. It runs no server of ours and keeps only its worktrees' code and its slots' launch files, nothing that matters. Being the hub and being a machine are unrelated: the hub's own computer runs agents only if it's switched on as a machine, and the hub is never itself a choice of where work runs.
4. **Mod:** the user's view of the hub, from any computer running Herdr. It holds nothing; a new computer connects and sees everything as it was. The laptop can close at any time.
5. **Agent:** one Claude session working in a slot, on a machine.

## Terms

1. **Repo:** a GitHub repository work is done in.
2. **Issue:** a piece of work, kept on the hub with its plans, documents, comments and history. It names no group or lead: any number of slots, in any groups, work on it at once, each its own.
3. **Group:** agents organized as the user names them: the slots the user puts in it, one its lead and the rest following. Its slots work on issues, each on one at a time.
4. **Slot:** one repo's place in a group: its own branch, its worktree on a machine, the issue it works on now, its current agent, shown as a space in the user's Herdr. Addressed `repo@group`, never by its machine (the machine is a property of the slot), so moving it renames nothing. On one machine until it's moved; the user picks the machine at start (preset to their last pick).
5. **Plan:** made by one slot's agent, kept on the hub with its issue; belongs to that slot. Its approval is told to that slot alone.
6. **Profile:** global on the hub, switched on for chosen repos: skills, agent setup, what agents are told at each event, actions, reminders.
7. **Repo Secrets:** a repo's env file of secrets, kept by the hub, given (as input, only when changed) to each machine running a slot of the repo, before its agent starts and whenever the user changes one; scripts there run with them through `coord-secrets run`. No other ignored file is moved.
8. **Account:** a GitHub login, kept by the hub, given to machines.
9. **Throttle:** one per machine agents run on, kept by the hub from that machine's own readings of its memory and its agents': when a machine runs short, starts there are held and agents there closed or asked to stop.

## Moving a slot

The old agent pushes its branch and stops. The hub prepares the slot on the new machine (worktree from the remote branch, secrets, launch file), then opens its space there, its new agent briefed from what the hub keeps (issue, stage, plans, messages). Claude sessions are never moved.

## Talking

1. **Mod to hub:** the hub's API, HTTP over the user's tailnet (which encrypts it), with the user's token; the hub keeps only its hash, and a new one (`coord hub token`, through Herdr) ends the one before. The mod only asks the hub and draws what its State says: every piece of machine work (starting, resuming, taking on and closing slots and their spaces, worktrees, removals, setup checks, stats) is the hub's. It reaches a machine through Herdr (`bootstrap.js`) only for what no hub can do yet: finding and setting up the hub, putting coord's code there by version (never through the API) and starting its server, getting the token, checking the hub can run `coord` at all, and giving a machine the hub's SSH key (with its host keys) when the user switches it on.
2. **Agent to hub:** everything an agent does with Coordinator is one MCP tool, `send(type, body)`, on its Port, which calls the hub over the same API with the agent's own token given at launch, so the hub knows which slot is speaking and can cut off one agent alone. Agents never run `coord`; the Port sits beside the user's own MCP servers.
3. **The hub answering:** its server answers quick requests itself (messages, issues, documents, plans, stage, slot records) and runs slow ones (landing, anything on a machine, gh, Claude drafting an issue) in a process of their own, so nothing holds it up: landings and the watching of their PRs run in processes of their own, delivery and the throttle's actions are handed to herdr-core without waiting, and machines are read asynchronously.
4. **Hub to machine:** `coord` commands only, run through the hub's own herdr-core, each the machine's local work: `coord slot receive` (a slot's launch file), `coord step <name>` (a landing's git work, pushing a branch, a work PR, a worktree's secrets), `coord stats` (memory, for the throttle), `coord github receive` and `orgs-receive` (the user's accounts). The hub makes a machine's `coord` its own before it first runs it there. The hub also starts and ends agents' terminals there through herdr-core, labelled with the Herdr app's space and tab (`herdr.space`, `herdr.tab`), so the app shows each in the slot's space; the mod never opens or closes an agent's space.
5. **To an agent:** delivered by herdr-core (`hc send`, which waits on the user's unfinished draft and tags the sender), recorded on the hub first.
6. **What an agent is given:** its brief, skills and tool are read as it starts, and a change to any of them reaches it at its next start; nothing is typed into a running agent's or the console's conversation to say so. Both tools list each type in one short line (Claude Code keeps only 4,096 characters of a tool loaded up front), and `catalog` on the bus gives each type in full.

## Trust

1. **Hub to machine:** the hub's own SSH key, added to each machine by the mod (which alone reaches a machine before it has that key, through the user's Herdr), and the machine added to the hub's herdr-core.
2. **Machine to hub:** only agents' tokens; no machine holds a key to the hub.
3. **Revoking a machine:** the hub removes its key line there and forgets it; its agents' tokens go with its slots.

## Keeping current

The whole mod has one version (`shared/version.json`): its own files and coord's three folders, by who needs them (`shared/`, `worker/`, `hub/`), each hashed there. It's raised with every change, so a version check is all any copy needs. The mod copies coord's folders to the hub through Herdr when the hub's version is older, missing or not intact, and never touches a newer one; the hub rsyncs `shared/` and `worker/` straight into a machine's coord folder when that machine's version isn't the hub's, sending only what differs and deleting what it doesn't have. A copy on the hub is staged and installed by its own installer, whole or not at all, into `versions/<version>/` with `current` switched by one rename. The hub's server runs under a plain sh loop that restarts it and rolls back from a version that can't stay up. For development, Mod sync mirrors a mod from the repo into the user's app the same way, only when its version differs, never touching a layout (the user's own, which Herdr writes).

## What the mod shows

The mod draws only the hub's State. It holds one copy of it in memory, shared by every view: loaded from the hub's API once, then kept current from `/events` (one request at a time, answered when the hub has an Event), applied with the hub's own reducer. Nothing in the mod polls: views redraw when an Event changes State or the user acts. An action is a request to the hub, and its result comes back as Events. Off the hub's State the mod reads only Herdr's own live data (which space is focused, the spaces that aren't slots) and this computer's settings file when it changes.

## Building it

Alongside the steps: the bus (each agent's Port with its one `send` tool, answered by the hub as its slot, every agent action a type of it), leads and followers, the hub's server answering quick requests itself, `coord` doing only each machine's local work, and a throttle per machine (all done).

Each step works on its own and is committed as it's done; the rest of the rebuild keeps working meanwhile.

1. **One hub, reached by its API** (done): the hub's `coord` server answers HTTPS at its Tailscale name (Tailscale's certificate) with the user's token; the mod talks to the hub that way, and Settings has one hub.
2. **Machines under the hub** (done): the hub adds each machine to its own herdr-core and keeps `coord` current there.
3. **Agents on any machine** (done): the user picks the machine; the hub prepares the slot there (worktree, secrets, launch file, token); the hub opens its space running the agent, which reaches the hub over MCP with its own token.
4. **Landing and PR watching** (done): the hub lands every slot, asking the slot's machine for each git step (`coord step <name>`), and watches PRs from the hub; an agent lands with `land` on the bus. Pushing a branch, work PRs and secrets go the same way.
5. **The user's logins** (done): the hub gives every gh account, and which acts for each org, to every machine agents run on (`coord github give`), on a timer, when a machine is added, and after a sign-in or sign-out.
6. **Moving a slot** from one machine to another.
7. **`catalog` on the bus** (done): every type in full as it is now.
