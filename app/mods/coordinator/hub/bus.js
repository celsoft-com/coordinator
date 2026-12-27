// The bus: what an agent asks of the hub through its one MCP tool, send(type, body), each type a typed request the
// hub answers as that agent's slot (known by its token, never by what it says). Each is a coord command run on the
// hub for the slot, so the bus and the user's commands do one thing one way. Run by Node on the hub, never loaded by
// the mod.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlot, slotGroupOf } from "../shared/shared.js";
import { FEATURES } from "../shared/features.js";
import { HUB_FEATURES } from "./features.js";
import { hubState } from "../worker/hub-log.js";
import { compactTool } from "../worker/port.js";

const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });
const bool = (description) => ({ type: "boolean", description });
// Comma-separated values, taken as text or as a list of text; a list is joined with commas before its command runs.
const list = (description) => ({ type: ["string", "array"], items: { type: "string" }, description });

// Each type: when to use it, its body (JSON schema), and the coord command it runs for the slot (`me`: repo@group,
// `issue`: the issue it works on now, or ""). A file the command needs is written here first (`file`).
// The group the slot works in (its record's, else its address's; the default group for a loose one).
const groupOf = (me) => slotGroupOf(hubState(), me ?? "");
const MESSAGE = "A message to another slot (repo@group), to whoever leads a group now (lead:<group>, the group by its id or name; refused when it has no lead; the answer names the slot), or to the user. A slot with no agent keeps it for its next one; the user sees it in Coordinator. `group` shows any group's lead.";
export const TYPES = {
  message: {
    about: `${MESSAGE} A message to the user only tells them something: a question for them is a task in your Runbook (\`step\`, a Wait with for: "answer").`,
    body: { to: str("repo@group, lead:<group>, or user"), text: str("what to say"), about: str("the issue it's about (optional)") },
    required: ["to", "text"],
    args: (b) => ["send", b.to, b.text, ...(b.about ? ["--about", b.about] : [])],
  },
  read: {
    about: "The latest messages to or from your slot, oldest first.",
    body: { limit: int("how many (default 20)") },
    args: (b, me) => ["log", String(b.limit ?? 20), "--slot", me],
  },
  stage: {
    about: "Which part of the work you're in (planning, building, or a word of your own), with what you're doing; shown on your slot.",
    body: { name: str("lowercase, such as planning"), text: str("what you're doing (optional)") },
    required: ["name"],
    args: (b) => ["stage", b.name, ...(b.text ? [b.text] : [])],
  },
  issue: {
    about: "An issue: title, what it's about, its leash, its group and lead, each slot's status, plans and documents. Default: the one your slot works on.",
    body: { slug: str("the issue (optional)") },
    args: (b, _me, issue) => ["issue", b.slug ?? issue, "--json"],
  },
  start: {
    about: "Starts an issue (yours by its name, or repo#name) in a slot of its repo, its agent opening with the task: the slot named, else the one working on it already (never your own when you lead your group: name it to start it there), else a new one. A new slot goes into the group named, else the group you work in (the console's: the default group), so leave group out to start a follower in your own group; a group named that doesn't exist is made. A new slot's address is its repo and its branch (default: the issue's name), such as web@fix-login, never its group's name, so it never takes your slot's address or another's; the answer gives its address and the group it went into. On the machine given (needed when more than one machine runs agents and the slot has none yet: ask the user which, or a lead uses its own; the repo Mod sync syncs from defaults to Mod sync's machine). A slot whose agent already runs gets the task as a message. A lead starts its followers this way: one-off by default (closed as it lands for good), or with keep true a Kept Follower, left as it lands for the repo's next issue, which start then puts in it once it's free (no slot named and none on the issue).",
    body: { slug: str("the issue"), slot: str("the slot to start it in, by its address (optional)"), group: str("the group for a new slot (optional; default: yours)"), branch: str("a new slot's branch (optional; default: the issue's name)"), machine: str("the machine (optional, see above)"), task: str("the first task (optional)"), keep: bool("true: a Kept Follower, kept for the repo's next issue; false: one-off again (optional)") },
    required: ["slug"],
    input: (b) => b.task,
    args: (b) => ["issue", "start", b.slug, ...(b.slot ? ["--slot", b.slot] : []), ...(b.group ? ["--group", b.group] : []), ...(b.branch ? ["--branch", b.branch] : []), ...(b.machine ? ["--on", b.machine] : []), ...(b.keep === undefined ? [] : ["--keep", b.keep ? "yes" : "no"]), ...(b.task ? ["--task"] : [])],
  },
  issues: {
    about: "The open and held issues, with each slot's status.",
    body: {},
    args: () => ["issue", "ls", "--json"],
  },
  open: {
    about: "Opens a new issue on the hub, for work you found that isn't yours to do now, in each repo named (its own issue in each; default: yours); start starts it. Its slug is its name (such as fix-login), unique in its repo.",
    body: { slug: str("its name, such as fix-login"), title: str("one line"), body: str("what it's about (optional)"), repos: list("its repos, comma-separated or a list (optional; default: yours)"), type: str("bug, feature, task or chore (optional; default: task)"), priority: int("1 Urgent, 2 High, 3 Medium or 4 Low (optional; default: 3)") },
    required: ["slug", "title"],
    args: (b, me) => ["issue", "new", b.slug, b.title, "--body", b.body ?? "", "--repos", b.repos ?? parseSlot(me).repo, "--type", b.type ?? "task", "--priority", String(b.priority ?? 3), "--json"],
  },
  comment: {
    about: "A comment on an issue (default: the one your slot works on). With at (when a comment was made, as issue shows it), edits that comment to text, marked edited, or with remove takes it off the issue; only its author or the user can. It's told to the slots working on the issue; with none, to one lead of a group holding a slot of its repo; with no lead, to the user; never back to you.",
    body: { slug: str("the issue (optional)"), text: str("the comment, or its new text (not with remove)"), at: str("the comment to edit or remove: when it was made (optional)"), remove: bool("take the comment at `at` off (optional)") },
    args: (b, _me, issue) => ["issue", "comment", b.slug ?? issue, ...(b.at !== undefined ? ["--at", b.at] : []), ...(b.remove ? ["--remove"] : [b.text ?? ""])],
  },
  doc: {
    about: "An HTML page published into an issue from the Step you're on, kept on the hub, each publish its next version: the issue that Step is for, or, republishing a document a Wait of yours waits on, that Wait's (slug names the issue when both could be meant). Give its HTML, or the path of a file or folder (a folder holds index.html and what it loads) on your machine, in your worktree or absolute. The user sees it at once on the Step you're on, which opens it, and in its issue's popup; the answer gives its link on the hub, the one to give the user (never make one up). Refused while you're on no Step (add a task for it first); while a Wait of yours waits on a document, you republish that one. Seeing it asks nothing of them: a Wait on it (kind wait, with { for: 'document', document }) is the one way to ask for its approval. One that's for approval must be in the plan format, a folder with a plan.json (your plan skill says how), drawn on Coordinator's own page: anything else is refused, saying why. Any other document is any page; name it in a Wait for the user (with { for: 'user', document }) to have them decide on it. The user comments on a plan's parts as they read it, each comment sent to you at once: republish the plan with handled naming the comments this version answers, and their open page shows it in place, clearing those alone; the answer lists the ones still open.",
    body: { html: str("the page's HTML (or give path)"), path: str("a file or folder on your machine (or give html)"), name: str("its name within the issue (optional)"), title: str("its title (optional)"), slug: str("its issue (optional; default: as above)"), handled: list("the user's comments on it this version answers, each by when it was made, as its message gives it (optional)") },
    one: ["html", "path"],
    file: (b) => (b.html !== undefined ? ["page.html", b.html] : null),
    args: (b, me, _issue, file) => ["doc", "publish", file ?? b.path, ...(b.slug ? ["--issue", b.slug] : []), ...(file ? [] : ["--from-slot", me]), ...(b.name ? ["--name", b.name] : []), ...(b.title ? ["--title", b.title] : []), ...(b.handled ? ["--handled", b.handled] : [])],
  },
  approved: {
    about: "Records the user's approval of your plan, given in your own session in words (never ask for it as a prompt: the hub's messages can't reach you while one is open), as the hub records one from Coordinator, noting it came from your session and keeping their words. Only for a plan you recorded, on the issue of the Wait that put it before them (slug names it when Waits on that name are for several), for the version they read, the newest; refused once a later one replaced it or the plan is approved. Ask first when their reply is ambiguous, and build only once this is recorded.",
    body: { plan: str("the plan's name"), slug: str("its issue (optional; default: as above)"), version: int("the version the user read (the number doc gave it); none for a plan that's a URL"), words: str("what the user said, word for word") },
    required: ["plan", "words"],
    args: (b) => ["plan", "approved", b.plan, ...(b.slug ? ["--issue", b.slug] : []), ...(b.version !== undefined ? ["--version", String(b.version)] : []), "--words", b.words, "--json"],
  },
  badge: {
    about: "A short label shown on your slot, in a tone; no label clears it.",
    body: { name: str("its key"), label: str("its text (optional)"), tone: str("neutral, info, success, warning or danger (optional)") },
    required: ["name"],
    args: (b, me) => ["slot", "badge", b.name, ...(b.label ? [b.label] : []), "--slot", me, ...(b.tone ? ["--tone", b.tone] : [])],
  },

  withdraw: {
    about: "Takes a landing out of its repo's Landing Queue, its branch untouched: your own (default), or as lead a follower's of your group, or with all every follower's waiting or holding a Turn (a pause: tell them to land again only when you say). A withdrawn Turn goes to the next slot in line. One landing right now is refused (named and left, with all). A slot you withdraw is told. Each answered with where it was (turn, or place in line; queued false when it wasn't).",
    body: { slot: str("the slot, repo@group (optional; default yours)"), all: { type: "boolean", description: "as lead, every follower's queued landing (optional)" } },
    args: (b) => ["land", "withdraw", ...(b.slot ? [b.slot] : []), ...(b.all ? ["--all"] : [])],
  },
  push: {
    about: "Pushes your slot's branch under its own name (never the default branch), landing nothing.",
    body: {},
    args: (_b, me) => ["push", "--slot", me],
  },
  pr: {
    about: "Opens a PR that's part of the work (a preview, a bootstrap), never a landing: your branch pushed and the PR opened, or one already open for it kept as it is; it isn't watched. It opens ready for review, or as a draft with draft true; the answer says which it is. With ready true, the draft you opened from that head is marked ready for review instead, nothing pushed (never a landing PR, which only the user marks ready).",
    body: { title: str("its title (needed to open one)"), body: str("its description (optional)"), base: str("the branch it merges into (optional; default: the default branch)"), head: str("its head branch (optional; default: yours)"), draft: bool("open it as a draft (optional; default: false, ready for review)"), ready: bool("mark the draft you opened ready, opening none (optional)") },
    args: (b, me) => b.ready ? ["pr", "--slot", me, "--ready", ...(b.head ? ["--head", b.head] : [])] : ["pr", "--slot", me, ...(b.title ? ["--title", b.title] : []), ...(b.body ? ["--body", b.body] : []), ...(b.base ? ["--base", b.base] : []), ...(b.head ? ["--head", b.head] : []), ...(b.draft ? ["--draft"] : [])],
  },
  secrets: {
    about: "The secret names, one list for every repo (kept by the hub, and those a repo's secrets.tmpl declares), each filled, empty, missing, or differs (the user has yet to pick one of several values); never a value. No agent is ever given a value: what needs them runs only as a managed script the user approved (`script`).",
    body: {},
    args: () => ["secrets", "--json"],
  },
  secret: {
    about: "A secret your work needs, added by name, empty, to the hub's one list; the user is told to give it a value only when it has none, and you're told once it has one. Never ask the user for a value: only a managed script the user approved that names it runs with it (`script`).",
    body: { name: str("its name, such as STRIPE_KEY") },
    required: ["name"],
    args: (b, me) => ["secrets", "add", b.name, "--slot", me],
  },
  paused: {
    about: "Stops you for now, when the throttle asked (memory is nearly out on your machine): send it once you've stopped at a safe point and committed what you can. You close, and are brought back once it's clear, carrying on from here.",
    body: {},
    args: () => ["paused"],
  },
  edit: {
    about: "Changes an issue (default: the one your slot works on): its title, what it's about, its repos, its type or its priority; what you leave out stays.",
    body: { slug: str("the issue (optional)"), title: str("one line (optional)"), body: str("what it's about (optional)"), repos: list("its repos, comma-separated or a list (optional)"), type: str("bug, feature, task or chore (optional)"), priority: int("1 Urgent, 2 High, 3 Medium or 4 Low (optional)") },
    args: (b, _me, issue) => ["issue", "edit", b.slug ?? issue, ...(b.title !== undefined ? ["--title", b.title] : []), ...(b.body !== undefined ? ["--body", b.body] : []), ...(b.repos !== undefined ? ["--repos", b.repos] : []), ...(b.type !== undefined ? ["--type", b.type] : []), ...(b.priority !== undefined ? ["--priority", String(b.priority)] : []), "--json"],
  },
  close: {
    about: "Closes an issue by hand (it closes by itself once every slot has landed), or reopens one.",
    body: { slug: str("the issue (optional; default: the one your slot works on)"), note: str("why (optional)"), reopen: bool("reopen it instead (optional)") },
    args: (b, _me, issue) => (b.reopen ? ["issue", "reopen", b.slug ?? issue, "--json"] : ["issue", "close", b.slug ?? issue, ...(b.note ? ["--note", b.note] : []), "--json"]),
  },
  link: {
    about: "A link on an issue (default: the one your slot works on) to its work elsewhere: its ticket, a page; or one removed.",
    body: { slug: str("the issue (optional)"), label: str("what it is"), url: str("where it is"), remove: bool("remove it instead (optional)") },
    required: ["label"],
    args: (b, _me, issue) => ["issue", "link", b.slug ?? issue, b.label, ...(b.url ? [b.url] : []), ...(b.remove ? ["--remove"] : []), "--json"],
  },
  block: {
    about: "An issue (default: the one your slot works on) waits until another has landed; or stops waiting.",
    body: { slug: str("the issue (optional)"), other: str("the issue it waits on"), unblock: bool("stop waiting instead (optional)") },
    required: ["other"],
    args: (b, _me, issue) => ["issue", b.unblock ? "unblock" : "block", b.slug ?? issue, b.other, "--json"],
  },
  move: {
    about: "An open issue's place among the open issues of its priority.",
    body: { slug: str("the issue"), where: str("top, up or down") },
    required: ["slug", "where"],
    args: (b) => ["issue", "move", b.slug, b.where, "--json"],
  },
  lead: {
    about: "The slot that leads a group's others (default: your group), the rest following it, or none; each started slot is told. The default group's lead is one of its slots, named by its address.",
    body: { group: str("the group, by its id or its name (optional)"), repo: str("the slot (repo@group), or its repo when the group has one slot of it, or none") },
    required: ["repo"],
    args: (b, me) => ["group", "lead", b.group ?? groupOf(me), b.repo, "--json"],
  },
  move_to_group: {
    about: "A slot moved into another group, running or not, as the user or an agent asks (a lead gathering its followers, say): its repo, branch, worktree, machine, agent and issue stay; only its group changes. If it led the group it leaves, that group has no lead after; in its new group it follows that group's lead until made lead. Its agent is told its new group, and the leads concerned are told. Refused for the Error Watcher's slot. A group holds any number of slots of one repo.",
    body: { slot: str("the slot, repo@group"), group: str("the group it moves to, by its id or its name") },
    required: ["slot", "group"],
    args: (b) => ["group", "move", b.slot, b.group, "--json"],
  },
  close_follower: {
    about: "As lead, closes a follower of your group: its landing taken out of the Landing Queue (answer's `withdrawn`), its agent and space ended, its worktree and local branch removed, and the slot taken out of the group's list (one whose landing PR is still watched stays listed, its answer's `waiting` naming the PR, until that PR settles: merged, closed, or replaced by a push landing). Work pushed but not landed stays on its remote branch, named with its head commit in the answer's `remote`. Refused for a slot that isn't your follower, for one landing right now, and for one holding work on no remote branch (uncommitted files, unpushed commits): have it push or land, or tell the user, whose Close alone loses work.",
    body: { slot: str("the follower, repo@group") },
    required: ["slot"],
    args: (b) => ["slot", "close", b.slot, "--follower"],
  },
  group: {
    about: "A group (default: yours), by its id or its name: its name and color, its repos, each slot's branch, machine, status and the issue it works on, its lead and its lead's asks, and the issues it took on.",
    body: { group: str("the group (optional)") },
    args: (b, me) => ["group", b.group ?? groupOf(me), "--json"],
  },
  groups: {
    about: "The groups with a slot started or an open issue (all: every group), each with its lead and its slots' status.",
    body: { all: bool("every group (optional)") },
    args: (b) => ["group", "ls", ...(b.all ? ["--all"] : []), "--json"],
  },
  leash: {
    about: "An issue's leash (default: the one your slot works on): gated (its agents ask before building and landing) or free.",
    body: { slug: str("the issue (optional)"), leash: str("gated or free") },
    required: ["leash"],
    args: (b, _me, issue) => ["issue", "leash", b.slug ?? issue, b.leash, "--json"],
  },
  draft: {
    about: "A new issue's name (one not taken), title, body, type and priority, drafted by Claude from what it's about, written the one way every issue is; open it with open.",
    body: { about: str("what the issue is about") },
    required: ["about"],
    args: (b) => ["issue", "draft", b.about, "--json"],
  },
  docs: {
    about: "An issue's documents (default: the one your slot works on), each with its versions and its link on the hub (url, the one to give the user); or one document's files (its newest version, or the one given).",
    body: { slug: str("the issue (optional)"), name: str("a document, for its files (optional)"), version: int("its version (optional)") },
    args: (b, _me, issue) => (b.name ? ["doc", "files", b.name, "--issue", b.slug ?? issue, ...(b.version ? ["--version", String(b.version)] : [])] : ["doc", "ls", "--issue", b.slug ?? issue, "--json"]),
  },
  github: {
    about: "Which GitHub account acts for each org on this hub, with its commit name, email and SSH.",
    body: {},
    args: () => ["github", "--json"],
  },
  slot: {
    about: "A slot's record (default: yours): its machine, stage, landing, badges, and each Feature's data on it (plugins: its tasks, properties...).",
    body: { slot: str("repo@group (optional)") },
    args: (b, me) => ["slot", b.slot ?? me, "--json"],
  },
  agents: {
    about: "The agents running, by slot, with each one's status.",
    body: {},
    args: () => ["ls"],
  },
  repos: {
    about: "The hub's list of repos it works with; or one added (org/repo or a GitHub URL) or removed. A repo is added only once GitHub has it, as the account acting for its org sees it: one that isn't there is refused, never created here (the user creates one from the Repos panel).",
    body: { add: str("a repo to add (optional)"), remove: str("a repo to remove (optional)") },
    args: (b) => (b.add ? ["repos", "add", b.add, "--json"] : b.remove ? ["repos", "rm", b.remove, "--json"] : ["repos", "--json"]),
  },
  repo: {
    about: "How a repo lands on this hub (each setting, and whether it's the user's own, the repo's, or the default); give a setting to change the user's own, or clear to drop one.",
    body: { repo: str("the repo"), land: str("push or pr (optional)"), draft_prs: bool("whether its landing PRs open as drafts, which the user marks ready (optional)"), catch_up: str("rebase or merge: how a landing PR's branch catches up with its base; merge waits for the user's word, and its pushes are never forced (optional)"), defaults: bool("whether its agents get the Default skills (optional)"), pre_land: str("a .mjs in the repo run before landing (optional)"), during_land: str("one run while its PR is open (optional)"), during_every: int("minutes between those (optional)"), post_land: str("one run after landing (optional)"), clear: str("a setting to drop (optional)") },
    required: ["repo"],
    args: (b) => {
      const set = [["land", "--land"], ["catch_up", "--catch-up"], ["pre_land", "--pre-land"], ["during_land", "--during-land"], ["post_land", "--post-land"], ["clear", "--clear"]].flatMap(([k, f]) => (b[k] !== undefined ? [f, b[k]] : []));
      if (b.during_every !== undefined) set.push("--during-every", String(b.during_every));
      if (b.draft_prs !== undefined) set.push("--draft-prs", b.draft_prs ? "on" : "off");
      if (b.defaults !== undefined) set.push("--defaults", b.defaults ? "on" : "off");
      return set.length ? ["repo", "set", b.repo, ...set, "--json"] : ["repo", b.repo, "--json"];
    },
  },
  profiles: {
    about: "The user's profiles on this hub (or those on for a repo, combined: what its agents get); or one saved (JSON: on_for, skills, agent, handlers, actions, reminders) or deleted.",
    body: { repo: str("only those on for this repo (optional)"), combined: bool("what the repo's agents get, combined (optional)"), save: str("a profile's name to save (optional)"), profile: str("its JSON, to save"), delete: str("a profile's name to delete (optional)") },
    args: (b) => (b.save ? ["profiles", "save", b.save, b.profile ?? ""] : b.delete ? ["profiles", "delete", b.delete] : ["profiles", ...(b.repo ? ["--repo", b.repo] : []), ...(b.combined ? ["--combined"] : []), "--json"]),
  },
  skills: {
    about: "The hub's skill installs, applied to it and every machine under it, and each machine's state; groups: what profiles pick from; or an install added (an npx skills source, org/repo, or a plugin, plugin@org/marketplace-repo) or removed, or all applied again.",
    body: { groups: bool("the skill groups instead (optional)"), add: str("an install to add (optional)"), remove: str("an install to remove (optional)"), sync: bool("apply them everywhere again (optional)") },
    args: (b) => (b.add ? ["skills", "add", b.add] : b.remove ? ["skills", "rm", b.remove] : b.sync ? ["skills", "sync"] : b.groups ? ["skills", "groups"] : ["skills"]),
  },
  throttle: {
    about: "The throttles: the worst level, each machine's, and the agents away and ready to come back.",
    body: {},
    args: () => ["throttle", "--json"],
  },
  machines: {
    about: "The machines under this hub, and which run agents.",
    body: {},
    args: () => ["machine", "ls", "--json"],
  },
  hub: {
    about: "The hub's own settings; give set (JSON) to change some, keeping the rest.",
    body: { set: str("the settings to change, as JSON (optional)") },
    args: (b) => ["hub", "settings", ...(b.set ? ["--set", b.set] : []), "--json"],
  },
  changes: {
    about: "What landed in a repo before, newest first.",
    body: { repo: str("the repo's name"), before: int("only those before this number (optional)") },
    required: ["repo"],
    args: (b) => ["changes", b.repo, "--json", ...(b.before ? ["--before", String(b.before)] : [])],
  },
  views: {
    about: "What the user's Coordinator mods last saw, newest first: their copy of the hub's State in brief (how current, its slots, groups and agents), and Herdr's own spaces, agents and machines on their computer. For finding why the user's app shows what it shows.",
    body: { limit: int("how many (default 5)") },
    args: (b) => ["views", ...(b.limit ? ["--limit", String(b.limit)] : [])],
  },
  errors: {
    about: "Coordinator's error logs, oldest first: the hub's (its server, and what the user's mod reported) with each machine's that runs agents. Each error has its place (mod, hub or coord), machine, version, source, message, stack, and a key that's the same for every repeat of it. Read them after building and before you land or ask to, for errors your change made.",
    body: { since: str("only those after this time, ISO (optional)"), machine: str("only this machine's (optional)"), limit: int("the last how many (default 50)") },
    args: (b) => ["errors", "--json", ...(b.since ? ["--since", b.since] : []), ...(b.machine ? ["--machine", b.machine] : []), ...(b.limit ? ["--limit", String(b.limit)] : [])],
  },
};

// Each Feature's bus type (shared/features.js): its body the change, made to the asking slot's own data, or its
// group's for a Feature kept on groups.
for (const f of FEATURES.filter((f) => f.bus)) {
  const { type, about, body, required } = f.bus;
  TYPES[type] = { about, body, required, args: (b, me) => ["feature", f.name, f.on === "groups" ? groupOf(me) : me, "--change", JSON.stringify(b ?? {})] };
}
// Each hub side's bus type (hub/features.js): one of its actions run for the asking slot, or its group for a Feature
// kept on groups, the body its input.
for (const f of HUB_FEATURES.filter((f) => f.bus))
  for (const { type, action, about, body, required } of [f.bus].flat())
    TYPES[type] = { about, body, required, input: (b) => JSON.stringify(b ?? {}), args: (b, me) => ["feature", f.name, f.on === "groups" ? groupOf(me) : me, "--action", action] };

// Every type the caller has, as it is now: Coordinator changes while an agent runs, and its tool's description is read
// only at its start.
const catalogType = (user) => ({
  about: "The Coordinator version running now, then every bus type as it is now, with its body; or one's (type). Coordinator changes while you run, and your tool's description was read at your start: send this when a type doesn't do what you expect, to see whether Coordinator is newer than the version you started on and what the type is now.",
  body: { type: str("one type (optional)") },
  args: (b) => ["catalog", ...(user ? ["--user"] : []), ...(b.type ? [b.type] : [])],
});
TYPES.catalog = catalogType(false);

// The bus types only a Runbook's Action Step runs, as its slot (hub/feature-runbook.js, `handle`'s `runbook`): never on
// an agent's own bus, so nothing it runs by itself lands its work.
export const RUNBOOK_TYPES = {
  land: {
    about: "Lands your committed work, as your repo's settings say: the hub checks your branch is clean, then pushes it to the default branch or opens its PR and watches it. A push lands one at a time in its repo: while another slot's landing holds the repo's Turn you wait in line (don't rebase), and the hub lands your branch as it stands when your Turn comes and messages you how it went; if the default branch moved on meanwhile you're asked to rebase once, holding the Turn until you land again. It records your slot landed on its issue (more: a piece of the work, not the end of your part), and keeps your summary in the repo's history. Run only by a Runbook's Action Step (Coordinator's land Runbook, after its Wait for the user's approval on a gated issue): no agent lands by itself.",
    body: { summary: str("one line: what this landing does"), built: str("what you built (optional)"), challenges: str("what was hard (optional)"), title: str("its title (optional; default: your last commit's)"), more: { type: "boolean", description: "a piece of the work, not the end of your part (optional)" } },
    required: ["summary"],
    args: (b, _me, issue) => ["land", "--summary", b.summary, ...(b.built ? ["--built", b.built] : []), ...(b.challenges ? ["--challenges", b.challenges] : []), ...(b.title ? ["--title", b.title] : []), ...(b.more ? ["--more"] : []), ...(issue ? ["--issue", issue] : [])],
    // Its Action Step waits after it runs, until the slot's landing is landed, and runs on a gated issue only after the
    // user's approval (hub/feature-runbook.js).
    waits: "landing",
    gated: true,
  },
  settle: {
    about: "Records your landing on the issue (default: the one your last landing was for): closes it once every slot working on it has landed, telling the user of each issue that waited on it; else says who still works on it. Run only by a Runbook's Action Step (Coordinator's landed Runbook).",
    body: { issue: str("the issue, repo#name (optional)") },
    args: (b) => ["land", "settle", ...(b.issue ? ["--issue", b.issue] : [])],
  },
  clear: {
    about: "Clears your conversation (/clear) once your turn ends, so what comes next starts with nothing before it; with no agent running, there's nothing to clear. Run only by a Runbook's Action Step (Coordinator's error Runbook, between errors).",
    body: {},
    // Never a command: its Action Step waits for the agent's turn to end, and the hub types /clear then
    // (hub/feature-runbook.js).
    args: () => [],
    waits: "clear",
  },
  finish: {
    about: "Closes your slot completely, as the user's Close does: its agent and space ended, its worktree and landed branch removed, the slot out of State; refused while its worktree holds uncommitted files or work not landed. Run only by a Runbook's Action Step (Coordinator's landed Runbook, for a one-off follower).",
    body: {},
    args: () => ["slot", "finish"],
  },
};

// The hub's commands with no bus type, each with why: the user's own decisions and credentials, and what only the
// mod or the hub's server runs. Every other hub command has one (a test holds it).
export const OFF_BUS = {
  land: "a Runbook's Action Step alone (RUNBOOK_TYPES)",
  "land settle": "a Runbook's Action Step alone (RUNBOOK_TYPES settle)",
  "slot finish": "a Runbook's Action Step alone (RUNBOOK_TYPES finish)",
  feature: "each Feature's own bus type, made from it (shared/features.js)",
  inbox: "the user's own messages", seen: "the user's own messages", "plan approve": "the user's approval", plan: "a Runbook's Wait on a document alone", "plan withdraw": "the user's own plans", "land update": "the user's Update", "land ready": "the user's Mark ready",
  "group new": "the user's groups", "group add": "the user's groups", "group drop": "the user's groups", "group rm": "the user's groups",
  "hub pair": "the user's browser, the console's pair alone", "github sign-in": "the user's GitHub sign-in",
  "github set": "the user's GitHub identities", "github apply": "the user's GitHub identities",
  "github give": "the hub's server", "github given": "the user's Settings", "machine add": "the user's machines", "machine update": "the user's machines", "machine relogin": "the hub's server",
  "machine rm": "the user's machines", "slot take": "an agent's start", adopt: "the mod's Take it on",
  "machine tied": "the user's machines", "repos tied": "the user's Repos",
"machine check": "the user's machines", "machine trust": "the user's machines", "machine install": "the user's machines", worktrees: "the mod's Repos", worktree: "the mod's Repos", "worktrees read": "the mod's Repos", "worktree take": "the mod's Take on", "worktree delete": "the mod's Delete", "worktree state": "the mod's Delete",
  "worktree what": "the mod's Take on", "slot resume": "the mod's Resume", "slot shell": "the user's click on a slot", "slot wake": "a message's start", "slot recover": "the hub's server", "slot readmit": "the hub's server", "slot lose": "the mod's Close", "slot close": "the user's Close", "slot move": "the user's move", "slot new": "the user's + on a group", "group edit": "the user's groups", "group order": "the user's groups",
  "landings watch": "the hub's server", "landings rescue": "the hub's server", "hub address": "the hub's server", "skills sync-soon": "the hub's server", "skills uninstall-everywhere": "the hub's server",
  "secrets set": "the user's secret values", "secrets keep": "the user's secret values", "repos read": "the hub's server", "throttle done": "the hub's server", "throttle bring": "the hub's server",
  "errors add": "the mod's own errors", "errors watch": "the Error Watcher's own tab", "errors keep": "the hub's server", "view add": "the mod's own view",
};

// What the user's console does as the user (console.js): the agents' types that aren't a slot's own work, each
// naming the issue or slot an agent's would default to its own; the user's own approvals and answers; and reading
// any slot's messages, or the latest of all.
const asUser = (name, required = []) => ({ ...TYPES[name], required: [...new Set([...(TYPES[name].required ?? []), ...required])] });
export const USER_TYPES = {
  message: { ...TYPES.message, about: MESSAGE },
  read: {
    about: "The latest messages: a slot's (to or from it), or all of them.",
    body: { slot: str("repo@group (optional)"), limit: int("how many (default 20)") },
    args: (b) => ["log", String(b.limit ?? 20), ...(b.slot ? ["--slot", b.slot] : [])],
  },
  issue: asUser("issue", ["slug"]),
  issues: TYPES.issues,
  open: asUser("open", ["repos"]),
  comment: asUser("comment", ["slug"]),
  edit: asUser("edit", ["slug"]),
  close: asUser("close", ["slug"]),
  link: asUser("link", ["slug"]),
  block: asUser("block", ["slug"]),
  move: TYPES.move,
  lead: asUser("lead", ["group"]),
  group: asUser("group", ["group"]),
  groups: TYPES.groups,
  group_new: {
    about: "A group made and named by the user (its name only what the user calls it; its id made from it and never changed), holding no slots yet: start puts one in it (its group), and move_to_group moves one in.",
    body: { group: str("its name") },
    required: ["group"],
    args: (b) => ["group", "new", b.group, "--json"],
  },
  group_edit: {
    about: "A group renamed, its icon's color changed (ansi6 cyan, ansi3 yellow, ansi4 blue, ansi5 magenta, ansi2 green, ansi1 red, or none) or its icon (any Lucide icon's name, https://lucide.dev/icons, such as house, rocket or database, or none for people), as the user asks; its id, and so its slots' addresses, branches and worktrees, stay.",
    body: { group: str("the group, by its id or its name"), name: str("its new name (optional)"), color: str("its icon's color, or none (optional)"), icon: str("its icon, or none (optional)") },
    required: ["group"],
    args: (b) => ["group", "edit", b.group, ...(b.name ? ["--name", b.name] : []), ...(b.color ? ["--color", b.color] : []), ...(b.icon ? ["--icon", b.icon] : []), "--json"],
  },
  group_order: {
    about: "A group moved in the panel's order, as the user asks: just before another group, or to the end with none. The console and the Error Watcher stay first.",
    body: { group: str("the group, by its id or its name"), before: str("the group it goes before (optional: the end)") },
    required: ["group"],
    args: (b) => ["group", "order", b.group, ...(b.before ? [b.before] : []), "--json"],
  },
  move_to_group: TYPES.move_to_group,
  group_rm: {
    about: "A group removed, only when the user says so: its slots go with it, and its issues are no longer taken on; refused while any of its slots is on a machine.",
    body: { group: str("the group") },
    required: ["group"],
    args: (b) => ["group", "rm", b.group, "--json"],
  },
  leash: asUser("leash", ["slug"]),
  draft: TYPES.draft,
  start: TYPES.start,
  close_slot: {
    about: "Closes a slot completely, only when the user says so: its space's terminals ended (its agent's too), its worktree removed, its branch deleted when nothing on it is unlanded (else kept), and the slot taken out of its group's list. A worktree holding uncommitted files (dirty), commits on no remote (unpushed) or commits not landed (unlanded) is refused, naming each count: tell the user what would be lost, and only on their yes send again with those counts. Closing its issue is close.",
    body: { slot: str("repo@group"), dirty: int("uncommitted files the user agreed to lose (optional)"), unpushed: int("unpushed commits the user agreed to lose (optional)"), unlanded: int("unlanded commits the user agreed to leave on its branch (optional)") },
    required: ["slot"],
    args: (b) => ["slot", "close", b.slot, "--shown", JSON.stringify({ dirty: b.dirty ?? 0, unpushed: b.unpushed ?? 0, unlanded: b.unlanded ?? 0 })],
  },
  move_slot: {
    about: "Moves a slot to another machine, only when the user says so: its agent ended, its branch pushed so its commits go with it, its worktree made on the machine from that branch and removed from the old one, and a fresh agent started there opening with the task (its Claude conversation can't follow it, so the task says what to carry over: the issue's comments, a message). Uncommitted files are refused, naming how many: have its agent commit them, or, only on the user's yes, send again with dirty to lose them.",
    body: { slot: str("repo@group"), to: str("the machine to move it to"), task: str("what its new agent carries on with (optional)"), dirty: int("uncommitted files the user agreed to lose (optional)") },
    required: ["slot", "to"],
    input: (b) => b.task,
    args: (b) => ["slot", "move", b.slot, "--to", b.to, ...(b.dirty ? ["--shown", JSON.stringify({ dirty: b.dirty })] : []), ...(b.task ? ["--task"] : [])],
  },
  approve: {
    about: "The user's approval of a plan on an issue: its slots are told to build it.",
    body: { slug: str("the issue"), plan: str("the plan's name") },
    required: ["slug", "plan"],
    args: (b) => ["plan", "approve", b.plan, "--issue", b.slug, "--json"],
  },
  update_pr: {
    about: "The user's Update of a slot's open landing PR that's behind its base, or conflicts with it (slot shows it): brought up to date with it on GitHub's side, which usually keeps its approval; when it conflicts, its agent gets its rebase, or its merge as its repo's catch_up says, as a Step, and it will need review again.",
    body: { slot: str("repo@group") },
    required: ["slot"],
    args: (b) => ["land", "update", b.slot, "--json"],
  },
  ready_pr: {
    about: "The user's Mark ready of a slot's open landing PR that's a draft (slot shows it): marked ready for review on GitHub, which asks its reviewers.",
    body: { slot: str("repo@group") },
    required: ["slot"],
    args: (b) => ["land", "ready", b.slot, "--json"],
  },
  withdraw: {
    about: "Takes a slot's landing out of its repo's Landing Queue, its branch untouched; a withdrawn Turn goes to the next slot in line, and the slot is told to land again only when the user says so. Refused while it's landing right now. Answered with where it was (turn, or place in line; queued false when it wasn't).",
    body: { slot: str("repo@group") },
    required: ["slot"],
    args: (b) => ["land", "withdraw", b.slot],
  },
  follower: {
    about: "A repo brought into a group to follow its lead, at once: a slot of it placed on the lead's branch and moved into the group, and the lead told to give it work.",
    body: { group: str("the group"), repo: str("the repo") },
    required: ["group", "repo"],
    args: (b) => ["feature", "followers", b.group, "--action", "bring"],
    input: (b) => JSON.stringify({ repo: b.repo }),
  },
  docs: asUser("docs", ["slug"]),
  slot: asUser("slot", ["slot"]),
  agents: TYPES.agents,
  repos: TYPES.repos,
  repo: TYPES.repo,
  profiles: TYPES.profiles,
  skills: TYPES.skills,
  throttle: TYPES.throttle,
  machines: TYPES.machines,
  hub: TYPES.hub,
  pair: {
    about: "A code to pair the user's browser with the hub's pages (plans and documents), good once for 10 minutes, and url, the hub's page to type it on; the code before stops working. Give it to the user, never to an agent: a paired browser reads every document and approves plans.",
    body: {},
    args: () => ["hub", "pair"],
  },
  github: TYPES.github,
  changes: TYPES.changes,
  errors: TYPES.errors,
  views: TYPES.views,
  catalog: catalogType(true),
};

// Each agent's type in a few words, for its tool's description (port.js compactTool): Claude Code keeps only 4,096
// characters of a tool loaded up front, so each type is one short line there and `catalog` gives it in full.
export const SHORT = {
  message: "message a slot, a lead or the user",
  read: "your slot's latest messages",
  stage: "say which part of the work you're in",
  issue: "an issue (default: yours) as it stands now",
  issues: "the open and held issues",
  open: "open an issue for work that isn't yours now",
  start: "start an issue in a slot (a new one joins your group)",
  comment: "comment on an issue, or edit or remove one",
  doc: "publish an HTML page into your issue",
  approved: "record the user's approval given in your session",
  badge: "set or clear a label shown on your slot",
  withdraw: "take a landing out of its Landing Queue",
  push: "push your branch, landing nothing",
  pr: "open a PR that's part of the work, not a landing",
  secrets: "the secret names and whether filled",
  secret: "add a secret your work needs, by name",
  paused: "stop, when the throttle asked",
  edit: "change an issue's fields",
  close: "close an issue, or reopen it",
  link: "add or remove a link on an issue",
  block: "make an issue wait on another, or stop waiting",
  move: "move an open issue top, up or down",
  lead: "set a group's lead slot, or none",
  move_to_group: "move a slot into another group, running or not",
  close_follower: "as lead, close a follower whose work is done",
  leash: "set an issue's leash: gated or free",
  draft: "draft an issue from what it's about",
  docs: "an issue's documents, or one's files",
  group: "a group (default: yours) as it stands now",
  groups: "the groups at work (all: every one)",
  github: "which GitHub account acts for each org",
  slot: "a slot's record (default: yours)",
  agents: "the agents running, by slot",
  repos: "the hub's repos; add or remove one",
  repo: "how a repo lands; change a setting",
  profiles: "profiles; save or delete one (JSON)",
  skills: "skill installs; add, remove or sync",
  throttle: "memory throttles and agents away",
  machines: "the machines and which run agents",
  hub: "the hub's settings; set some (JSON)",
  changes: "what landed in a repo, newest first",
  errors: "Coordinator's error logs, oldest first",
  views: "what the user's mods last saw",
  catalog: "every type in full as it is now, or one's",
};

for (const b of [...FEATURES, ...HUB_FEATURES].flatMap((f) => [f.bus ?? []].flat())) SHORT[b.type] = b.short;

// The tools' descriptions, short: each type on one line, its full description from `catalog`.
export const AGENT_TOOL = () => compactTool(catalog(TYPES), SHORT, "Everything you do with Coordinator: messages, issues, plans, landing, your slot, repos, profiles, skills, machines. Send catalog for a type in full before you first use it.");
export const USER_TOOL = () => compactTool(catalog(USER_TYPES), USER_SHORT, "Everything you do with Coordinator, as the user. Send catalog for any type's full description before you first use it.");

// Each console type in a few words, for its tool's description (port.js compactTool), which lists every type on one
// line so it isn't cut off.
export const USER_SHORT = {
  message: "message a slot, a group's lead, or the user; a slot with no agent starts to read it",
  read: "latest messages, a slot's or all",
  issue: "one issue as it stands now",
  issues: "the open and held issues",
  open: "open an issue (draft it first)",
  comment: "comment on an issue, or edit or remove one",
  edit: "change an issue's title, body, repos, type or priority",
  close: "close an issue, or reopen it",
  link: "add or remove a link on an issue",
  block: "make an issue wait on another, or stop waiting",
  move: "move an open issue top, up or down",
  lead: "set a group's lead slot, or none",
  leash: "set an issue's leash: gated or free",
  draft: "draft an issue from what it's about",
  group: "one group as it stands now",
  groups: "the groups at work (all: every one)",
  group_new: "make and name a group",
  group_edit: "rename a group or change its color or icon",
  group_order: "move a group in the panel's order",
  move_to_group: "move a slot into another group, running or not",
  group_rm: "remove a group, only when the user says so",
  start: "start an issue in a slot of its repo, its agent opening with the task",
  close_slot: "close a slot (agent, space, worktree), only when the user says so",
  move_slot: "move a slot to another machine, only when the user says so",
  approve: "approve a plan, only when the user says so",
  update_pr: "update a slot's landing PR with its base, only when the user says so",
  ready_pr: "mark a slot's draft landing PR ready, only when the user says so",
  withdraw: "take a slot's landing out of its Landing Queue",
  follower: "bring a repo into a group, following its lead",
  docs: "an issue's documents, or one's files",
  slot: "a slot's record",
  agents: "the agents running, by slot",
  repos: "the hub's repos; add or remove one",
  repo: "how a repo lands; change a setting",
  profiles: "profiles; save or delete one (JSON)",
  skills: "skill installs; add, remove or sync",
  throttle: "memory throttles and agents away",
  machines: "the machines and which run agents",
  hub: "the hub's settings; set some (JSON)",
  pair: "a code to pair the user's browser with the hub's pages",
  github: "which GitHub account acts for each org",
  changes: "what landed in a repo, newest first",
  errors: "Coordinator's error logs, oldest first",
  views: "what the user's mods last saw",
  catalog: "every type in full as it is now, or one's",
};

// The catalog a caller is shown: each type, when to use it, and its body.
export const catalog = (types = TYPES) => Object.entries(types).map(([type, t]) => ({ type, about: t.about, body: { type: "object", properties: t.body, required: t.required ?? [] } }));

// What's wrong with a request, or null.
function wrong(type, body, types = TYPES) {
  const t = types[type];
  if (!t) return `There's no type ${type}; there are ${Object.keys(types).join(", ")}.`;
  if (body !== undefined && (typeof body !== "object" || body === null || Array.isArray(body))) return "body is an object.";
  for (const k of t.required ?? []) if (body?.[k] === undefined || body[k] === "") return `${type} needs ${k}.`;
  if (t.one && t.one.filter((k) => body?.[k] !== undefined && body[k] !== "").length !== 1) return `${type} needs one of ${t.one.join(" or ")}.`;
  for (const [k, v] of Object.entries(body ?? {})) {
    const s = t.body[k];
    if (!s) return `${type} takes ${Object.keys(t.body).join(", ") || "nothing"}; not ${k}.`;
    if (s.type === "string" && typeof v !== "string") return `${k} is text.`;
    if (Array.isArray(s.type) && typeof v !== "string" && !(Array.isArray(v) && v.every((x) => typeof x === "string"))) return `${k} is text or a list of text.`;
    if (s.type === "integer" && !Number.isInteger(v)) return `${k} is a whole number.`;
    if (s.type === "boolean" && typeof v !== "boolean") return `${k} is true or false.`;
  }
  return null;
}

// The body as its command takes it: each list field's list joined with commas.
const joined = (t, body = {}) => Object.fromEntries(Object.entries(body).map(([k, v]) => [k, Array.isArray(t.body[k]?.type) && Array.isArray(v) ? v.join(",") : v]));

// The issue a slot works on now, as the hub's State has it (its record's).
const issueOfSlot = (slot) => hubState().slots?.[slot]?.issue ?? "";

// One request from `slot`'s agent: run as that slot by `run(args, env, input)` (a coord command), answered as
// { code, stdout, stderr }. `issue`: the issue it works on (default: its record's).
// `runbook`: run by a Runbook's Action Step, which may also run RUNBOOK_TYPES.
export async function handle(slot, type, body, run, issue = issueOfSlot(slot), { runbook = false } = {}) {
  const types = runbook ? { ...TYPES, ...RUNBOOK_TYPES } : TYPES;
  const bad = wrong(type, body, types);
  if (bad) return { code: 2, stdout: "", stderr: bad };
  const t = types[type];
  body = joined(t, body);
  let dir = null;
  let file = null;
  const made = t.file?.(body ?? {});
  if (made) {
    const [name, text] = made;
    dir = mkdtempSync(join(tmpdir(), "coord-bus-"));
    file = join(dir, name);
    writeFileSync(file, text, { mode: 0o600 });
  }
  try {
    return await run(t.args(body ?? {}, slot, issue, file), { COORD_AS_SLOT: slot }, t.input?.(body ?? {}));
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

// One request from the user's console: run as the user by `run(args, env, input)`, answered as { code, stdout, stderr }.
export async function handleUser(type, body, run) {
  const bad = wrong(type, body, USER_TYPES);
  if (bad) return { code: 2, stdout: "", stderr: bad };
  const t = USER_TYPES[type];
  body = joined(t, body);
  return run(t.args(body, null, undefined, null), {}, t.input?.(body));
}
