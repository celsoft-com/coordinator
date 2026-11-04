# CLAUDE.md

Coordinator: a bus and a Web Page for Claude Sessions running in Herdr. Every Session starts from here, as an agent the server launches; the bus tracks every one, lets them start and message agents, and the Web Page shows the complete state of everything. [DESIGN.md](DESIGN.md) is the design; this file is the short index.

## Principles

- **Free agents, rigid core.** No built-in roles, hierarchy, or rules about who talks to whom. Agents learn what agent types and message types exist and use them as they see fit. Only the core is fixed: identity, starting and stopping Sessions, message delivery, and the record of what happened.
- **Freedom, with helpful services.** A clean implementation, clear pathways, enablement, and helpful services, but freedom wherever it can be given. A rule in code exists only to prevent corruption, keeping state consistent (one live agent per slot, a holder in its issue's repo, a slug unique in its repo), never to force a way of working.
- **One MCP tool, ever.** The Port has exactly one MCP tool, `send`; every new capability is a new typed Message Type (body and reply as models), never another MCP tool.
- **Everything through the bus.** Starting agents, stopping them, and every message between them go through the bus, which records all of it.
- **The web server is the system.** One process holds the bus, serves the Web Page, talks to Herdr, and runs every background loop. With it down, nothing in the system runs.
- **Agents are fully defined.** Each agent type is one file stating its model, permissions, settings, skills, MCP servers, and files it loads, so an agent runs in exactly that configuration.
- **Agents see only their server's pieces.** A Session the bus starts loads no user-level settings, skills, or plugins (`--setting-sources project,local`): its MCP servers are the Port plus what its Agent Type names, and its skills are the plugins its Agent Type names from the server checkout (`harness/` unless it names others) plus the repo's own. Herdr's own Claude hooks are copied into its settings, so Herdr still sees it.
- **Herdr through its API only.** Every Herdr action and event goes through its socket API ([herdr/](src/lib/server/herdr)), never the `herdr` command.
- **No hooks.** This repo has no Claude Code hooks. Agents are seen through Herdr. The console's hooks module is only its tool guard, never a way of watching agents.
- **The console is Sean, no more.** One Session, the console, is Sean's interface: the server keeps it running in Herdr, its Port speaks as sean, and it has only the bus and its skills, so it can do through the bus only what the Web Page can ([agents/console.md](agents/console.md), [console/](console)).
- **Only what it started.** The bus records only Sessions the server started, found in Herdr by their Claude session id; a Claude it did not start is never recorded, even in a worktree, so two servers sharing one Herdr never show each other's agents.

## Terms

- **Repo:** a git clone the bus keeps a Repo Record for, named `org/repo`: its checkout's path and default branch, imported once from `<development folder>/repos/<org>/<repo>` (the git-workflow skill's layout), then added with `repo_add` (org/repo or any GitHub URL) and forgotten with `repo_forget`; nothing scans the disk for repos after the import. Its branches and worktrees are read from git when asked, never stored; a worktree outside the layout is an unknown worktree, listed on its page, never adopted ([system/repos.ts](src/lib/server/system/repos.ts), [repos.ts](src/lib/server/repos.ts), DESIGN.md Repos). Every agent works in its own worktree of one, `<development folder>/worktrees/<track>/<org>/<repo>` on branch `<track>`, made by Herdr from a workspace open on the repo's default branch (no Claude runs there), and runs in a tab of its own in the worktree's workspace.
- **Parity:** every worktree under `<development folder>/worktrees` is a slot the bus knows with a Herdr space, and every Herdr space on a worktree is one; anything else is adopted (`adopt`) or removed. Claude Code's own worktrees (`<repo>/.claude/worktrees/`, made by subagents and `--worktree`) are outside it and ignored.
- **Track:** the shared road agents go down together toward one goal, named by a git branch name such as `platform-conversion`. Agents in several repos are on the same track by naming the same one; each repo's part of it is a slot. Like a slot car set: a track of slots, each with a car whose driver can change.
- **Slot:** one repo's place on a track, `org/repo@track`: its branch (named for the track), its worktree, its Messages and issues, and whichever agent is driving it now. A slot outlives any one agent, and has at most one live agent. Messages, issues, and parents name slots, never Session ids.
- **Session:** one Claude conversation in a Herdr pane, with a unique id (its Claude session UUID). Every Session is an **Agent**: one the server started, driving one slot. Agents come and go in a slot.
- **Issue:** a piece of work in one repo, `org/repo#slug`, its slug unique in that repo, `open` (free), `held` (a slot holds it), or `closed`, the state enforced from its holder by the bus. Anyone opens one in any repo; only a slot of its own repo holds it; only open ones are ordered; a live holder hands it over only when asked and willing; only an explicit close ends it ([issues.ts](src/lib/server/system/issues.ts)).
- **Console:** Sean's own Session, outside any slot, in `<state>/console`, kept running by [console.ts](src/lib/server/system/console.ts) while the Console setting is on (a Sandbox starts with it off, and names its console `console-sandbox`). Its Port sends as sean, limited to its Agent Type's `messages`; it reads sean's Messages and is woken for them. No message starts one.
- **Agent Type:** a definition in `agents/<name>.md`: TOML front matter between `+++` lines (description, model, permission mode, skills, MCP servers, settings, files) and the text the agent is given at start.
- **No Remote Control:** nothing the server launches runs with `--remote-control`, since some Claude orgs disable it; Sean turns it on for a Session in Herdr when he wants it.
- **Message:** a typed record on the bus, from a slot (or sean) to a slot, sean, or the bus itself. Its **Message Type** has a name, a description of when to use it, and a JSON schema for its body.
- **Port:** the stdio MCP server each wired Session runs ([src/port/](src/port), run by the server's Node with tsx), with one tool, `send`, through which it does everything on the bus.
- **Lead:** a slot Sean gave control of another, its **Follower**, with `lead`; the bus types a handover into the follower and a briefing into the lead as Sean, then they talk over the bus ([leads.ts](src/lib/server/leads.ts), DESIGN.md Leads).
- **Stage:** which part of its work a slot is in, one word from the bus's Stage registry beside Herdr's state: seven fixed (the gated `land_review`, `landing`, `pr_open`, `landed` set only by the bus), the rest registered by agents with `stage_add` ([stages.ts](src/lib/server/stages.ts), DESIGN.md Stages).
- **Landing:** a slot's latest attempt to land its work through the bus with `land`, the only way agents' work reaches GitHub: the server checks the branch, then pushes it to the default branch or opens its PR, as the repo's **Landing Method** (`push` or `pr`, a repo setting set on the repo's Settings view with `repo_settings`) says, and watches a PR until it merges ([landings.ts](src/lib/server/system/landings.ts), [github.ts](src/lib/server/github.ts), DESIGN.md Landing).
- **Work PR:** a PR an agent opens with `pr` as a step of its work (a preview environment, a PR that bootstraps a system it deploys), never a landing: the server pushes its head and opens it as the org's account, auto-merge off, records it so `land` and `pr_close` tell it from a landing PR, and never watches it ([landings.ts](src/lib/server/system/landings.ts), DESIGN.md Landing).
- **Wake-Up:** the short `BUS:` line the server types into an idle agent whose slot has unread Messages, through Herdr's `agent.prompt`, which refuses while a Dialog is open; the Session then reads them with `send` type `read`.
- **Sandbox:** a separate bus (own state folder, port, and Herdr session) for work on the bus itself, so tests never touch the live one.

## Layout

TypeScript on SvelteKit (Node 22, pnpm), layered by responsibility; each layer uses only the ones below it, and every record is a zod schema.

- [src/lib/server/herdr/](src/lib/server/herdr): the only code that knows Herdr. `transport.ts` (its socket), `api.ts` (one typed method per call, typed events and `Subscription`s), `types.ts` (Herdr's own names), `pane.ts`, `service.ts` (what the system asks of Herdr: panes, launch, wake, end, watch), `integration.ts` (the hooks Herdr installed for Claude).
- [src/lib/schemas/](src/lib/schemas): the Field Schemas, one zod schema per kind of field (track, branch, slot, repo, slug, issue address and title, one-line text, link, commit, settings, and each repo's settings in `repoSettings.ts`), shared by the page and the server; `check.ts`'s `fieldError` shows a schema's first error under a field.
- [src/lib/server/](src/lib/server): `model.ts` (Session, Message, Issue, Repo), `bus.ts` (the typed store, `tmp/v1/bus.json`), `messages.ts` (Message Types, each body a zod schema that is also its catalog schema), `settings.ts`, `agentTypes.ts`, `launch.ts` (an agent's files and claude command), `leads.ts` (what a lead and its follower are told), `repos.ts` (the repos' git: clones, default branch, branches, worktrees), `github.ts` (GitHub's API for Landings, each call as its org's account), `resources.ts` (the server's job sampling the machine's memory, swap, disk, and load every 5 seconds, and each agent's memory), `throttle.ts` (the throttle's rules: levels and their steadiness), `stages.ts` (the fixed stages and the rules for naming and registering one), `tailnet.ts`, `sandbox.ts`, `paths.ts`, `log.ts`.
- [src/lib/server/system/](src/lib/server/system): the services, one responsibility each: `config`, `catalog`, `repos` (the repos the bus keeps, and each one's branches and worktrees joined to slots and issues), `launcher`, `slots` (bringing a known slot back up), `issues`, `landings` (checking and landing agents' work, pushing their branches, watching their landing PRs, opening and closing Work PRs), `messaging` (one handler per Message Type), `waker`, `tracker`, `cleanup`, `console` (keeps Sean's console running), `throttle` (holds new work, closes and pauses agents as memory runs short, and brings them back); `System` wires them together.
- [src/lib/server/web/](src/lib/server/web): `server.ts` (the process's listeners: the bus API and the page, built or Vite dev), `auth.ts` (pairing, shared with Python's `pair`), `view.ts` (what the page shows), `registry.ts` (how routes find their server), `answer.ts`.
- [src/routes/](src/routes) and [src/hooks.server.ts](src/hooks.server.ts): the page's endpoints and its pairing and CSRF checks; [src/lib/components/](src/lib/components) and [src/lib/page.svelte.ts](src/lib/page.svelte.ts): the Svelte page. SvelteKit 3: configured in `vite.config.ts`, and `#lib/...` (with the file's extension) replaces `$lib`.
- [src/server/main.ts](src/server/main.ts): the process (`serve` and `sandbox`). [src/port/](src/port): the per-Session MCP server, on the MCP TypeScript SDK.
- [src/coordinator/](src/coordinator): the Python that stays, Sean's commands `pair`, `revoke`, `claude`, and `install` ([install.py](src/coordinator/install.py), [install.toml](install.toml)).
- [mockups/](mockups): a plan's live mockups, the real Web Page built on its own with mock state answering its requests ([state.ts](mockups/state.ts), made by the server's own view code), inlined into one file by the plan skill's `inline`.
- [agents/](agents): Agent Type definitions. [console/](console): the console's plugin, its `bus` skill and a hooks module refusing every tool but the bus and Skill, tested with `claude plugin test console` and checked with `claude plugin validate console`; no other Agent Type loads it. [harness/](harness): Sean's skills (also a plugin, `harness/.claude-plugin`) and Claude config, placed for his own Sessions by the Install Manifest.
- `tmp/v1/`: live bus state, and `server.log`: every refusal, failed start, and unexpected error, one line each (git-ignored).

## Landing

This repo's Landing Method is `push`: an agent lands with the bus's `land`, which pushes the checked commit to `main`; no PR. Agents never push themselves (DESIGN.md Landing).

## Running

- `mise run serve`: build the page and start the live server (run it in its own Herdr pane). Only from the main checkout; a worktree is refused.
- `mise run sandbox`: run this checkout's server on a Sandbox, safe in any worktree beside the live one (see Working in a worktree).
- `mise run claude <org/repo> <track>`: have the server start an agent for Sean on a track, in the repo's slot, as the Web Page's Start agent does.
- `mise run pair`: a one-time code for pairing Sean's phone with the Web Page.
- `mise run install`: apply the Install Manifest.
- `mise run test`: every test: Vitest (`tests/*.test.ts`), Playwright in Chrome (`tests/page.spec.ts`), and pytest for the Python commands. While working, run only yours: `pnpm exec vitest run tests/<file>.test.ts` or `pnpm exec playwright test` (after `pnpm exec vite build`).
- **Live mockups for plans:** `pnpm exec tsx mockups/build.ts <out.html>` builds this worktree's Web Page on mock state into one file (the plan skill's Mockups); `--state <file.json>` replaces the default state, and `--answers <file.ts>` (a default-exported `(path, body) => response`, as [answers.ts](mockups/answers.ts)) answers the actions a plan is about. A mockup's link can open on a route, such as `#i=<issue>`.

mise tasks are for Sean and the system only; agents act on the system only through the Port's `send` tool.

## Working in a worktree

- **The live server is not this code.** It runs from the main checkout (`repos/seanodell/coordinator`) on the live bus, its state that checkout's `tmp/v1`. A change made in a worktree reaches it only once it is on `main` and the server restarts; an agent's skills are the server checkout's `harness/` too.
- **Never `mise run serve` here.** `--live` is refused outside the main checkout.
- **To see a change run, `mise run sandbox`.** It serves this worktree's code on a bus of its own in dev mode and prints JSON: `web` (open it), `pair` (a one-time code to type on that page), `bus`, `development`, `start_agent` (the command that starts an agent on it), and `instructions` for the agent running it. A change to a Svelte file hot-reloads the open page; a change to the server's code restarts it on the same ports (`tsx watch`). C-c, or SIGTERM to the process on its web port, stops it.
  - **State:** this checkout's `tmp/sandbox` (git-ignored); delete it for a fresh bus.
  - **Ports:** free ones, chosen once when the task starts, so sandboxes in several worktrees never collide with each other or the live server (8787, 8788); `--web-port` and `--bus-port` name them.
  - **Tailnet:** with Tailscale installed and connected, its page is also served at `https://<this Mac's tailnet name>:<its web port>/` (printed as `web`; `local` is the 127.0.0.1 one), given up when it stops. A port already proxied elsewhere is never taken over.
  - **Development folder:** the live bus's on first start, so its agents work in the real repos; a worktree with a Claude Session already in it is never reused. `--dev DIR` picks another (it must have a `repos` folder), and its settings dialog can change it.
  - **Herdr:** its agents open in Sean's Herdr; `--herdr-socket` sends them to a separate Herdr session instead.
  - **Starting an agent on it:** the page's Start agent, or the printed `start_agent` command (`mise run claude <org/repo> <track> --bus-port <its bus port>`).

## Code conventions

- **TypeScript:** strict; well-known libraries are welcome (zod, the MCP SDK, smol-toml); Vitest and Playwright for tests. Server code imports with relative paths and no extension, since Node runs it through tsx as well as Vite. **Python** remains only for Sean's commands, with pytest.
- **Validation is zod, written once:** every field rule is a Field Schema in [src/lib/schemas/](src/lib/schemas), never a hand-written check; Message Type bodies, records, page routes (`parsed` in [answer.ts](src/lib/server/web/answer.ts)), and the page's dialogs all use it, so a field is refused in the same words everywhere and the catalog shows the rule. Rules that need git or the bus's state (a kept repo, a track's clashes, a commit in the repo) are Context Checks on the server, after the schema. Loading `bus.json` stays lenient, so a new rule never refuses the live bus.
- **Strong types and SOLID:** every record is a typed model and every name an enum; each module has one responsibility; no logic is written twice.
- **Use libraries:** never hand-code what a standard library does better.
- **Design:** follow the `codebase-design` skill: deep modules, small interfaces.
- **Web Page design:** the Service Dark design system (Sean's Design System artifact, https://claude.ai/artifact/XojTV8J8EfSc7PeGztCVR4; read its `project/README.md`). Its Svelte kit (`kit/` without `kit/examples/`), `tokens.css` and `components/bundle.css` are copied byte for byte into [src/lib/service-dark/](src/lib/service-dark) and never edited here; re-aligning is copying them again. The page uses the kit's components, its `sd-` classes and tokens only, Lucide icons (the kit's `Icon`, else `@lucide/svelte`, 16px, stroke 2), IBM Plex, dark first, and its voice (sentence case, say the object). Our own layout is [src/app.css](src/app.css), tokens only. **No new components:** never write a UI component the kit lacks or fork one it has; ask Sean for the new component or the change in the design system. Where the kit has none yet (the track tree, rich property values, the panel, the throttle's notices), the page's existing markup stays on `sd-` classes until it does. The sidebar's state dot is Sean's choice over the system's rule that status color carries a word: its word is in its title and label.
- **Tests as you go:** write a test with each change, and while working run only the tests you just wrote.
- **Tests:** every Web Page behavior is tested in real Google Chrome through Playwright ([tests/page.spec.ts](tests/page.spec.ts)) against a real server loaded with realistic bus state, not only by string checks on rendered HTML.
- **Isolation:** tests and sandboxes never touch the live `tmp/v1/`; the server refuses the live state folder unless started with `--live`.
- **Commits:** commit each finished change as you go, without asking.
- **Tools:** pin tool versions in `mise.toml`; write automation as mise file tasks under `mise-tasks/`. Never run `mise exec`.
- **No auto memory:** lessons go in this file, DESIGN.md, or a skill.
