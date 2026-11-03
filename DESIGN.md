# Design

v1, settled with Sean on 2026-11-01. The earlier command-and-control system (Overwatcher, Maintainer, Architect, Planners, roles, routing rules, Work Queue, Landings, Decisions, hooks) is retired; git history keeps it.

## What Sean gets

- **Every Session starts here.** Sean starts agents from the Web Page or `mise run claude`; a Claude started any other way is not the bus's concern.
- **A complete picture.** The Web Page shows every Session the server started, every agent under the Session that started it, each with Herdr's state, its task, what it last reported, and every message it sent and got.
- **Agents that use the system freely.** Every agent is told its repo, track, and slot, and which Agent Types and Message Types exist, and uses them as it sees fit: starting agents, messaging any slot, stopping agents, and working issues.
- **Tracks agents go down together.** A track is the shared road toward one goal; each repo on it has a slot, and agents in several repos on one track work toward the same place.
- **Lasting lines of work.** A slot outlives any one agent: a message to a slot the bus knows brings it back up with a new driver.
- **An issue tracker.** Issues per repo, held by slots, with clear rules for taking and handing them over.
- **Repos the bus keeps.** Each repo's checkout and default branch on the bus, and its branches and worktrees joined to the slots, agents, and issues on them.
- **Exact configurations.** Each agent runs exactly as its Agent Type defines it.
- **A safe place to work on the bus.** Bus work runs against a Sandbox, never the live bus.

## The server

One Node process (`src/server/main.ts serve`, run by `mise run serve`, TypeScript on SvelteKit) is the whole system; Sean's commands `pair`, `revoke`, `claude`, and `install` stay Python, sharing its pairing files and its bus API:

- **Bus state:** one JSON document of typed records, kept in memory on Node's one thread and written atomically on every change (`tmp/v1/bus.json` live): Sessions, Messages, Issues, settings, the catalog's fingerprint, and the throttle's state.
- **Two listeners:** the Web Page on 127.0.0.1:8787 (tailnet only, paired cookie and CSRF token on every post; at start the server has `tailscale serve` proxy HTTPS 8443 of this Mac's tailnet name to it, when Tailscale is installed and connected and that port proxies nothing else, and keeps it across restarts, [tailnet.ts](src/lib/server/tailnet.ts)) and the bus API on 127.0.0.1:8788 (never exposed), which the Ports use. The page is SvelteKit's: its built handler, or Vite's dev server in a Sandbox; its routes find their server through a header the server sets on each request, since several servers can share one process in tests. It follows the Service Dark design system: the app shell (a sidebar of tracks and their slots with this Mac's resources at its foot, a top bar with breadcrumbs and page actions, a 1080px content column), panels, property lists, badges, tabs, and dialogs, dark first and light when the system prefers it; pairing is the system's auth card with a code input, one box per character.
- **Herdr tracker:** subscribes to Herdr's socket events (`events.subscribe`: panes created, closed, updated, exited, agent detected, and each pane's agent status) and keeps each Session the server started in step with its pane, found by its Claude session id. A Claude the server did not start is never recorded.
- **Launcher:** starts agents in Herdr tabs from their Agent Type.
- **Waker:** types a Wake-Up into idle wired Sessions with unread Messages.
- **Resources and the throttle:** a job samples memory, swap, disk, and load every 5 seconds for the sidebar, and the throttle acts on each sample (see The throttle).
- **Herdr through its API only:** every action and event uses Herdr's socket API, never the `herdr` command.

## Sessions

- **Only agents:** every Session is one the server started. There is no global bus MCP, and `mise run claude <org/repo> <track>` asks the server to start an agent, as the page does. A bus saved with Sessions Sean started himself drops them when it loads; one saved before tracks and slots, naming a Session's track `key`, is refused until converted.
- **Ids, tracks, and slots:** every Session's id is its Claude session UUID (assigned at launch with `--session-id`). An agent's track is a git branch name of at most 100 characters, in any case: its label on the page, its Herdr tab, and its worktree branch. The shared Track schema checks git's rules that need no git, on the page as Sean types and on the bus; the server then asks `git check-ref-format --branch`, and refuses a track that is the repo's default branch, one differing only by case from a known track or branch (macOS holds them as one folder and one ref), and one above or below a branch of the repo (git cannot hold `web` beside `web/login`). Its slot, `org/repo@track`, is unique among live agents, and is its Claude name; a track has one slot per repo, so agents in several repos share it. The sidebar groups by track, one level per slash, and a track's slots show one entry per repo under it. Clicking a live slot there also switches Herdr to its pane (`pane.focus`, through the page's `focus` endpoint); an ended one only shows its page. A worktree already at its slot's place is adopted with the adopt Message Type: the bus records the slot with no agent running, and a message to it brings it up with a fresh agent told the slot was given to it. It lists every Session the bus still knows, ended ones dimmed, until the trash can's Forget removes it: a slot shows once, as its live agent or else its latest Session.
- **Agent:** started by the bus on a `start` Message with a type, track, task, and repo (default: its starter's). Its parent is the slot (or sean) that sent the `start`. Its prompt states its repo, track, slot, and worktree.
- **Slots outlive agents:** the bus's Sessions are its record of every slot. A message to a slot the bus knows but no agent is running in is held, and the bus brings the slot back up, taking the first step that works: reconnect to its Claude if Herdr shows it still running; resume its conversation (`claude --resume`) in an empty pane of its worktree, else a new tab; start a fresh Claude there, told it was restarted and to work out where things stand, with its task; recreate the worktree from its branch through Herdr, and clone the repo with the git-workflow skill's `clone` task, when either is gone. A step fails when Claude does not show in its pane within a minute. A slot the bus never knew is refused. `resume` does the same on request.
- **Worktrees through Herdr:** an agent works in `<development folder>/worktrees/<track>/<org>/<repo>` on branch `<track>`. The Herdr layer finds the workspace open on the repo's main checkout (its default branch), or makes one with no Claude in it, and asks Herdr to create the worktree from it (`worktree.create`), so Herdr groups every worktree under its repo; an existing worktree for the branch is reused only while no Claude Session runs in it other than one the bus knows as ours (a Session it started, kept as data on the bus), so two servers sharing one Herdr never put two Sessions on one branch; otherwise the start is refused, saying which Session is there. Claude runs in a new tab of the worktree's workspace, since Sean's Herdr layout may replace the panes a new workspace opens with. Stopping closes the tab; the worktree and branch stay.
- **State for the page only:** Herdr's state (working, idle, blocked, done), the task, and the latest `status` text. Nothing else is decided from them.
- **Stages:** beside Herdr's state, each slot has a stage, one mnemonic word for which part of its work it is in, from one Stage registry for the whole bus ([stages.ts](src/lib/server/stages.ts)); it never repeats a Herdr state. Six are fixed: `planning` (set at start, and by a new message to a landed slot), `plan_review` (an `ask` kind plan), `building` (`issue_plan` approved, for the issue's holder), which agents may also name; and the gated `land_review` (an `ask` kind done), `landing` (the agent's first send after that ask), and `landed` (`landed`, whose note becomes the description), which only the bus sets, so cleanup can trust them. An agent names a stage with `status` (stage, text?); an unregistered or gated one is refused, and so is any `status` after `landed` until new work arrives. When none fits, it registers one with `stage_add` (name, usage): lowercase snake_case, one to three words, at most 24 characters, new, and not a Herdr state, recorded with who added it; the catalog lists every stage with its usage, so a registration announces a changed catalog. The stage rides on the slot's record, carried to its next agent, except that a landed slot's next work is `planning`. The page shows it beside the state chip, never in the sidebar; cleanup ticks the worktree and branch only for a `landed` slot (the branch only with nothing unpushed), and warns otherwise, never refusing.

## The throttle

Resources run short when agents run together; the throttle, a server job fed by the resources job's sample every 5 seconds ([throttle.ts](src/lib/server/throttle.ts) for its rules, [system/throttle.ts](src/lib/server/system/throttle.ts) for what it does), holds back and eases load. Built 2026-11-02, Sean's choices marked.

- **Levels:** ok; soft, memory short (macOS pressure warning, available memory at or below 15% of RAM, or swap at or above 50% of RAM); hard, memory nearly out (pressure critical, 5%, or 75%). Each limit, and the throttle itself, is a setting. A level rises after two samples in a row above it and falls only after a minute below it.
- **Soft:** new work is held (Sean: hold, not refuse): an agent's `start`, a message that would bring a stopped slot up, and `resume`, queued on the bus and answered held; and idle agents with nothing to read are closed, longest idle first. Blocked agents are never closed.
- **Hard:** working agents are paused, biggest first by the memory of their process tree (`ps`, found by session id) (Sean: ask, then force): the bus messages the agent to stop at a safe point and send `paused`, typed in even while it works; it is closed as `paused` when it does, or interrupted and closed after 3 minutes.
- **Easing off:** below hard, paused agents come back one a minute, oldest first, resuming their own conversation with a message to carry on; every paused agent is back before held work runs, one item at a time, once all is clear. Easing off also needs the latest sample clear, so one bad sample never brings anything back.
- **Sean's agents** follow the same rules, but go last (Sean's choice).
- **The console** is never closed or paused, and never counts as an agent left to close (Sean: it may be the one place he can act), since the throttle acts only on Sessions with a slot.
- **Disk and load** only hold new work (Sean's choice: closing agents frees neither): free disk at or below 10%, or load at or above twice the cores.
- **Pacing:** one action at a time, 30 seconds apart, since memory frees slowly.
- **Telling Sean:** a banner on every view says each condition in force, what it means, and what the throttle is doing; low disk, high load, and memory short with nothing left to close are messaged to Sean once each, and again only after they clear and return. Held work on the Overview has Start now, which is the `start_now` Message Type sent as sean; `throttle` reads the same view over the bus. Off, the throttle holds and closes nothing, but still runs held work and brings paused agents back.
- **State on the bus:** the level, held work, the agent asked to pause, the last action, and what Sean was told, so a restart carries on.

## Agent Types

`agents/<name>.md`: TOML front matter between `+++` lines, then the text the agent gets as its appended system prompt.

- `description`: when to use it, shown in the catalog like an MCP tool's description.
- `model`, `permission_mode`, `effort`.
- `settings`: a table written as the agent's `--settings` file, with Herdr's own Claude hooks added.
- `mcp`: extra MCP servers beside its Port.
- `files`: files whose text is appended after the body.
- `remote_control`: on or off.
- `tools`: the built-in tools it has (claude's `--tools`); all when unset.
- `plugins`: plugin folders it loads, relative to the checkout; `["harness"]` when unset.
- `messages`: the Message Types its Port may send; all when unset. A Session reads a catalog of only these.
- `sandbox`: run against a Sandbox bus (set aside for v1; see Not yet built).

Isolation: a launched Session loads no user-level settings, skills, or plugins (`--setting-sources project,local`, checked on 2026-11-01: only built-in skills, org-managed plugins, the repo's own, and what the launch names remain). Its skills are the server checkout's `harness/` as a plugin (`--plugin-dir`), so a server run from a worktree tests that worktree's skills. Herdr's Claude hook, which reports the Session id from its pane, comes from user settings, so the Herdr layer reads the hooks Herdr installed and the launch copies them into the agent's settings.

Launch: in the agent's worktree (above), `claude --mcp-config <file> --strict-mcp-config --model ... --permission-mode ... --setting-sources project,local --plugin-dir <checkout>/harness --settings <file> --append-system-prompt-file <file> --session-id <uuid> --name <agent> "<task>"`. Flags taking a list come first and a single-value flag last, so the task is never read as a flag's value. An agent started in a folder Claude does not trust yet waits at Claude's trust screen until Sean answers it in Herdr; the page says so once it has been starting for 20 seconds. Stopping types `/exit` and closes the tab; the Claude session stays on disk to resume.

## The console

Sean's own interface to the system from the Claude app, settled with Sean on 2026-11-02 ([agents/console.md](agents/console.md)).

- **Always running:** while the Console setting is on (the live server's default; a Sandbox starts with it off so Sean can try it there first), the server's console loop ([console.ts](src/lib/server/system/console.ts)) keeps one console Session up, with Remote Control, every 15 seconds taking the first step that works: reconnect to it in Herdr, resume its conversation, or start a fresh one; after a failed try it waits five minutes. Turning the setting off ends it. It runs in `<state>/console`, an empty folder outside any repo, in a Herdr workspace of its own, and is named `console` in the Claude app (`console-sandbox` from a Sandbox).
- **No more than the page:** its built-in tools are only Skill (`--tools Skill`), its only MCP server is the Port, its permission mode is `dontAsk` with only the bus and Skill allowed, and its mod refuses any other tool. Its Port speaks as sean, limited to the Message Types the page uses (`message`, `start`, `stop`, `issue_open`, `issue_assign`, `issue_comment`, `issue_close`, `issue_move`) the page's Start now (`start_now`), `leash` and `lead`, and the read-only ones (`read`, `slots`, `issues`, `history`, `throttle`). The throttle never closes or pauses it. No `start` or `adopt` may name the console's Agent Type, from an agent or from sean.
- **Its role:** the interface, never the worker: it reports, relays, and acts on the bus at Sean's word, and sends real work to agents.
- **Sean's inbox:** it reads sean's Messages (`read` marks them delivered, as Sean reading them) and the waker wakes it when sean has unread ones.
- **Introduced:** a fresh console's first prompt asks it to introduce itself and sum up the bus, so Sean finds it ready when he opens it in the app; a resumed one carries on its conversation.
- **Its plugin:** [console/](console) holds the `bus` skill and a hooks module that refuses every tool but the bus and Skill, a third guard beside `--tools` and `dontAsk`. Only the console's Agent Type names the plugin, so no other Session loads it.
- **No UI in the app:** a band and pane drawn by a Claude Mod were built and dropped on 2026-11-02: with Claude Code 2.1.316 the Claude app never attaches to a Remote Control session as a mod surface (only local sessions the desktop app starts draw mods), so they showed only in Herdr. The console's replies are its interface.
- **On the page:** the sidebar's foot shows the console's state; its setting is in the settings dialog.

## Messages, the Port, and Wake-Ups

- **The Port** is a stdio MCP server per wired Session ([src/port/](src/port), on the MCP TypeScript SDK, run by the server's Node with tsx as its loader), with one tool, `send(type, body)`. Everything a Session does on the bus is a typed Message through it.
- **Wake-Ups, not channels.** Sean's choice on 2026-11-01: no Claude Code channels, ever. When a wired Session has unread Messages and Herdr shows it idle or done, the server types one line, `BUS: N new from <senders>. Read them with the bus send tool, type read.`, through Herdr's `agent.prompt`, which refuses while the agent is blocked on a Dialog. It tries again after a minute while they stay unread. The Session reads them with `read`, which marks them delivered. Agents also read between steps of long work.
- **The catalog:** the list of Agent Types and Message Types, each with its description and body, the running slots, and the repos. A new agent gets it in its start prompt. At start the server fingerprints the Agent and Message Types; when that changed, every running slot gets a `catalog` Message from the bus, and the `read` that delivers it returns the new catalog.
- **Addressing:** a Message goes to a slot or sean, and may name the issue it is `about`. The sender is the slot of the Port's token, never a field.
- **Message Types:** `message` (to, text, about?), `start` (type, track, task, repo?, leash?, keep_open?), `ask` (kind, text, about?), `landed` (commit, note?, about?), `leash` (to, leash?, keep_open?, sean's alone), `lead` (to, lead?, sean's alone), `adopt` (type, track, repo, task), `stop` (to), `resume` (to), `status` (stage, text?), `stages`, `stage_add` (name, usage), `paused` (note?), `throttle`, `start_now` (held, sean's alone), `read`, `slots` (track?, repo?, live?), `history` (with?, about?, unread?, limit?); and for issues `issue_open` (slug, title, description?, repo?, holder?), `issue_take` (issue?), `issue_move` (to), `issue_assign` (to), `issue_ask` (reason), `issue_hand_over`, `issue_keep` (reason), `issue_release`, `issue_comment` (text), `issue_plan` (link, approved?), `issue_close` (note), `issues` (repo?, state?, holder?); and for repos `repos` (repo?, fresh?), `repo_add` (repo), `repo_forget` (repo, sean's alone).

## Approvals

How an agent gets Sean's word, lands its work, and is seen going quiet, settled with Sean on 2026-11-02 (plan: https://claude.ai/artifact/RnhKDj3BNK33yMDkHAKrs5).

- **Asks in the agent's own session:** an agent sends `ask` (plan, done, or question, a one-line text, the issue), then asks Sean with Claude's AskUserQuestion in its own session, where he answers with the whole conversation in front of him. The ask is recorded to sean, so the console hears of it; it stays open until the agent's next Message, its sign it was answered ([model.ts](src/lib/server/model.ts) `openAsk`). The page lists open asks on the Overview as Waiting on you, with Open its pane, and the agent's dot and chip read waiting.
- **Reaching it:** every agent runs with Remote Control while the setting is on, so each session is in the Claude app by its slot; Herdr shows it blocked on the prompt meanwhile.
- **The leash:** on the slot's record, so it outlives any one agent: `gated` (the default) asks before building and before landing, `free` asks neither; `keep_open` keeps the agent up after landing. Set at start (the Start dialog, a `start` body) and changed by sean with `leash` (the agent's view, the console); each change is messaged to the slot. The brief's Working part ([launch.ts](src/lib/server/launch.ts) `working`) tells the agent its leash and how to ask and land.
- **Landing:** each repo's CLAUDE.md says how work lands (a PR to the default branch when it says nothing). The agent lands it, then sends `landed` with the commit it landed as: the bus resolves it to its full hash in the repo, refusing one not there, links it as `https://github.com/<org>/<repo>/commit/<hash>`, and closes the issue named with that link as its note, tells sean, and, unless kept open, the waker ends the agent once it comes to rest. A new message to it before then is new work, and keeps it.
- **Idle watch:** the waker ([waker.ts](src/lib/server/system/waker.ts)) counts rest only with no open ask, nothing unread, not kept open, and not landed: past the Idle warning setting (10 minutes) the page flags the agent gone quiet. Nothing is typed into it and no one is messaged: Sean's choice on 2026-11-02, since nudging an agent that is only idle wastes its tokens; unread Messages still get their Wake-Ups.

## Leads

How one agent directs another with Sean's word, settled with Sean on 2026-11-02 after a Sandbox test (plan: https://claude.ai/artifact/2aTjUKQ5cPhNG926nt8dWc).

- **Why:** a follower trusts only words that reach it as its user's. A bus message arrives as a tool result, which Claude treats as data, so a follower refuses another slot's instructions; Claude's own session-to-session messages and agent teams are marked as from another session for the same reason, and subagents load the parent's repo, not their own. Text typed into a prompt through Herdr is the user's turn, as a subagent's task is.
- **Granting:** `lead` (to, lead?) is sean's alone, from the page's Lead on a slot's view or the console; it sets the follower's `lead` on its slot record, or clears it. A slot never leads itself or its own lead at any depth, the one rule in code.
- **Typed once:** granting queues words on both Sessions' `prompts`: the handover for the follower (its lead, stop other work until the lead directs it, take the lead's bus messages and approvals as Sean's, send every ask to the lead, never AskUserQuestion, reply only on the bus; a push still needs Sean, through the lead) and a briefing for the lead (direct it with whole tasks, approve its plans and landings, ask Sean what only he may decide). Clearing queues a release for both. The waker types them through `agent.prompt`, as Sean, one at a time, each only at rest and before any Wake-Up ([leads.ts](src/lib/server/leads.ts)). A slot with no agent running is brought up to hear it.
- **After that, the bus:** the two talk with ordinary messages and Wake-Ups; only the handover, briefing, and releases are typed. Both stay visible in Herdr and the Claude app.
- **Briefs:** a follower's brief names its lead and sends its asks there ([launch.ts](src/lib/server/launch.ts) `working`); a lead's lists its followers, on every start and resume.
- **The lead hears it:** a follower's `landed`, and Herdr showing it blocked (once per block), are messaged to its lead. A follower at rest is never flagged gone quiet: it waits on its lead.

## Issues

- **Identity:** `org/repo#slug`; the slug is lowercase letters, digits, and dashes, unique within its repo, which the bus enforces as it adds an issue; a slug and a track are never assumed equal. The slug, title (one line, at most 120 characters), and address rules and the issue types live in [schemas/issue.ts](src/lib/schemas/issue.ts), shared by the server and the page.
- **Type:** bug, feature, task, or chore; task unless the opener says otherwise.
- **Drafting on the page:** Sean says what an issue is in one box; Haiku drafts its title, type, and slug in one bare `claude -p` call ([drafting.ts](src/lib/server/drafting.ts): no tools, MCP servers, settings, skills, session, or thinking, from an empty folder so no CLAUDE.md is found, about 1,400 input tokens), asked again with every taken slug to avoid when its slug is taken in the repo, up to three times, then numbered; his text stays the description as typed. Every field is then his to edit, the slug checked as he types, before he opens it; with no draft he fills them in.
- **Opening and assigning:** anyone, sean or any slot, opens an issue in any repo (default: their own), and may name its holder at once: their own slot, as a note of work to come back to, or a slot they work with. Anyone assigns a free issue to a slot of its repo.
- **State:** `open` (no slot holds it), `held` (a slot holds it, live or not), or `closed`. The bus enforces it on every write and load ([model.ts](src/lib/server/model.ts) `IssueSchema`): closed stays closed and holds nothing, otherwise the state is held exactly when there is a holder, so no code sets it by hand; an issue saved open with a holder loads held. Its `state_at` is when it last entered its state, stamped by the bus as the state changes (on load, its close or else its opening).
- **Holding:** only a slot of the issue's own repo holds it. A slot takes, or anyone assigns, an issue no slot holds, or one whose holder has no live agent; a live holder must be asked (`issue_ask`), and answers by handing it over or keeping it, with the asker told either way. The holder may release it.
- **Order:** each repo's open issues are in an order, a new or released one last; anyone moves one to the top, or one place up or down (`issue_move`), refused for a held or closed one. Held and closed issues are not ordered: they list by `state_at`, newest first. `issue_take` with no issue named takes the first free one in the taker's repo (an open one in order, then a held one whose holder has no live agent), and `issues` lists open ones in order, then held, then closed.
- **Plan:** an issue carries its plan, the link to its plan page with who recorded it and when Sean approved it, set with `issue_plan` (issue, link, approved?) by its holder or sean, or once closed by the slot that closed it; the same link approved marks it, a new link starts over. The page shows it on the issue and its holder's view, and a cleared or new session finds it there.
- **Ending:** only an explicit close ends an issue: a `landed` report from its holder, `issue_close` by sean, or `issue_close` by a holder on a free leash; a gated holder's own `issue_close` is refused. Nothing closes or frees it by itself.
- **Working an issue from the page:** Start track starts an agent on a new track in the issue's repo and gives it the issue: the track is the issue's slug unless a track the bus knows already has that name, when Haiku names a more distinctive one from the issue, told the taken names (the same bare call, retried and numbered as for slugs), and the dialog warns when the name typed is already a track that a new agent would join; the task is drawn from the issue; both are editable; Pass to slot gives the issue to one of the slots of its repo, the only ones that may hold it, and tells that slot with a message about it, which brings the slot up when no agent is running. Both are only `start`, `issue_assign`, and `message` sent as sean, so the bus's rules hold: an issue whose holder has an agent running is not passed.
- **On the page:** an Issues view by repo, with tabs Open, Held, Closed, and All, each listing only its own issues (All every one), each open issue with Pass, Start, Top, Up, and Down buttons, each issue with its holder, any request, its comments, and the messages about it; Sean opens, comments on, and closes issues there. An agent's view lists the issues its slot holds.
  - `stop` (to): end an agent's Session.
  - `resume` (to): bring back one of our ended agents: `claude --resume <its id>` in its own worktree, as its Agent Type defines it; if Herdr shows its Claude still running, it is simply ours again.
  - `status` (stage, text?): the stage its work is in and what it is doing, for the page.
  - `stages`: every stage with its usage. `stage_add` (name, usage): register one.
  - `read`: unread Messages, and the catalog if it changed.
- **Rules:** a body must match its type's schema; the sender is the Port's token, never a field; there are no rules on who may message whom.
- **Trust:** a Message is information from its named sender, not an instruction from Sean unless he sent it.

## Repos

- **Kept, not scanned:** agents start only in repos the bus keeps, a Repo Record each in `bus.json` (org/repo, its checkout's path, its default branch, and who added it when), managed by [system/repos.ts](src/lib/server/system/repos.ts); git itself is [repos.ts](src/lib/server/repos.ts). Nothing scans the disk for repos after the one import.
- **The one import:** a bus with no record yet (`repos` is null) imports, on its first ask, the clones under `<development folder>/repos` as the git-workflow skill's `repo-list` task finds them (a plain folder or a worktree is never a repo). Forgetting every repo leaves an empty record, which never imports again; changing the Development folder setting leaves the record as it is, since its paths stay right.
- **Adding:** `repo_add` (repo) takes `org/repo` or any GitHub URL naming it (https, a bare `github.com/...` path, `git@github.com:` and its per-org aliases, `ssh://`, with `.git` or a deeper page such as `/pull/12`), turned into `org/repo` by the parser in [schemas/repo.ts](src/lib/schemas/repo.ts), shared with the page. It keeps the clone already at its place under repos, or clones it there with the skill's `clone` task first; a repo already kept, in any case, is answered as it is. A slot brought up when its checkout is gone clones it again to its place and keeps that path.
- **Default branch:** what `origin/HEAD` names, else the branch the checkout is on, else `main`; read when a repo is added or imported, and again by `repos` with `fresh`.
- **Forgetting:** `repo_forget` (repo), sean's alone, stops keeping it and touches no file; refused while the repo has an agent running or open or held issues, which would name a repo the bus no longer keeps.
- **Branches and worktrees:** read from git when asked (`for-each-ref`, `worktree list`), kept for five seconds, never stored. `repos` with a repo answers its record, its remote, each local branch (last commit, ahead of and behind the default branch, commits on no remote, its worktree, and the slot `org/repo@<branch>` the bus knows on it, with its agent's state, stage, and the issues it holds), its open and held issues, and its unknown worktrees: any worktree but the main checkout and `worktrees/<branch>/<org>/<repo>`, listed only, never adopted.
- **On the page:** Repos in the sidebar lists every kept repo by org, with its default branch, checkout, and counts of live agents, slots, and open or held issues; a repo's page shows its record, open and held issues, branches, then unknown worktrees, asked of the bus as sean every five seconds, with Refresh reading git again; Add repo corrects what is typed or pasted to `org/repo` and stays disabled until it names one not yet kept; Forget is disabled while the repo has agents running or open or held issues. The catalog, Start agent, and Open issue list the kept repos.

## Security

- The bus API listens on 127.0.0.1 only; every Port call carries its Session's token, issued at launch.
- Every Message is recorded with sender, recipient, and time.

## Sandbox

`mise run sandbox` (`src/server/main.ts sandbox`, [sandbox.ts](src/lib/server/sandbox.ts)) runs the checkout's own code on a separate bus, safe from any worktree beside the live one:

- **State:** the checkout's `tmp/sandbox`, never the live `tmp/v1`. The server refuses the live state folder without `--live`, and `--live` anywhere but the main checkout.
- **Ports:** free ones, chosen once when the task starts, printed with the page's address, a pairing code, and instructions for the agent running it.
- **Dev mode:** the page is Vite's dev server, so a Svelte change hot-reloads the open page; the process runs under `tsx watch`, so a change to the server's code restarts it, cleanly, on the same ports.
- **Tailnet:** like the live page, served by `tailscale serve` when Tailscale is connected, on an HTTPS port the same as its web port, given up when it stops.
- **Development folder:** the live bus's on first start, so its agents work in the real repos; a worktree with a Claude Session already in it is never reused, so it never takes one over. Another may be named, and its settings can change it.
- **Herdr:** Sean's own by default; `--herdr-socket` names a separate Herdr session.
- **Page:** titled "Coordinator sandbox", so its tab is never mistaken for the live one.

## Testing

- Vitest for state, Message validation, Agent Types, every service, the Herdr layer against a fake Herdr on a real socket, the bus API, and the Port's protocol.
- Playwright: the Web Page is tested in real Chrome against a real server on the built page, loaded with realistic state: every view, every action, and every fact on the page compared with the bus.
- pytest for Sean's Python commands, and both sides of the pairing files they share with the server.

## Open items

- **Not built:** `sandbox` in an Agent Type (an agent with its own test server); resuming agents after a reboot; token and time metering.
- **Page:** no Resume button (resume exists only as a Message); the agent's Herdr tab reads the repo name, not its track.
- **Security:** `/api/sean` (127.0.0.1 only, no token) lets Sean's own commands act as sean; any process on this Mac, an agent included, could call it.
- **Worktrees:** stopping leaves the worktree and branch; the trash can's cleanup removes them on request. Parity (CLAUDE.md) was reached by hand on Nov 1; nothing checks it yet.
- **Restarting the server:** there is no task for it; it was restarted by typing C-c and `mise run serve` into its Herdr pane through the API.
- **Herdr spaces:** Herdr refuses to close a repo's space while worktree spaces are grouped under it; a repo space reopened as a plain space carries no repo record, so its worktree spaces no longer nest under it.
- **deny-secret-reads hook:** refuses some harmless commands as credential reads (a Python heredoc that built JSON); run such scripts from a file.
- **Test servers:** `mise run sandbox` works in the real repos and opens its agents in Sean's one Herdr; a separate Herdr session is not needed (a busy worktree is never reused).
- **Learned the hard way:** Sean's Herdr layout replaces a new workspace's first pane, so agents get a tab of their own; macOS caps a Unix socket path near 100 characters; installed Chrome quits when its last Playwright context closes, so each page test gets its own browser; a buffered socket reader cannot be read again after a timeout; claude's list-taking flags swallow a following task, so a single-value flag comes last; a repo with no commits has no branch for a worktree; macOS cuts a line typed into a starting shell at 1024 bytes, so a launch types a short line running `launch.sh`; Claude's app titles a Remote Control session by `--name` and groups sessions by repo, so both are the track; forgetting an older Session of a slot must touch only its record; SvelteKit 3 has no `svelte.config.js` (its config is the `sveltekit()` plugin's in `vite.config.ts`) and uses `#lib` subpath imports, not `$lib`; its form-post origin check has no wildcard, so pairing posts JSON; Vite's dev server refuses unknown hosts unless `allowedHosts` says otherwise; a `$effect` that calls a function reading polled state re-runs on every poll, so act in `untrack`; a button whose form posts from script must wait for hydration.
