// coord: the command on every machine, kept current by the hub. Run as a command (by the hub on a machine, by
// the user), it does its work there; on the hub, its server runs the quick ones itself (main), each request's
// output, input and slot its own, and reaches its own server's methods directly. Run by Node, never loaded by the
// mod.

import { connect } from "node:net";
import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";
import { realpathSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parseSlot, slotName, slotOf, slotGroupOf, sender, LABEL, PRIORITIES, PRIORITY, ordinal, docUrl, commentText } from "../shared/shared.js";
import { homeOf, live, liveRoot, liveVersion, ROOT, versionFile } from "./install-code.js";
import { exclusive } from "./lock.js";
import { HC } from "./hc.js";
import * as issues from "./issues.js";
import * as groups from "./groups.js";
import { SOCKET, STATE } from "./issues.js";
import { hubLog } from "./hub-log.js";
import { issueRefOf, commentReaders } from "../shared/derive.js";
import * as repoSettings from "./repo-settings.js";
import { handlersFor } from "./profiles.js";
import { Refusal } from "./refusal.js";
import { logError, logBug, readErrors, logLine } from "./errors.js";
import { errorLine } from "../shared/errors.js";

const USAGE = `coord: a machine's system work, for the hub and the Herdr app. Everything else is the hub's: the user's
Coordinator in Herdr, and an agent's bus tool, send(type, body), whose types are listed at its start.

coord serve                    the hub's server (started by status)
coord status                   the hub's server running on this code, started when it isn't
coord stats                    this machine's memory and each of its agents', for the hub's throttle
coord step <name>              on a slot's machine, for the hub: one step of its local work (steps.js; JSON on stdin and stdout)
coord slot receive <slot>      a slot's start handed to this machine by the hub (its launch file on stdin)
coord agent [--resume] [--session <id> [--replaces <terminal>]]   start this slot's agent here (what Herdr runs in its tab), from its launch file
coord session <address> --slot <repo@group>   the Claude session running in that terminal here, and the slot's worktree
coord skills install-here|uninstall-here '<install>'   one of the hub's skill installs, applied on this machine
coord github accounts | receive <login> | forget <login> | orgs-receive | clone <org/repo>
                               gh's accounts here (fingerprints only), one the hub pipes in or signed out, which account
                               acts for each org, and a repo cloned here as its org's account
coord git-credential get        git's helper for GitHub: the org's account, from gh
coord hub token                 a new token for the user's mod to reach this hub's API (printed once, as JSON with its url)
coord hub key                   the hub's public SSH key
coord hub url                   the address of the hub's API (https at its Tailscale name), as JSON
coord hub address               the hub's server, its API listening: records its address, and when it moved, forgets paired browsers and moves running agents onto it
coord hub settings [--set <json>]  this machine's hub settings, if it's the hub (how the mod finds and sets up the hub)
coord remind                   nothing (agents' hooks from before the hub sent reminders still run it)`;
const NAME = "coordinator";

// Where a run writes, reads and acts: this process (run as a command), or one request the hub's server answers
// itself (runHere), each its own even when several run at once.
class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.exitCode = code;
  }
}
const context = new AsyncLocalStorage();
const PROCESS = { out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t), input: () => readFileSync(0, "utf8"), as: () => process.env.COORD_AS_SLOT || null, methods: null };
const io = () => context.getStore() ?? PROCESS;
const print = (...a) => io().out(`${format(...a)}\n`);
// The folder a run is in: this process's, run as a command; none for a request the hub's server answers, so no
// slot is ever worked out from where the server happens to run.
const cwd = () => (io() === PROCESS ? process.cwd() : "/");

function fail(message, code = 1) {
  io().err(`${message}\n`);
  throw new Exit(code);
}

// The command a run is: what its errors are logged from.
const source = () => `coord ${(io().argv ?? []).slice(0, 2).join(" ")}`.trim();
// A caught error answered as this run's failure, logged first when it's a bug in our own code (worker/errors.js).
function failed(e) {
  if (e instanceof Exit) throw e;
  logBug(e, source());
  fail(e.message, typeof e.code === "number" ? e.code : 1);
}

function request(method, params) {
  return new Promise((resolve, reject) => {
    const conn = connect(SOCKET);
    let buffer = "";
    conn.on("error", reject);
    conn.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      conn.end();
      const reply = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
      if (reply.error) reject(Object.assign(new Error(reply.error.message), { refusal: reply.error.code }));
      else resolve(reply.result);
    });
    conn.write(`${JSON.stringify({ method, params })}\n`);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The hub's server kept running by a plain sh loop, with no coord code in it, so no Version can break it: it runs the
// server from `current` in coord's home ($1) with the PATH it's given ($2), and again whenever it exits. A Version
// whose server has stayed up $3 seconds (30) is `last-good`; one whose server exits three times sooner is marked bad
// (versions/<name>.bad, never installed again) and `current` goes back to `last-good`. A link is moved by one rename.
export const SERVER_LOOP = `h="$1"; export PATH="$2"; up="\${3:-30}"; fails=0; was=""
point() { node -e 'const f = require("fs"), [h, n, v] = process.argv.slice(1), t = h + "/." + n + "." + process.pid; f.rmSync(t, { force: true }); f.symlinkSync("versions/" + v, t); f.renameSync(t, h + "/" + n);' "$h" "$1" "$2"; }
while :; do
  v=$(basename "$(readlink "$h/current")" 2>/dev/null)
  if [ -z "$v" ] || [ ! -f "$h/current/worker/coord.js" ]; then sleep 5; continue; fi
  [ "$v" = "$was" ] || fails=0; was="$v"
  start=$(date +%s)
  node "$h/versions/$v/worker/coord.js" serve "$PATH" &
  pid=$!
  ( sleep "$up"; kill -0 "$pid" 2>/dev/null && point last-good "$v" ) &
  wait "$pid"
  if [ $(( $(date +%s) - start )) -lt "$up" ]; then fails=$((fails + 1)); else fails=0; fi
  if [ "$fails" -ge 3 ]; then
    : > "$h/versions/$v.bad"
    good=$(basename "$(readlink "$h/last-good")" 2>/dev/null)
    if [ -n "$good" ] && [ "$good" != "$v" ] && [ -d "$h/versions/$good" ]; then point current "$good"; fi
    fails=0
  fi
  sleep 1
done`;

// The server's PATH: hc's and node's folders, then the PATH it's started from, each folder once. A restart started from
// the server inherits the PATH this built, so without dropping repeats it would grow by both folders every time.
export function serverPath(path = process.env.PATH ?? "") {
  return [...new Set([dirname(HC), dirname(process.execPath), ...path.split(delimiter)].filter(Boolean))].join(delimiter);
}

// A server running the current Version: the one there is, else one started now in a hidden terminal of herdr-core's
// (installed, under SERVER_LOOP; run from a checkout, as it is), one restart at a time: a call that finds another
// restarting waits for its server, and one running older code is told to stop, so its loop starts the current one.
async function ready() {
  // Only the hub has a server: anywhere else, coord does its local work and nothing more.
  if (!existsSync(issues.HUB)) throw new Error("This machine isn't the hub: Coordinator's server runs only there.");
  const want = liveVersion();
  const serving = async () => {
    for (let i = 0; i < 100; i++) {
      if ((await request("hello").catch(() => null))?.version === want) return true;
      await sleep(100);
    }
    return false;
  };
  if ((await request("hello").catch(() => null))?.version === want) return;
  mkdirSync(STATE, { recursive: true });
  await exclusive(join(STATE, "restart.lock"), {}, async () => {
    if ((await request("hello").catch(() => null))?.version === want) return;
    const path = serverPath();
    const home = homeOf(ROOT);
    // A loop already running restarts its server on the current Version once that one stops.
    if (home && (await request("stop").catch(() => null)) && (await serving())) return;
    try {
      execFileSync(HC, ["rm", NAME], { stdio: "ignore" });
    } catch {}
    const argv = home ? ["sh", "-c", SERVER_LOOP, "sh", home, path] : [process.execPath, live("worker/coord.js"), "serve", path];
    execFileSync(HC, ["run", "--bg", "--no-parent", "--no-notify", "--name", NAME, "--", ...argv], { stdio: "ignore" });
    await serving();
  }, serving);
  if ((await request("hello").catch(() => null))?.version !== want) throw new Error("The coordinator server didn't start; `hc read coordinator` shows why.");
}

async function call(method, params) {
  const here = io().methods;
  if (here) {
    try {
      return await here[method](params);
    } catch (e) {
      return failed(e);
    }
  }
  await ready().catch((e) => fail(e.message));
  return request(method, params).catch((e) => fail(e.message, e.refusal ?? 1));
}

// A call that may go unanswered (the server can't start): null then, never an exit.
// A Waiting slot's landing, its Turn come: started on the hub in a process of its own, as that slot.
const startTurn = (slot) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "land", "--queued"], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: slot, HC_TERMINAL_ID: "" } }).unref();
// A Stuck Checkout handed to a slot (hub/checkout.js), started on the hub in a process of its own.
const rescueCheckout = (key) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "landings", "rescue", key], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();

const attempt = async (method, params) => {
  const here = io().methods;
  if (here) {
    try {
      return await here[method](params);
    } catch {
      return null;
    }
  }
  return ready().then(() => request(method, params)).catch(() => null);
};

// A message sent as `coord send` sends one, its answer { m, wake }: a lead address (lead:<group>) goes to the slot
// leading that group now, m.to; kept for a slot with no agent, the hub starts or resumes it (wake, work.js wakeFor), in
// a process of its own, to read it, or says why it waits ({ why }).
async function sendWaking({ from, to, message, about = null }) {
  const m = await call("send", { from, to, message, about });
  // Kept already, so what keeps it from starting one (no machine runs agents, say) is why it waits, never a failure.
  let wake = null;
  try {
    wake = m?.state === "queued" ? (await import("../hub/work.js")).wakeFor(m.to) : null;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    wake = { why: e.message };
  }
  const sender = from?.slot ?? null;
  if (wake?.how) spawn(process.execPath, [live("hub/hub-run.js"), "slot", "wake", m.to, ...(sender && sender !== m.to ? ["--from", sender] : [])], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();
  return { m, wake };
}

// The hub's landings, as a process of its own works them (a landing, the minute's watch, a lead closing a follower):
// its messages kept in `told`, to wait on before it exits. `more`: options of its own.
async function landingsHere(more = {}) {
  const { Landings, logStore } = await import("../hub/land.js");
  const { changes } = await import("../hub/changes.js");
  const { giveRebase } = await import("../hub/feature-pr-update.js");
  const told = [];
  const agents = (await attempt("ls")) ?? [];
  const landings = new Landings(logStore(), {
    hc: (...a) => execFileSync(HC, a, { stdio: "ignore" }),
    tell: (to, message) => told.push(attempt("send", { from: { name: "coordinator" }, to, message })),
    addressOf: (slot) => agents.find((a) => a.slot === slot)?.address ?? null,
    history: changes(),
    startTurn,
    rescue: rescueCheckout,
    rebase: (slot, l, says) => giveRebase(hubLog().state(), slot, l, says),
    ...more,
  });
  return { landings, told };
}

// Who's running this: an agent the hub's API knows by its token runs as its slot (COORD_AS_SLOT, set by the API
// alone); else the slot of the worktree it's run in.
function me() {
  if (io().as()) return { slot: io().as(), address: null };
  const s = slotOf(cwd());
  return { slot: s ? slotName(s.repo, s.group) : null, address: io() === PROCESS ? process.env.HC_TERMINAL_ID ?? null : null };
}

// The issue the slot running this works on now (its record's), or null.
const issueOfMe = () => {
  const slot = me().slot;
  return slot ? hubLog().state().slots?.[slot]?.issue ?? null : null;
};

// An issue `ref` names, as the slot running this means it: a bare name is its own repo's issue by that name when there's
// one, else as the hub resolves it (repo#name, or the one repo that has it).
const issueRef = (ref) => {
  const repo = parseSlot(me().slot ?? "")?.repo;
  return (ref && repo && issueRefOf(hubLog().state(), ref, repo)) || ref;
};

// The one issue the slot running this has its document `name` on now, as its Runbook says (a running Wait on it, or
// with `working` the Work Step its agent is on), null when none; refused when it could be several.
const documentIssue = async (state, name, { working = false } = {}) => {
  const at = (await import("../shared/feature-runbook.js")).documentIssues(state, me().slot, name, { working });
  if (at.length > 1) fail(`${name} could be on ${at.join(" or ")}: name its issue with slug.`, 2);
  return at[0] ?? null;
};

// Flags (--name value, --all) out of the arguments, the rest kept in order.
// What the hub's server keeps for a slot, for its start: its messages (peeked, then taken once its agent is up), and
// how its agent reaches the hub.
const kept = async () => ({ peek: (slot) => attempt("peek", { slot }), take: (slot) => attempt("take", { slot }), send: (to, message) => attempt("send", { from: { name: "coordinator" }, to, message }), by: io().as(), hub: (await import("../hub/api.js")).reach() });

function flags(args) {
  const out = { rest: [] };
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)$/);
    if (!m) out.rest.push(args[i]);
    else if (["all", "json", "remove", "more", "combined", "resume", "worktree", "forget", "task", "remove-worktrees", "keep-branch", "user", "runbook", "queued", "once", "follower"].includes(m[1])) out[m[1]] = true;
    else out[m[1]] = args[++i] ?? "";
  }
  return out;
}


// --priority as given (a number, 1 to 4), or undefined; anything else is refused by the hub's issues.
const priorityOf = (text) => (text === undefined ? undefined : Number(text));

const split = (text) => (text === undefined ? undefined : text.split(",").map((r) => r.trim()).filter(Boolean));

// A document's page on the hub, the link the user opens it at in a paired browser; null while the hub has no API.
async function docLink(issue, name) {
  const r = (await import("../hub/api.js")).reach();
  return r ? docUrl(r.url, issue, name) : null;
}

function printIssue(i, json) {
  if (json) return print(JSON.stringify(i, null, 2));
  const closed = i.closed ? ` (${i.closed.how}${i.closed.note ? `: ${i.closed.note}` : ""})` : "";
  print(`${i.id}: ${i.title}, ${i.state}${closed} · ${i.type ?? "task"} · ${PRIORITIES[i.priority] ?? i.priority} · ${i.leash ?? "gated"}`);
  if (i.blocked?.length) print(`  waits on ${i.blocked.join(", ")}`);
  for (const l of i.links ?? []) print(`  ${l.label}: ${l.url}`);
  for (const c of i.comments ?? []) print(`  ${c.by}, ${c.at}${c.edited ? ` (edited ${c.edited})` : ""}${c.doc?.open ? ` (open on ${c.doc.name})` : ""}: ${commentText(c)}`);
  for (const d of i.docs ?? []) print(`  document ${d.name} (version ${d.version}): ${d.url}`);
  for (const p of i.plans ?? []) print(`  plan "${p.name}": ${p.target}${p.approved ? `, approved${p.approved.session ? " in the session" : ""}${p.approved.version ? ` (version ${p.approved.version})` : ""}` : ", not approved yet"}`);
  for (const s of i.slots) print(`  ${s.slot ?? s.repo}: ${s.status}${s.group ? `, in the group ${s.group}` : ""}${s.machine ? ` on ${s.machine}` : ""}${s.branch ? `, branch ${s.branch}` : ""}${s.landed?.note ? ` (${s.landed.note})` : ""}`);
  if (!i.slots.length) print("  no slot has worked on it yet");
  print(`\n${i.body.trim() || "(no description)"}`);
}

async function issue(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const named = ["new", "draft", "ls"].includes(sub);
  const slug = named ? f.rest[0] : issueRef(f.rest[0]);
  const title = ["block", "unblock"].includes(sub) ? issueRef(f.rest[1]) : f.rest[1];
  try {
    if (sub === "ls") {
      const g = flags(args);
      const found = issues.list({ all: Boolean(g.all) });
      if (g.json) return print(JSON.stringify(found, null, 2));
      for (const i of found) print(`${i.id}\t${i.state}\t${i.title}\t${i.slots.map((s) => `${s.slot}: ${s.status}`).join(", ")}`);
    } else if (sub === "link") {
      printIssue(issues.link(slug, { label: title, url: f.rest[2] ?? f.url, by: me().slot ?? "the user", remove: Boolean(f.remove) }), f.json);
    } else if (sub === "comment") {
      // A new comment, or with --at the one made then edited (or --remove'd), told by its writer to whoever
      // commentReaders names (an edit or removal only when its writer makes it).
      const by = me().slot ?? "the user";
      const text = f.rest.slice(1).join(" ");
      const { issue, was } = issues.comment(slug, { text, by, at: f.at, remove: Boolean(f.remove) });
      if (!was || was.by === by) {
        const who = me().slot ?? "The user";
        const told = !was ? `Comment on ${issue.id}: ${text}` : f.remove ? `${who} removed their comment on ${issue.id}: ${was.text}` : `${who} edited their comment on ${issue.id}: ${text}`;
        const r = commentReaders(hubLog().state(), issue, me().slot);
        const from = me().slot ? me() : { name: "the user" };
        const said = r.lead ? `${told}\n\nNo slot works on ${issue.id}, so it's told to you as a lead of a group with ${issue.repo}'s slots: pick it up or hand it on.` : told;
        for (const to of r.user ? ["user"] : r.slots) await attempt("send", { from, to, about: issue.id, message: said });
      }
      printIssue(issue, f.json);
    } else if (sub === "block") printIssue(issues.block(slug, title), f.json);
    else if (sub === "unblock") printIssue(issues.unblock(slug, title), f.json);
    else if (sub === "move") printIssue(issues.move(slug, title), f.json);
    else if (sub === "leash") {
      printIssue(issues.setLeash(slug, title), f.json);
    } else if (sub === "draft") {
      const d = (await import("../hub/draft.js")).draft(f.rest.join(" "));
      if (f.json) return print(JSON.stringify(d, null, 2));
      print(`${d.slug}\t${d.type}\t${d.priority}\t${d.title}\n\n${d.body}`);
    } else if (sub === "new") printIssue(issues.create({ slug, title, body: f.body ?? "", repos: split(f.repos) ?? [], type: f.type ?? "task", priority: priorityOf(f.priority) ?? PRIORITY }), f.json);
    else if (sub === "edit") {
      printIssue(issues.update(slug, { title: f.title, body: f.body, repos: split(f.repos), type: f.type, priority: priorityOf(f.priority) }), f.json);
    }
    else if (sub === "start") {
      // The issue started in a slot of its repo (--slot; else one on it already, of --group when one is named or the
      // caller works in one, work.js onIssueIn; else a new one in --group, the default group when none, on --branch,
      // else its name), on the machine picked (--on, else the preset); --task:
      // the user's first task, on stdin, given as a message when that slot's agent already runs.
      const work = await import("../hub/work.js");
      const task = f.task ? io().input().trim() : "";
      // --keep yes: a Kept Follower, left for the repo's next issue as it lands; no: one-off again.
      const keep = f.keep === undefined ? null : f.keep === "yes";
      const i = issues.show(slug);
      // No group named: the group the calling slot works in, when State has that slot.
      const state = hubLog().state();
      const group = f.group || (state.slots?.[me().slot] ? slotGroupOf(state, me().slot) : null);
      const at = f.slot || work.onIssueIn(i, group, state) || (i.state === "closed" ? null : work.keptFollower(i.repo, group)) || null;
      let said;
      if (task && at && hubLog().state().agents?.[at]) {
        await work.workOnIssue(at, i.id, await kept());
        work.setKeep(at, keep);
        await call("send", { from: { name: "the user" }, to: at, about: i.id, message: task });
        said = `${at}: running, given the task as a message`;
      } else said = await work.startIssue(i.id, { slot: f.slot || null, group, branch: f.branch || null, on: f.on || null, task, keep, kept: await kept(), admit: async (s) => (await attempt("admit", s)) ?? { held: false } });
      print(f.json ? JSON.stringify({ said }) : said);
    }
    else if (sub === "close") printIssue(issues.close(slug, { note: f.note ?? null }), f.json);
    else if (sub === "reopen") printIssue(issues.reopen(slug), f.json);
    else {
      const g = flags(args);
      const which = issueRef(g.rest[0]) ?? issueOfMe();
      if (!which) fail("Name the issue: this slot works on no issue now.", 2);
      const i = issues.show(which);
      const docs = (await import("../hub/docs.js")).list(i.id);
      printIssue({ ...i, docs: await Promise.all(docs.map(async (d) => ({ name: d.name, title: d.title, version: d.versions.at(-1)?.n ?? 1, url: await docLink(i.id, d.name) }))) }, g.json);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
}

function printGroup(g, json) {
  if (json) return print(JSON.stringify(g, null, 2));
  print(`${g.name}${g.name !== g.id ? ` (${g.id})` : ""}: ${g.repos.length} repo${g.repos.length === 1 ? "" : "s"}${g.lead ? `, led by ${g.lead}` : ", no lead"}`);
  for (const s of g.slots) print(`  ${s.slot}: ${s.status}${s.machine ? ` on ${s.machine}` : ""}${s.branch ? `, branch ${s.branch}` : ""}${s.issue ? `, on ${s.issue}` : ""}${s.lead ? ", leads" : ""}`);
  for (const i of g.issues) print(`  issue ${i.slug} (${i.state}): ${i.title}`);
}

// The started slots of a group: those on a machine.
const startedOf = (g) => g.slots.filter((s) => s.status !== "not started");

async function group(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  // `name`: the group by its id or its name.
  const [name, repo] = f.rest;
  const user = { name: "the user" };
  try {
    if (sub === "ls") {
      const g = flags(args);
      const found = groups.list({ live: !g.all });
      if (g.json) return print(JSON.stringify(found, null, 2));
      for (const x of found) print(`${x.id}\t${x.name}\t${x.lead ?? "no lead"}\t${x.slots.map((s) => `${s.repo}: ${s.status}`).join(", ")}`);
    } else if (sub === "new") {
      printGroup(groups.create({ name, color: f.color && f.color !== "none" ? f.color : null, icon: f.icon && f.icon !== "none" ? f.icon : null }), f.json);
    } else if (sub === "edit") {
      // Renamed (--name), its icon's color changed (--color, a color's key, or none) or its icon (--icon, an icon's
      // key, or none); its id and slots stay.
      printGroup(groups.edit(name, { ...(f.name !== undefined ? { name: f.name } : {}), ...(f.color !== undefined ? { color: f.color === "none" ? null : f.color } : {}), ...(f.icon !== undefined ? { icon: f.icon === "none" ? null : f.icon } : {}) }), f.json);
    } else if (sub === "order") {
      const order = groups.reorder(name, repo ?? null);
      print(f.json ? JSON.stringify({ order }) : order.join(", "));
    } else if (sub === "rm") {
      const gone = groups.remove(name);
      print(f.json ? JSON.stringify(gone) : `Removed ${gone.name}.`);
    } else if (sub === "move") {
      // A slot (`name`) moved into the group `repo` names, by the user or an agent. Only a slot that led the group it left
      // is told (it leads no more); the rest read `group` when they need to, and its next start's brief names it.
      const r = groups.moveSlot(name, repo);
      if (r.led) await attempt("send", { from: user, to: r.slot, message: `You no longer lead the group ${r.from.name}: you're in ${r.to.name} now.${handlersFor(r.slot, "lead_cleared")}` });
      printGroup(r.to, f.json);
    } else if (sub === "lead") {
      // The lead, or none: only the slot made lead and the one that no longer leads are told; the rest read `group`
      // when they need to.
      const { group: g, was } = groups.setLead(name, !repo || repo === "none" ? null : repo);
      if (was && was !== g.lead) await attempt("send", { from: user, to: was, message: `You no longer lead the group ${g.name}.${handlersFor(was, "lead_cleared")}` });
      if (g.lead && g.lead !== was) {
        const p = parseSlot(g.lead);
        await attempt("send", { from: user, to: g.lead, message: `${groups.leadBrief(p.group, p.repo)}${handlersFor(g.lead, "lead_given")}` });
        // Its lead Runbooks put next, and the Step it's on handed over.
        const { changeFeature } = await import("./records.js");
        const { followGoal, handOver } = await import("../hub/feature-runbook.js");
        changeFeature(g.lead, "runbook", { event: "lead" }, null);
        followGoal(g.lead);
        await handOver(g.lead, { send: (await kept()).send });
      }
      printGroup(g, f.json);
    } else {
      const g = flags(args);
      const named = g.rest[0] ?? (me().slot ? slotGroupOf(hubLog().state(), me().slot) : null);
      if (!named) fail(USAGE, 2);
      printGroup(groups.show(named), g.json);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
}

// Coordinator's error logs (worker/errors.js), the hub's: `errors add` keeps an error the user's mod met (its JSON on
// stdin) in the hub's log; `errors` reads the hub's log with each machine's that runs agents, oldest first, each line
// naming its machine, the last --limit (default 50), after --since, from --machine alone when given; `errors keep`
// opens the Error Watcher when it isn't running (hub/watcher.js), and `errors watch` is its pane's loop (--once:
// one pass).
async function errors(args) {
  const f = flags(args);
  if (!existsSync(issues.HUB)) fail("Coordinator's error logs are read on the hub.", 3);
  if (f.rest[0] === "add") {
    if (io().as()) fail("Only the user's mod reports its errors here.", 2);
    let r;
    try {
      r = JSON.parse(io().input());
    } catch {
      fail("Send the error as JSON.", 2);
    }
    if (typeof r?.source !== "string" || typeof r?.message !== "string") fail("An error needs its source and message.", 2);
    const text = (v) => (typeof v === "string" ? v : null);
    const line = errorLine({ place: "mod", machine: text(r.machine), version: text(r.version), source: r.source, error: { message: r.message, stack: text(r.stack) } });
    logLine(line);
    return print(f.json ? JSON.stringify(line) : `Logged ${line.key}.`);
  }
  if (f.rest[0] === "watch" || f.rest[0] === "keep") {
    if (io().as()) fail("The error watcher is the hub's own.", 2);
    const watcher = await import("../hub/watcher.js");
    if (f.rest[0] === "keep") {
      const place = watcher.placeOf();
      if (place.why) fail(`The error watcher doesn't run: ${place.why}.`, 3);
      watcher.ready(place);
      const { openWatcher } = await import("../hub/work.js");
      const address = await openWatcher(place, [process.execPath, live("hub/hub-run.js"), "errors", "watch"]);
      return print(address ? `The error watcher runs in ${place.slot}'s space (${address}).` : `The error watcher runs in ${place.slot}'s space already.`);
    }
    const work = await import("../hub/work.js");
    const stamp = () => new Date().toLocaleTimeString([], { hour12: false });
    return watcher.watch({
      once: Boolean(f.once),
      print: (line) => print(`${stamp()} ${line}`),
      hand: async (slot) => (await import("../hub/feature-runbook.js")).handOver(slot, { send: (await kept()).send }),
      // A fresh agent for the slot, opening with what's kept for it (its Step): the throttle asked first.
      start: async (slot) => {
        const place = watcher.placeOf();
        if ((await attempt("admit", { slot, on: place.machine }))?.held) return `held: memory is short on ${place.machine}`;
        return work.startSlot(place.repo, watcher.GROUP, place.machine, { kept: await kept(), anew: true });
      },
      report: (e) => logError(e, "coord errors watch"),
    });
  }
  const since = f.since ?? null;
  const state = hubLog().state();
  const self = state.hub?.self ?? null;
  const found = readErrors({ since }).map((l) => ({ ...l, machine: l.machine ?? (l.place === "mod" ? null : self) }));
  const unread = [];
  // A machine whose last check found what stops it working (but a login the hub restarts itself) isn't read: it's named
  // once as not set up, with the first of what it lacks.
  const unready = [];
  const { agentMachines, isSelf } = await import("./machines.js");
  const { on } = await import("./steps.js");
  for (const m of agentMachines().filter((m) => !isSelf(m) && (!f.machine || f.machine === m))) {
    const lacks = (state.checks?.[m]?.problems ?? []).find((p) => p.level === "error" && p.id !== "login");
    if (lacks) {
      unready.push({ machine: m, why: lacks.say });
      continue;
    }
    try {
      found.push(...(await on(m).errors({ since })).map((l) => ({ ...l, machine: m })));
    } catch (e) {
      unread.push({ machine: m, why: String(e.message).trim().split("\n").pop() });
    }
  }
  const limit = Number(f.limit) || 50;
  const shown = found.filter((l) => !f.machine || l.machine === f.machine).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-limit);
  if (f.json) return print(JSON.stringify({ errors: shown, unread, unready }, null, 2));
  if (!shown.length) print(`No errors${since ? ` since ${since}` : ""}.`);
  for (const l of shown) print(`${l.at} ${l.place} on ${l.machine ?? "the user's computer"} (${l.version ?? "?"}), ${l.source} [${l.key}]: ${l.message}${l.stack ? `\n  ${l.stack.split("\n").slice(1, 4).map((x) => x.trim()).join("\n  ")}` : ""}`);
  for (const u of unread) print(`Couldn't read ${u.machine}'s log: ${u.why}`);
  for (const u of unready) print(`${u.machine} isn't set up (Settings, Hub, Machines): ${u.why}`);
}

// What the user's mods see (mod-view.js), the hub's: `view add` keeps one a mod reports (its JSON on stdin), the last
// VIEWS_KEPT of them; `views` reads them, newest first.
const VIEWS_KEPT = 5;
async function views(command, args) {
  const f = flags(args);
  if (!existsSync(issues.HUB)) fail("What the mods see is kept on the hub.", 3);
  const file = join(issues.HUB, "mod-views.json");
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (command === "view" && f.rest[0] === "add") {
    if (io().as()) fail("Only the user's mod reports what it sees.", 2);
    let v;
    try {
      v = JSON.parse(io().input());
    } catch {
      fail("Send the view as JSON.", 2);
    }
    const all = [{ at: new Date().toISOString(), ...v }, ...kept].slice(0, VIEWS_KEPT);
    writeFileSync(file, `${JSON.stringify(all, null, 1)}\n`);
    return print(f.json ? JSON.stringify({ kept: all.length }) : "Kept.");
  }
  print(JSON.stringify(kept.slice(0, Number(f.limit) || VIEWS_KEPT), null, 2));
}

// What coord does as a command: a machine's system work. Every other command is the hub's, run only by its server
// (for the user's mod through its API, for an agent through the bus) or a process the server starts (hub-run.js).
const SYSTEM = { serve: null, status: null, stats: null, step: null, agent: null, session: null, remind: null, "git-credential": null, slot: ["receive"], hub: ["token", "key", "settings", "url"], github: ["accounts", "receive", "forget", "orgs-receive", "clone"], skills: ["install-here", "uninstall-here"] };
export const system = ([command, sub]) => Object.hasOwn(SYSTEM, command) && (SYSTEM[command] === null || SYSTEM[command].includes(sub));
const NOT_HERE = (command) => `coord ${command ?? ""} isn't a coord command: coord does only a machine's system work. Agents: use your bus tool, send(type, body) (its types were listed at your start; send type "catalog" lists them again). The user: Coordinator in Herdr.\n\n${USAGE}`;

// One run of coord: its command and arguments. `hub`: the hub's server (or a process it started) running it, so any
// command; else only system work.
export async function main(argv, { hub = false } = {}) {
const [command, ...args] = argv;
if (!hub && !system(argv)) fail(command ? NOT_HERE(argv.slice(0, 2).join(" ")) : USAGE, command ? 2 : 0);
if (command === "issue") await issue(args);
else if (command === "group") await group(args);
else if (command === "serve") (await import("../hub/server.js")).serve(args[0]);
else if (command === "ls") for (const a of await call("ls")) print(`${a.slot}\t${a.address}\t${a.status}`);
else if (command === "send") {
  const f = flags(args);
  const [to, ...words] = f.rest;
  if (!to || !words.length) fail(USAGE, 2);
  const { m, wake: w } = await sendWaking({ from: me(), to, message: words.join(" "), about: f.about ?? null });
  if (f.json) print(JSON.stringify(w ? { ...m, wake: w } : m, null, 2));
  else if (m.state === "delivered") print(`Sent to ${m.to} (${m.address}).`);
  else if (m.state === "held") print(`Held for ${m.to} (${m.address}): its agent takes it once it can (the prompt it's on closed, its machine back in reach).`);
  else if (m.state !== "queued") print("Sent to the user.");
  else if (w?.how) print(`${m.to} has no agent running: the hub is ${w.how === "resume" ? "resuming" : "starting"} it on ${w.on}, and its agent opens with your message; you're told if it fails to start.`);
  else print(`${m.to} has no agent running: kept for its next one${w?.why ? `; ${w.why}` : ""}.`);
} else if (command === "log") {
  const f = flags(args);
  const found = await call("log", { limit: Number(f.rest[0]) || 20, slot: f.slot ?? null });
  if (f.json) print(JSON.stringify(found, null, 2));
  else for (const m of found) print(`${m.at}  ${sender(m.from)} -> ${m.to}${m.about ? ` (about ${m.about})` : ""}: ${m.message}`);
} else if (command === "inbox") {
  print(JSON.stringify({ inbox: await call("inbox"), waiting: await call("waiting") }, null, 2));
} else if (command === "seen") {
  print(JSON.stringify(await call("seen", { slot: args[0] ?? "" }), null, 2));
} else if (command === "land") {
  const f = flags(args);
  // land update <slot>: the user's Update of its landing PR; land --queued: a Waiting slot's landing, its Turn come,
  // started by the hub; land withdraw [<slot>] [--all]: landings taken out of their Landing Queues; land settle
  // [--issue <id>]: a slot's landing recorded on its issue (its Runbook's settle Step).
  const sub = ["update", "withdraw", "settle"].includes(f.rest[0]) ? f.rest[0] : null;
  if (sub === "update" && io().as()) fail("Only the user updates a landing PR.", 2);
  const p = { more: Boolean(f.more), title: f.title ?? null, summary: f.summary ?? null, built: f.built ?? null, challenges: f.challenges ?? null };
  const here = slotOf(cwd());
  // On the hub: as the slot the API names (an agent's land on the bus), or this worktree's.
  if (!existsSync(issues.HUB)) fail("Landing is the hub's: agents land with land on the bus.", 3);
  // Landed here, in this process of its own (never in the hub's server, which a long landing would hold up); the
  // server is asked only for quick things: the agents there are, and messages to send.
  const { BEHIND } = await import("./steps.js");
  const { landings, told } = await landingsHere();
  if (sub === "update") {
    if (!parseSlot(f.rest[1] ?? "")) fail(USAGE, 2);
    let r;
    try {
      r = await landings.update(f.rest[1]);
    } catch (e) {
      if (e instanceof Exit) throw e;
      failed(e);
    }
    // The user pressed it, so an agent is started for what it left when none runs.
    if (r.conflict && !(r.slot in (hubLog().state().agents ?? {}))) await sendWaking({ from: { name: "the user" }, to: r.slot, message: `Updating ${r.url} conflicts with its base: the rebase is a task in your Runbook.` });
    await Promise.all(told);
    if (f.json) print(JSON.stringify(r, null, 2));
    else print(r.conflict ? `${r.url} conflicts with its base: its agent has the rebase as a task, and it will need review again.` : `Updated ${r.url} with its base.`);
  } else if (sub === "settle") {
    const slot = io().as();
    if (!slot) fail("A slot settles its own landing, from its Runbook's settle Step.", 2);
    let r;
    try {
      r = landings.settleIssue(slot, f.issue ?? undefined);
    } catch (e) {
      if (e instanceof Exit) throw e;
      failed(e);
    }
    await Promise.all(told);
    print(r);
  } else if (sub === "withdraw") {
    let r;
    try {
      r = landings.withdrawFor(io().as() ?? null, { slot: f.rest[1] ?? null, all: Boolean(f.all) });
    } catch (e) {
      if (e instanceof Exit) throw e;
      failed(e);
    }
    await Promise.all(told);
    print(JSON.stringify({ withdrawn: r }, null, 2));
  } else if (f.queued) {
    // Its Turn come: landed now, the slot told how it went (it asked long ago, so no one waits on this answer).
    const slot = io().as();
    if (!slot) fail("A Turn's landing runs as its slot.", 2);
    let said;
    try {
      const r = await landings.landTurn(slot);
      said = r.method === "push" ? `Your Turn came in ${parseSlot(slot).repo}: landed ${r.slot} at ${r.commit}; the main checkout was ${r.checkout}.${r.then ? `\n\n${r.then}` : ""}` : `Your Turn came: opened ${r.url} for ${r.slot}. You'll get a message here when it merges or closes.`;
    } catch (e) {
      if (e instanceof Exit) throw e;
      said = `Your Turn came in ${parseSlot(slot).repo}, but ${e.code === BEHIND ? "it needs a rebase first" : "the hub couldn't land it"}: ${e.message}${e instanceof Refusal ? handlersFor(slot, "land_refused") : ""}`;
      if (e.code !== BEHIND) landings.record(slot, { method: "push", state: "refused", note: e.message });
    }
    told.push(attempt("send", { from: { name: "coordinator" }, to: slot, message: said }));
    await Promise.all(told);
    print(said);
  } else {
    const asked = { ...p, ...(io().as() ? { slot: io().as() } : { cwd: cwd() }), approved: f.words ? { words: f.words } : null };
    let r;
    try {
      r = await landings.land(asked);
    } catch (e) {
      if (e instanceof Exit) throw e;
      // A refusal carries what the slot's profiles tell it then.
      const s = asked.slot ? parseSlot(asked.slot) : slotOf(asked.cwd);
      const then = e instanceof Refusal && s ? handlersFor(slotName(s.repo, s.group), "land_refused") : "";
      await Promise.all(told);
      fail(`${e.message}${then}`, typeof e.code === "number" ? e.code : 1);
    }
    const said = r.waiting
      ? `${r.slot} waits ${ordinal(r.waiting)} in line to land in ${parseSlot(r.slot).repo}, behind ${r.behind}. The hub lands its branch as it stands when its Turn comes, and messages it how it went; don't rebase now.`
      : r.method === "push" ? `Landed ${r.slot} at ${r.commit}; the main checkout was ${r.checkout}.` : `Opened ${r.url} for ${r.slot}. You'll get a message here when it merges or closes.`;
    await Promise.all(told);
    if (f.json) print(JSON.stringify(r, null, 2));
    else print(`${said}${r.then ? `\n\n${r.then}` : ""}`);
  }
} else if (command === "landings" && args[0] === "rescue") {
  // On the hub, from a landing or the minute watcher: a Stuck Checkout handed to a slot (hub/checkout.js), one at a time.
  if (io().as()) fail("Only the hub hands a stuck checkout to a slot.", 2);
  if (!args[1]) fail("coord landings rescue <key>", 2);
  const { rescue } = await import("../hub/checkout.js");
  mkdirSync(STATE, { recursive: true });
  await exclusive(join(STATE, "rescue.lock"), { stale: 15 * 60_000 }, async () => {
    const say = (to, message) => attempt("send", { from: { name: "coordinator" }, to, message });
    print(JSON.stringify(await rescue(args[1], { kept: await kept(), admit: async (s) => (await attempt("admit", s)) ?? { held: false }, say })));
  }, async () => {});
} else if (command === "landings" && args[0] === "watch") {
  // One look at every open landing PR and stuck checkout, in a process of its own, one at a time (the hub's
  // server starts it each minute; one still running when the next is due lets it go).
  const { exclusive } = await import("./lock.js");
  await exclusive(join(STATE, "watch.lock"), { stale: 30 * 60_000 }, async () => {
    const { hubLog } = await import("./hub-log.js");
    const { landings, told } = await landingsHere({ running: (slot) => slot in (hubLog().state().agents ?? {}) });
    await landings.watch();
    await Promise.all(told);
  }, async () => {});
} else if (command === "step") {
  // On a slot's machine, for the hub: one step of its local work (steps.js), its JSON in on stdin and out on stdout.
  const { here } = await import("./steps.js");
  const step = Object.hasOwn(here, args[0] ?? "") ? here[args[0]] : null;
  if (!step) fail(`There's no step ${args[0]}; there are ${Object.keys(here).join(", ")}.`, 2);
  try {
    print(JSON.stringify(step(JSON.parse(io().input())) ?? null));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "doc") {
  const docs = await import("../hub/docs.js");
  const [sub, ...rest] = args;
  const f = flags(rest);
  let slug = issueRef(f.issue) ?? issueOfMe();
  if (!slug && sub !== "publish") fail("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
  try {
    if (sub === "publish") {
      let path = resolve(f.rest[0] ?? "");
      let tmp = null;
      // A page on the slot's own machine (an agent's doc with a path): read there, published here.
      if (f["from-slot"]) {
        const { stepsOn, machineOf } = await import("./steps.js");
        const { mkdtempSync, writeFileSync: write, mkdirSync: mkdir } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const tree = await stepsOn(machineOf(f["from-slot"])).readTree({ name: f["from-slot"], path: f.rest[0] });
        tmp = mkdtempSync(join(tmpdir(), "coord-doc-"));
        path = join(tmp, tree.name);
        for (const x of tree.files) {
          const to = tree.kind === "file" ? path : join(path, x.rel);
          mkdir(dirname(to), { recursive: true });
          write(to, Buffer.from(x.b64, "base64"));
        }
      }
      let r;
      try {
        const name = f.name ?? docs.docName(path);
        let approval = false;
        const state = hubLog().state();
        if (state.slots?.[me().slot]) {
          const { unpublishable, forApproval } = await import("../shared/feature-runbook.js");
          slug = issueRef(f.issue) ?? (await documentIssue(state, name, { working: true })) ?? slug;
          const why = unpublishable(state, me().slot, name, slug);
          if (why) throw new Refusal(why, 3);
          approval = forApproval(state, me().slot, name, slug);
        }
        if (!slug) throw new Refusal("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
        r = docs.publish({ slug, name, path, title: f.title, by: me().slot ?? "the user", approval, handled: (f.handled ?? "").split(",").map((x) => x.trim()).filter(Boolean) });
      } finally {
        if (tmp) (await import("node:fs")).rmSync(tmp, { recursive: true, force: true });
      }
      // Published by a slot: its agent's current Step made it, so that Step opens it.
      if (me().slot) (await import("./records.js")).changeFeature(me().slot, "runbook", { published: r.name }, null);
      const url = await docLink(r.slug, r.name);
      print(f.json ? JSON.stringify({ ...r, url }, null, 2) : `Published ${r.name} on ${r.slug}, version ${r.version}${url ? `: ${url}. Give the user this link, or they open it` : ". The user opens it"} from the Step you're on in the Slot view, or the issue's popup.` + (r.open.length ? `\n${docs.stillOpen(r.open)}` : ""));
    } else if (sub === "ls") {
      const all = await Promise.all(docs.list(slug).map(async (d) => ({ ...d, url: await docLink(slug, d.name) })));
      if (f.json) print(JSON.stringify(all, null, 2));
      else for (const d of all) print(`${d.name}\tversion ${d.versions.at(-1)?.n}\t${d.title}\t${d.url}`);
    } else if (sub === "files") {
      // Asked by a slot whose agent runs on another machine: kept there too, its folder there given.
      const got = docs.files(slug, f.rest[0], f.version ? Number(f.version) : undefined);
      const { stepsOn, machineOf, here } = await import("./steps.js");
      const steps = me().slot ? stepsOn(machineOf(me().slot)) : here;
      print(JSON.stringify(steps === here ? got : await docs.filesOn(got, steps), null, 2));
    }
    else fail(USAGE, 2);
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "plan") {
  const docs = await import("../hub/docs.js");
  const approving = args[0] === "approve" || args[0] === "approved";
  const withdrawing = args[0] === "withdraw";
  const f = flags(approving || withdrawing ? args.slice(1) : args);
  const state = hubLog().state();
  // An approval in an agent's session is of the plan its Runbook's Wait puts before the user, on that Wait's issue.
  const slug = issueRef(f.issue) ?? (args[0] === "approved" && state.slots?.[me().slot] && f.rest[0] ? await documentIssue(state, f.rest[0]) : null) ?? issueOfMe();
  if (!slug && f.rest[0]) fail("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
  if (!slug || !f.rest[0]) fail(USAGE, 2);
  try {
    if (approving) {
      // approved: the user's approval given in an agent's own session, recorded by that slot with what they said.
      const session = args[0] === "approved" ? { by: me().slot, words: f.words ?? "" } : undefined;
      if (session && !session.by) fail("Only a slot's agent records an approval the user gave in its session.", 2);
      if (session && !session.words.trim()) fail("Give the user's words: what they said, or the answer they chose.", 2);
      const seen = f.version !== undefined ? { n: Number(f.version), at: f.at } : undefined;
      const { plan, tell } = docs.approvePlan({ slug, plan: f.rest[0], seen, session });
      // What comes next is the slot's Runbook's: one waiting on this document is handed its next Step by its Wait
      // closing, so it isn't told again.
      const { waitingOn } = await import("../hub/feature-runbook.js");
      const what = [plan.doc ? `document ${plan.target}` : plan.target, plan.approved.version ? `version ${plan.approved.version}` : null].filter(Boolean).join(", ");
      if (tell && !waitingOn(hubLog().state(), tell, plan.target)) await attempt("send", { from: { name: "the user" }, to: tell, about: slug, message: `${plan.by === tell ? "Your" : "The"} plan "${plan.name}" (${what}) on ${slug} is approved.${handlersFor(tell, "plan_approved")}` });
      print(f.json ? JSON.stringify(plan, null, 2) : `Approved ${plan.name} on ${slug}.`);
    } else {
      // A plan its slot's Runbook waits on is revised by republishing it, never withdrawn from under its Wait.
      const { waitingOn } = await import("../hub/feature-runbook.js");
      const waiting = (slot, target) => /@/.test(slot ?? "") && waitingOn(hubLog().state(), slot, target);
      if (withdrawing) {
        const { plan } = docs.withdrawPlan({ slug, plan: f.rest[0], by: me().slot, waiting });
        print(f.json ? JSON.stringify(plan, null, 2) : `Withdrew ${plan.name} (${plan.target}) from ${slug}.`);
      } else {
        const issue = docs.recordPlan({ slug, target: f.rest[0], name: f.name, by: me().slot ?? "the user", replaces: f.replaces, waiting });
        print(f.json ? JSON.stringify(issue.plans, null, 2) : `Recorded on ${slug}${f.replaces ? `, replacing ${f.replaces}` : ""}; the user approves it from the issue.`);
      }
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "repo") {
  const setting = args[0] === "set";
  const f = flags(setting ? args.slice(1) : args);
  const repo = f.rest[0];
  if (!repo) fail(USAGE, 2);
  try {
    if (setting) {
      const change = { land: f.land, pre_land: f["pre-land"], post_land: f["post-land"], during_land: f["during-land"], during_every: f["during-every"] === undefined ? undefined : Number(f["during-every"]), defaults: f.defaults === undefined ? undefined : f.defaults === "on" };
      if (f.clear) change[f.clear.replace(/-/g, "_")] = null;
      repoSettings.set(repo, change);
    }
    const { checkout, base } = repoSettings.checkoutOf(repo);
    const e = repoSettings.effective(repo, checkout, base);
    if (f.json) print(JSON.stringify({ repo, checkout, base, ...e }, null, 2));
    else for (const k of Object.keys(repoSettings.SETTINGS)) print(`${k}\t${e[k] ?? "(none)"}\t${e.from[k]}`);
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "paused") {
  await call("paused", { from: me() });
  print("Paused: this agent closes now, and comes back once memory is clear.");
} else if (command === "throttle" && args[0] === "bring") {
  // The throttle's ready entry for a slot brought back, in a process the hub's server starts: resumed, or its held
  // start run, one bring per slot at a time; recorded done either way, the user told when it failed.
  const slot = args[1];
  if (!slot) fail("coord throttle bring <slot>", 2);
  const work = await import("../hub/work.js");
  mkdirSync(STATE, { recursive: true });
  let failed = null;
  await exclusive(join(STATE, `bring-${slot}.lock`), { stale: 15 * 60_000 }, async () => {
    try {
      print(JSON.stringify({ said: await work.bring(slot, { kept: await kept(), admit: async (s) => (await attempt("admit", s)) ?? { held: false } }) }));
    } catch (e) {
      failed = e;
      await attempt("send", { from: { name: "coordinator" }, to: "user", message: `Couldn't bring ${slot} back now memory is clear: ${e.message}` });
    }
    await attempt("throttleDone", { slot });
  }, () => print(JSON.stringify({ said: null })));
  if (failed) fail(failed.message, typeof failed.code === "number" ? failed.code : 1);
} else if (command === "throttle") {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const r = sub === "done" ? await call("throttleDone", { slot: f.rest[0] })
    : await call("throttle");
  print(JSON.stringify(r, null, 2));
} else if (command === "push" || command === "pr") {
  // The slot's branch pushed, or a work PR opened, on the slot's machine; a work PR recorded on the slot here.
  const { pushSlot, workPr } = await import("../hub/land.js");
  const f = flags(args);
  const here = slotOf(cwd());
  const slot = io().as() || f.slot || (here && slotName(here.repo, here.group));
  if (!slot) fail(`Name the slot (--slot repo@group), or run coord ${command} in its worktree.`, 2);
  try {
    if (command === "push") {
      const r = await pushSlot(slot);
      print(`Pushed ${r.branch} at ${r.commit}.`);
    } else {
      const r = await workPr(slot, { title: f.title, body: f.body, base: f.base, head: f.head });
      print(`${r.url}: a work PR, not a landing; it isn't watched.`);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "changes") {
  const f = flags(args);
  if (!f.rest[0]) fail(USAGE, 2);
  const found = await call("changes", { repo: f.rest[0], before: f.before ? Number(f.before) : undefined, from: f.from, to: f.to });
  if (f.json) print(JSON.stringify(found, null, 2));
  else for (const c of found) print(`#${c.n} ${c.at.slice(0, 10)} ${c.slot} ${c.commit ?? ""} ${c.title}\n   ${c.summary}${c.built ? `\n   built: ${c.built}` : ""}${c.challenges ? `\n   challenges: ${c.challenges}` : ""}`);
} else if (command === "agent") {
  // The agent's own start in its slot (what Herdr runs in its tab): everything it's given worked out here.
  const slot = slotOf(cwd());
  if (!slot) fail("coord agent runs in a slot's worktree, ~/.herdr/worktrees/<repo>/<group>.", 2);
  // The launch file the hub left for it (start.js): its messages are given once, then cleared from the file.
  const start = await import("./start.js");
  const handed = start.readLaunch(STATE, slot.repo, slot.group);
  // Its terminal marked as Coordinator's, with the stage the hub keeps for it: herdr-core here, no server.
  if (process.env.HC_TERMINAL_ID) {
    const stage = handed?.stage ?? { name: "", text: "" };
    try {
      execFileSync(HC, ["label", process.env.HC_TERMINAL_ID, `${LABEL.stage}=${stage.name}`, `${LABEL.stageText}=${stage.text}`, `${LABEL.slot}=${slotName(slot.repo, slot.group)}`], { stdio: "ignore" });
    } catch {}
  }
  // Every start and resume is prepared by the hub first, which leaves it.
  if (!handed) fail(`The hub hasn't prepared ${slotName(slot.repo, slot.group)} here: start or resume it from Coordinator.`, 3);
  const first = handed.first ?? "";
  if (first) start.receive(STATE, slotName(slot.repo, slot.group), JSON.stringify({ ...handed, first: "" }));
  const { launch } = await import("./launch.js");
  const f = flags(args);
  process.exit(launch({ slot, cwd: cwd(), state: STATE, resume: f.session || Boolean(f.resume), replaces: f.replaces || null, first, handed }));
} else if (command === "github") {
  // GitHub by org on this hub: gh's accounts, and which acts for each org with its commit name, email and SSH.
  const accounts = await import("./accounts.js");
  const f = flags(args);
  const [sub, org] = f.rest;
  // The development folder: the hub's setting, or on a machine the one the hub hands over (--dev).
  const dev = f.dev || ((await import("./hub-settings.js")).hubSettings().development ?? "~/Development");
  try {
    if (sub === "set") {
      const r = accounts.setOrg(org, f.forget ? null : { login: f.login, name: f.name, email: f.email, ssh: f.ssh });
      accounts.recordGithub(dev);
      print(f.json ? JSON.stringify(r) : `Set ${org}.`);
    } else if (sub === "accounts") {
      const r = accounts.signedIn();
      print(f.json ? JSON.stringify(r) : r.accounts.map((a) => `${a.login}${a.active ? " (active)" : ""}${r.received.includes(a.login) ? ", from the app" : ""}`).join("\n") || "No accounts.");
    } else if (sub === "sign-in") {
      const r = await call("githubSignIn", { login: f.login ?? null });
      print(f.json ? JSON.stringify(r) : `Paste ${r.code} at ${r.url}, then approve.`);
    } else if (sub === "receive") {
      const r = accounts.receive(org, io().input(), dev);
      print(f.json ? JSON.stringify(r) : `Signed in as ${r.login}.`);
    } else if (sub === "orgs-receive") {
      const r = accounts.receiveOrgs(io().input(), dev);
      print(f.json ? JSON.stringify(r) : `Orgs: ${r.orgs.join(", ") || "none"}.`);
    } else if (sub === "give") {
      // On the hub: its accounts given to one machine (named), else every machine agents run on but its own.
      if (!existsSync(issues.HUB)) fail("This machine isn't the hub.", 6);
      const machines = await import("./machines.js");
      const names = org ? [org] : machines.agentMachines().filter((m) => !machines.isSelf(m));
      const r = await accounts.giveAll(names, machines.coordOn, dev);
      print(f.json ? JSON.stringify(r) : Object.entries(r).map(([m, x]) => `${m}: ${x.error ?? Object.entries(x.accounts).map(([l, a]) => `${l} ${a.state}`).join(", ")}`).join("\n") || "No machines to give to.");
    } else if (sub === "given") {
      print(JSON.stringify(accounts.givenOut()));
    } else if (sub === "forget") {
      const r = accounts.forget(org);
      if (existsSync(issues.HUB)) accounts.recordGithub(dev);
      print(f.json ? JSON.stringify(r) : `Signed out ${r.login}.`);
    } else if (sub === "clone") {
      const to = accounts.clone(org, dev);
      print(f.json ? JSON.stringify({ checkout: to }) : `Cloned into ${to}.`);
    } else if (sub === "apply") {
      const r = accounts.apply(repoSettings.checkoutOf(org).checkout, dev);
      print(f.json ? JSON.stringify(r) : r.length ? `Set ${r.join(", ")}.` : "Nothing missing.");
    } else {
      const r = { accounts: accounts.ghAccounts(), orgs: accounts.orgs(dev) };
      if (f.json) print(JSON.stringify(r, null, 2));
      else for (const [o, v] of Object.entries(r.orgs)) print(`${o}\t${v.login ?? "-"}\t${v.email ?? "-"}\t${v.from}`);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "token") {
  // A new token for the user's mod to reach this hub's API with, printed once; the one before stops working.
  const api = await import("../hub/api.js");
  try {
    const r = api.newToken();
    await call("listenApi", {});
    print(JSON.stringify(r));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "url") {
  // The address of the hub's API, for the mod, through Herdr, when it can't reach the address it kept.
  if (!existsSync(issues.HUB)) fail("This machine isn't the hub.", 6);
  try {
    const r = (await import("../hub/api.js")).reach();
    if (!r) fail("The hub's API isn't set up yet: it has no token.", 3);
    print(JSON.stringify(r));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "address") {
  // Run by the hub's server once its API listens: its address recorded, and when it moved, everything holding the
  // old one brought onto it.
  try {
    print(JSON.stringify(await (await import("../hub/moved.js")).checkAddress()));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "settings") {
  // The hub's own settings, from its State; --set <json> changes some (a null takes one out), keeping the rest.
  const { hubSettings, setHubSettings } = await import("./hub-settings.js");
  const f = flags(args.slice(1));
  try {
    print(JSON.stringify(f.set ? setHubSettings(JSON.parse(f.set)) : hubSettings()));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "pair") {
  // A code to pair the user's browser with this hub's pages (its documents), good once for 10 minutes, and the hub's
  // page to type it on; the code before stops working.
  const pages = await import("../hub/pages.js");
  try {
    const r = (await import("../hub/api.js")).reach();
    if (!r) fail("The hub's API isn't set up yet: it has no token.", 3);
    print(JSON.stringify({ ...pages.newCode(), url: `${r.url}/docs/` }));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "repos") {
  const repos = await import("./repo-list.js");
  const f = flags(args);
  const [sub, name] = f.rest;
  try {
    // read: every repo's own settings and profiles read again (the hub's server, now and then).
    if (sub === "read") {
      const recorded = (await import("../hub/repo-own.js")).recordOwn();
      print(JSON.stringify({ recorded }));
      throw new Exit(0);
    }
    // tied: what taking a repo off the list would reach on the machines; rm --decided: taken off as the user decided
    // on that (its slots' spaces closed, its worktrees removed with --remove-worktrees).
    if (sub === "tied") {
      const work = await import("../hub/work.js");
      print(JSON.stringify(await work.tied({ repo: (repos.byName(name) ?? name).split("/").pop() })));
      throw new Exit(0);
    }
    if (sub === "rm" && f.decided !== undefined) {
      const work = await import("../hub/work.js");
      print(JSON.stringify(await work.removeRepo(repos.byName(name) ?? name, JSON.parse(f.decided || "{}"), { remove: Boolean(f["remove-worktrees"]) })));
      throw new Exit(0);
    }
    const r = sub === "add" ? repos.add(name, { create: f.create ?? null }) : sub === "rm" ? repos.remove(name) : { repos: repos.list() };
    if (sub === "add") (await import("../hub/repo-own.js")).recordOwn([r.repo]);
    print(f.json ? JSON.stringify(r, null, 2) : sub ? JSON.stringify(r) : r.repos.join("\n") || "No repos yet.");
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "hub" && args[0] === "key") {
  const { hubKey } = await import("./machines.js");
  const key = hubKey();
  print(args.includes("--json") ? JSON.stringify({ key }) : key);
} else if (command === "machine" && args[0] === "relogin") {
  // A machine whose herdr-core runs in a macOS login that has ended, in a process the hub's server (or a start there)
  // starts: its core restarted from the hub's SSH login (unless --carry names the terminals a start already left
  // behind), then its agents carried onto the new login; the user told only of what's left for them: an agent not
  // carried on, terminals still in the old login, or a failure.
  const f = flags(args.slice(1));
  const name = f.rest[0];
  if (!name) fail("coord machine relogin <machine> [--carry <address,...>]", 2);
  const work = await import("../hub/work.js");
  const tell = (message) => attempt("send", { from: { name: "coordinator" }, to: "user", message });
  try {
    const r = await work.relogin(name, { kept: await kept(), carry: f.carry ? String(f.carry).split(",").filter(Boolean) : null });
    if (r.missed.length || r.shells.length)
      await tell([`herdr-core on ${name} was running in a macOS login that had ended, so its agents couldn't look up your user or reach the keychain. The hub restarted it from its SSH login.`,
        ...(r.missed.length ? [`Not carried onto it: ${r.missed.join("; ")}.`] : []),
        ...(r.shells.length ? [`Other terminals there still run in the old login: ${r.shells.join(", ")}; close them when you can.`] : [])].join(" "));
    print(JSON.stringify(r));
  } catch (e) {
    await tell(`herdr-core on ${name} is running in a macOS login that has ended, so its agents can't look up your user, and the hub couldn't restart it: ${e.message}`);
    failed(e);
  }
} else if (command === "machine") {
  // The machines under this hub (machines.js).
  const machines = await import("./machines.js");
  const f = flags(args);
  const [sub, name, target] = f.rest;
  try {
    let r;
    if (sub === "add") {
      if (!name || !target) fail(USAGE, 2);
      r = await machines.add(name, target, io().input());
      // The hub's GitHub accounts go with it, so its agents can clone, push and open PRs from the start.
      const { giveAll } = await import("./accounts.js");
      const dev = (await import("./hub-settings.js")).hubSettings().development ?? "~/Development";
      try {
        r = { ...r, github: (await giveAll([name], machines.coordOn, dev))[name] };
      } catch (e) {
        r = { ...r, github: { error: e.message } };
      }
      // What it lacks, checked there at once.
      r = { ...r, check: await (await import("../hub/work.js")).check(name) };
    } else if (sub === "update") r = name ? { [name]: await machines.update(name) } : await machines.updateAll();
    // check: what the machine (one agents run on, or the hub's own) lacks, into State; trust: Claude's folder trust
    // written there, then checked again.
    else if (sub === "check") r = name ? await (await import("../hub/work.js")).check(name) : fail(USAGE, 2);
    else if (sub === "trust") r = name ? await (await import("../hub/work.js")).trust(name) : fail(USAGE, 2);
    // install: Node installed there as its check says to, on the user's click, then checked again and coord brought on.
    else if (sub === "install") r = name ? await (await import("../hub/work.js")).installNode(name) : fail(USAGE, 2);
    else if (sub === "tied") r = name ? await (await import("../hub/work.js")).tied({ machine: name }) : fail(USAGE, 2);
    // rm --decided: as the user decided on what tied said (its slots' spaces closed, its worktrees removed with
    // --remove-worktrees, the hub's key taken off it).
    else if (sub === "rm" && f.decided !== undefined) r = await (await import("../hub/work.js")).removeMachine(name, JSON.parse(f.decided || "{}"), { remove: Boolean(f["remove-worktrees"]) });
    else if (sub === "rm") r = name ? await machines.remove(name) : fail(USAGE, 2);
    else r = { machines: await machines.list() };
    print(JSON.stringify(r, null, f.json ? 2 : 0));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "worktrees") {
  // On the hub: the worktrees of its repos on each machine agents run on (or the one named), read into State.
  const f = flags(args);
  if (f.rest[0] === "read") print(JSON.stringify(await (await import("../hub/work.js")).readWorktrees(f.rest[1] ?? null)));
  else fail(USAGE, 2);
} else if (command === "worktree") {
  // On the hub: one worktree on machine --on taken on as a slot of group --group (else one named for its branch), deleted (over what --shown said it would lose, its
  // branch too unless --keep-branch), its state, or what a folder there is.
  const work = await import("../hub/work.js");
  const f = flags(args);
  const [sub, path] = f.rest;
  if (f.on === undefined || !path) fail(`coord worktree ${sub ?? "take|delete|state|what"} <path> --on <machine>`, 2);
  try {
    let r;
    if (sub === "take") r = await work.take(f.on, path, f.group ?? null);
    else if (sub === "delete") r = await work.deleteWorktree(f.on, path, f.shown ? JSON.parse(f.shown) : {}, { keepBranch: Boolean(f["keep-branch"]) });
    else if (sub === "state") r = await work.worktreeState(f.on, path);
    else if (sub === "what") r = await work.whatIs(f.on, path);
    else fail(USAGE, 2);
    print(JSON.stringify(r));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "git-credential") {
  // git's credential helper for GitHub (set by coord github receive): the org's account's token, on output only.
  if (args[0] === "get") {
    const accounts = await import("./accounts.js");
    const dev = (await import("./hub-settings.js")).hubSettings().development ?? "~/Development";
    io().out(accounts.credential(io().input(), dev, cwd()));
  }
} else if (command === "secrets") {
  // Repo Secrets, on the hub: a repo's names and states (a slot names its repo), never a value; values set or removed
  // from the user's app, on input only; and a name an agent's work needs, added empty, the user told only when it has
  // no value. Values leave the hub's store only into an approved managed script's process (hub/feature-scripts.js).
  const f = flags(args);
  const [sub, ...rest] = f.rest;
  try {
    const store = await import("./secrets-store.js");
    const repoOf = (target) => parseSlot(target)?.repo ?? target;
    const here = slotOf(cwd());
    const mine = io().as() || f.slot || (here && slotName(here.repo, here.group)) || null;
    if (sub === "set") {
      if (io().as()) fail("Only the user sets a secret's value.", 2);
      const repo = repoOf(rest[0]);
      const before = store.view(repo);
      const v = store.change(repo, JSON.parse(io().input() || "{}"));
      // Every slot of the repo told, by name alone, of a secret given a value it lacked or whose value went.
      const { given, removed } = store.difference(before, v);
      const { slotsOfRepo } = await import("../shared/derive.js");
      const both = (names) => (names.length > 1 ? `the secrets ${names.join(", ")}` : `the secret ${names[0]}`);
      for (const slot of slotsOfRepo(hubLog().state(), repo)) {
        if (given.length) await attempt("send", { from: { name: "the user" }, to: slot, message: `The user gave ${both(given)} of ${repo} a value: a managed script that uses ${given.length > 1 ? "them" : "it"} runs with ${given.length > 1 ? "them" : "it"} now (\`script\`).${handlersFor(slot, "secret_given")}` });
        if (removed.length) await attempt("send", { from: { name: "the user" }, to: slot, message: `The user removed the value of ${both(removed)} of ${repo}: a managed script that uses ${removed.length > 1 ? "them" : "it"} runs without ${removed.length > 1 ? "them" : "it"} now.${handlersFor(slot, "secret_removed")}` });
      }
      print(f.json ? JSON.stringify(v, null, 2) : "Saved.");
    } else if (sub === "add") {
      const name = rest[0];
      if (!mine) fail("Name the slot (--slot repo@group).", 2);
      const repo = parseSlot(mine).repo;
      const r = store.add(repo, name);
      if (!r.filled) await attempt("send", { from: { slot: mine, address: null }, to: "user", message: `${mine} needs ${name}, a secret of ${repo}: give it a value in Coordinator (the repo's Configure, or the slot's Slot view, Secrets).` });
      print(r.filled ? `${name} has a value already: only a managed script the user approved runs with it (\`script\`).` : r.added ? `Added ${name}; the user was told it needs a value, and every slot of ${repo} is told once it has one.` : `${name} is there already, waiting for its value; the user was reminded, and every slot of ${repo} is told once it has one.`);
    } else {
      const target = sub ?? mine;
      if (!target) fail("Name a repo or a slot (repo@group), or run it in a slot's worktree.", 2);
      const v = store.view(repoOf(target));
      if (f.json) print(JSON.stringify(v, null, 2));
      else for (const k of v.keys) print(`${k.name}\t${k.state}${k.declared ? "" : "\t(not in secrets.tmpl)"}`);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "adopt") {
  // On the hub: a Claude started in a slot's space outside Coordinator (terminal <address> on machine --on), taken
  // on: the hub prepares the slot there as for any start, opens the same conversation as its agent in the slot's
  // tab, and ends the old terminal.
  const f = flags(args);
  const address = f.rest[0];
  if (!address || !f.slot || !f.on) fail("coord adopt <address> --slot <repo@group> --on <machine>", 2);
  try {
    const work = await import("../hub/work.js");
    print(JSON.stringify(await work.adopt(address, f.slot, f.on, { kept: await kept() })));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "session") {
  // On a machine: the Claude session running in terminal <address> here, by Claude's own record of each process
  // (~/.claude/sessions/<pid>.json), the one whose process is in that terminal, and the slot's worktree here, where
  // its agent carries it on: { session, folder }.
  const f = flags(args);
  const address = f.rest[0];
  const slot = parseSlot(f.slot ?? "");
  if (!address || !slot) fail("coord session <address> --slot <repo@group>", 2);
  const folder = join(homedir(), ".herdr", "worktrees", slot.repo, slot.group);
  if (!existsSync(folder)) fail(`${f.slot} has no worktree here (${folder}).`, 3);
  // hc get, not ls: only it gives the terminal's process.
  let term = null;
  try {
    term = JSON.parse(execFileSync(HC, ["get", address, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {}
  if (!term?.pid) fail(`${address} isn't a terminal here.`, 3);
  const { sessionIn } = await import("./launch.js");
  const id = sessionIn(term.pid);
  if (!id) fail(`${address} isn't running Claude.`, 3);
  print(JSON.stringify({ session: id, folder }));
} else if (command === "remind") {
  // Agents started before reminders moved to the hub still run this from their hook as each prompt is sent: it says
  // nothing and succeeds, since a hook that fails with 2 refuses every prompt.
} else if (command === "profiles") {
  const profiles = await import("./profiles.js");
  const f = flags(args);
  try {
    if (f.rest[0] === "save") {
      let p;
      try {
        p = JSON.parse(f.rest[2] ?? "");
      } catch {
        fail("A profile is JSON: an object with on_for, skills, agent, handlers and actions.", 2);
      }
      print(JSON.stringify(profiles.save(f.rest[1], p), null, 2));
      throw new Exit(0);
    }
    if (f.rest[0] === "delete") {
      print(JSON.stringify(profiles.save(f.rest[1], null), null, 2));
      throw new Exit(0);
    }
    const repo = f.repo;
    const where = repo ? repoSettings.checkoutOf(repo) : {};
    const list = repo ? profiles.forRepo(repo, where.checkout, where.base) : profiles.own();
    print(JSON.stringify(f.combined ? profiles.combine(list) : list, null, 2));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "skills") {
  const skills = await import("./skills.js");
  const [sub, arg] = args.filter((a) => a !== "--json");
  try {
    if (!sub) print(JSON.stringify(skills.view(), null, 2));
    else if (sub === "add") print(JSON.stringify(skills.add(arg), null, 2));
    else if (sub === "rm") print(JSON.stringify(skills.remove(arg), null, 2));
    else if (sub === "sync") await skills.sync(arg ? Number(arg) : undefined);
    else if (sub === "sync-soon") skills.syncSoon();
    else if (sub === "install-here") skills.installHere(JSON.parse(arg));
    else if (sub === "uninstall-here") skills.uninstallHere(JSON.parse(arg));
    else if (sub === "uninstall-everywhere") await skills.uninstallEverywhere(JSON.parse(arg));
    else if (sub === "groups") print(JSON.stringify(skills.groups().map((g) => ({ name: g.name, title: g.title, kind: g.kind, skills: g.skills.map((k) => k.name) })), null, 2));
    else fail(USAGE, 2);
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "catalog") {
  // Every bus type as it is now (an agent's, or with --user the console's), or one's.
  const bus = await import("../hub/bus.js");
  const { typeLine } = await import("./port.js");
  const f = flags(args);
  // --runbook: an Action Step's, the agent's types and those only a Runbook runs (land).
  const all = bus.catalog(f.user ? bus.USER_TYPES : f.runbook ? { ...bus.TYPES, ...bus.RUNBOOK_TYPES } : bus.TYPES);
  const chosen = f.rest[0] ? all.filter((t) => t.type === f.rest[0]) : all;
  if (!chosen.length) fail(`There's no type ${f.rest[0]}; there are ${all.map((t) => t.type).join(", ")}.`, 2);
  // Led by the version running now, so an agent can tell whether what it was given at its start is older.
  print(f.json ? JSON.stringify(chosen, null, 2) : [`Coordinator version ${versionFile(liveRoot()).version}`, ...chosen.map(typeLine)].join("\n"));
} else if (command === "stage") {
  if (!args[0]) fail(USAGE, 2);
  const r = await call("stage", { from: me(), name: args[0], text: args.slice(1).join(" ") });
  print(`${r.slot} is ${r.stage}${r.text ? `: ${r.text}` : ""}.`);
} else if (command === "slot" && args[0] === "receive") {
  // On a slot's machine: its launch file, prepared by the hub, kept; read from stdin.
  const start = await import("./start.js");
  const slot = flags(args.slice(1)).rest[0];
  if (!slot) fail(USAGE, 2);
  try {
    print(JSON.stringify(start.receive(STATE, slot, io().input())));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "slot" && args[0] === "new") {
  // On the hub, the user's + on a group: a new slot of repo <repo> in group --group (its id or its name; the default
  // group: a loose group of its own, named for its branch) on branch --branch, started on machine --on.
  const work = await import("../hub/work.js");
  const f = flags(args.slice(1));
  if (io().as()) fail("Only the user makes a slot from a group's +.", 2);
  if (!f.rest[0] || !f.group || !f.branch) fail("coord slot new <repo> --group <group> --branch <branch> [--on <machine>]", 2);
  try {
    print(JSON.stringify(await work.newSlot(f.rest[0], f.group, f.branch, f.on || null, { kept: await kept() })));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "slot" && args[0] === "recover") {
  // On the hub, from its server: each Lost Agent's slot (<repo@group>=<its terminal>) brought back, one at a time, each
  // start waiting for its Claude; then the user told, once, what's flagged lost (what came back is routine).
  if (io().as()) fail("Only the hub's server recovers a slot.", 2);
  const work = await import("../hub/work.js");
  const say = (to, message) => attempt("send", { from: { name: "coordinator" }, to, message });
  const admit = async (s) => (await attempt("admit", s)) ?? { held: false };
  const done = [];
  for (const pair of args.slice(1)) {
    const i = pair.indexOf("=");
    const slot = pair.slice(0, i);
    if (!parseSlot(slot)) continue;
    try {
      const r = await work.recover(slot, pair.slice(i + 1), { kept: await kept(), admit, say });
      if (r) done.push(r);
    } catch (e) {
      done.push({ slot, lost: e.message });
    }
  }
  const lost = done.filter((r) => r.lost);
  if (lost.length) await say("user", `Couldn't resume after their agents were lost (a machine restarted, or Claude was killed), flagged lost: ${lost.map((r) => `${r.slot} (${r.lost})`).join("; ")}.`);
  print(JSON.stringify({ recovered: done }));
} else if (command === "slot" && args[0] === "finish") {
  // On the hub, as a slot (its Runbook's finish Action Step): the slot closed completely, as Close does, refused while
  // its worktree holds anything not landed.
  const slot = io().as();
  if (!slot) fail("A slot finishes itself, from its Runbook's finish Step.", 2);
  const work = await import("../hub/work.js");
  try {
    print(JSON.stringify(await work.close(slot, {})));
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "slot" && ["resume", "shell", "lose", "close", "wake", "move"].includes(args[0])) {
  // On the hub: a slot's agent resumed on its machine; its shell there, opened when it has none; what closing it would lose; the slot closed completely (its
  // space's terminals ended, its worktree removed, its branch deleted when landed, the slot out of State), --shown: what the user was shown it would lose (JSON);
  // or moved to machine --to, its new agent's task on stdin (--task). Closing and moving are the user's alone.
  const work = await import("../hub/work.js");
  const f = flags(args.slice(1));
  const slot = f.rest[0];
  if (!parseSlot(slot ?? "")) fail(`coord slot ${args[0]} <repo@group>`, 2);
  // A lead closes its own followers (--follower), with nothing on them unpushed; the user closes any slot.
  if (["close", "move"].includes(args[0]) && io().as() && !(args[0] === "close" && f.follower)) fail(`Only the user ${args[0] === "close" ? "closes" : "moves"} a slot.`, 2);
  try {
    if (args[0] === "resume") print(JSON.stringify({ said: await work.resume(slot, { kept: await kept() }) }));
    else if (args[0] === "shell") print(JSON.stringify(await work.shell(slot)));
    // Woken for a message kept for it (by send): started or resumed, the user told when it couldn't be.
    else if (args[0] === "wake") {
      try {
        print(JSON.stringify({ said: await work.wake(slot, { kept: await kept(), admit: async (s) => (await attempt("admit", s)) ?? { held: false } }) }));
      } catch (e) {
        // The user told, and the slot whose message woke it; the message stays kept for its next start.
        const said = `Couldn't start ${slot} for the message kept for it: ${e.message}`;
        await attempt("send", { from: { name: "coordinator" }, to: "user", message: said });
        if (f.from) await attempt("send", { from: { name: "coordinator" }, to: f.from, message: `${said} Your message stays kept for its next start.` });
        throw e;
      }
    }
    else if (args[0] === "lose") print(JSON.stringify(await work.lose(slot, f.on || null)));
    else if (args[0] === "close" && f.follower) {
      const { landings, told } = await landingsHere();
      const r = await work.closeFollower(slot, io().as() ?? null, landings);
      await Promise.all(told);
      print(JSON.stringify(r));
    } else if (args[0] === "close") print(JSON.stringify(await work.close(slot, f.shown ? JSON.parse(f.shown) : {}, f.on || null)));
    else if (args[0] === "move") {
      if (!f.to) fail(`coord slot move <repo@group> --to <machine>`, 2);
      const said = await work.move(slot, f.to, { shown: f.shown ? JSON.parse(f.shown) : {}, task: f.task ? io().input().trim() : "", kept: await kept(), admit: async (s) => (await attempt("admit", s)) ?? { held: false } });
      print(JSON.stringify({ said }));
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    failed(e);
  }
} else if (command === "feature") {
  // A Feature's data on its record (shared/features.js: a slot, or a group by its id or name) changed by --change, its
  // JSON; the user's for any record its Feature lets them, an agent's as its Feature's writers say. Anyone but the
  // record's owner changing it may be told to that owner, as the Feature says: a slot's agent, or the user, of a group
  // an agent changed. Prints the Feature's data after it. With --action, one of its hub side's actions
  // (hub/features.js) run for the record instead, its input JSON on stdin, printing what it did.
  const f = flags(args);
  const [name, ref = me().slot] = f.rest;
  if (!name || !ref) fail("coord feature <name> <repo@group | group> --change <json> | --action <action>", 2);
  // A Feature's data on the record `at` names changed by `by` (an agent's slot, or null for the user), told as the
  // Feature says when anyone but its record's owner changed it: its data after.
  const changed = async (feature, change, by, at = ref) => told(feature, change, by, (await import("./records.js")).changeFeature(at, feature, change, by));
  // What follows a Feature's change made (changeFeature's answer): told, and its hub side's `changed` run.
  const told = async (feature, change, by, { before, after, key, owner, changed: done }) => {
    const { featureOf, recordsOf, STORE } = await import("../shared/features.js");
    if (!done) return after;
    const records = recordsOf(featureOf(feature));
    const to = records === "slots" ? (by === owner ? null : key) : by ? "user" : null;
    const said = to && featureOf(feature).tell?.(change, before, after, { key, record: hubLog().state()[STORE[records]][key], by });
    if (said) await attempt("send", { from: by ? me() : { name: "coordinator" }, to, message: said });
    const heard = (await import("../hub/features.js")).changedOf(feature);
    if (heard) await heard(key, change, before, after, { state: hubLog().state(), by, change: (feature, change, at = ref) => changed(feature, change, by, at), send: (to, message) => attempt("send", { from: by ? me() : { name: "the user" }, to, message }), message: (to, message) => sendWaking({ from: by ? me() : { name: "the user" }, to, message }) });
    // As it is once its hub side has run, which may have changed it again.
    return hubLog().state()[STORE[records]]?.[key]?.plugins?.[feature] ?? after;
  };
  if (f.action) {
    try {
      const { actionOf, recordsOfHub } = await import("../hub/features.js");
      const action = actionOf(name, f.action);
      if (!action) fail(`There's no action ${f.action} of the Feature ${name}.`, 2);
      const { refusedFor } = await import("../shared/features.js");
      const { key, owner, records } = (await import("./records.js")).recordOf(recordsOfHub(name, f.action), ref);
      const no = refusedFor(action.writers, io().as(), owner, `run ${name}'s ${f.action}`, records);
      if (no) fail(no, 2);
      // What it changes of Features' data (its record's, or another's `at` names) goes the way --change does, as
      // whoever runs it; `bus` runs a bus type as a slot, as that slot's agent would, answering { code, stdout, stderr }.
      const { handle } = await import("../hub/bus.js");
      const ctx = {
        change: (feature, change, at = ref) => changed(feature, change, io().as(), at),
        // Several changes ({ feature, change, at? }), each on a record of its own, made together or none: each checked
        // against State before any is written, with no other process's change between; then each told as one is.
        changes: async (list) => {
          const { changeFeature } = await import("./records.js");
          const made = hubLog().locked(() => {
            for (const c of list) changeFeature(c.at ?? ref, c.feature, c.change, io().as(), { dry: true });
            return list.map((c) => changeFeature(c.at ?? ref, c.feature, c.change, io().as()));
          });
          const out = [];
          for (const [i, c] of list.entries()) out.push(await told(c.feature, c.change, io().as(), made[i]));
          return out;
        },
        send: (to, message) => attempt("send", { from: io().as() ? me() : { name: "the user" }, to, message }),
        message: (to, message) => sendWaking({ from: io().as() ? me() : { name: "the user" }, to, message }),
        bus: (slot, type, body) => handle(slot, type, body, (a, env, input) => runHere(a, { as: env.COORD_AS_SLOT, input, methods: io().methods }), undefined, { runbook: true }),
        by: io().as(),
      };
      print(JSON.stringify(await action.run(key, JSON.parse(io().input() || "{}"), ctx), null, 2));
    } catch (e) {
      failed(e);
    }
  } else {
    let change;
    try {
      change = JSON.parse(f.change ?? "{}");
    } catch {
      fail("--change is the change as JSON.", 2);
    }
    try {
      const after = await changed(name, change, io().as());
      const { featureOf, recordsOf } = await import("../shared/features.js");
      const f = featureOf(name);
      const answer = f.answer ? f.answer(after, { state: hubLog().state(), key: (await import("./records.js")).recordOf(recordsOf(f), ref).key, by: io().as(), change }) : after;
      print(typeof answer === "string" ? answer : JSON.stringify(answer, null, 2));
    } catch (e) {
      failed(e);
    }
  }
} else if (command === "slot") {
  const [sub, ...rest] = args;
  const onOwn = ["badge", "take"].includes(sub);
  const f = flags(onOwn ? rest : args);
  const target = (sub === "badge" ? f.slot : onOwn ? f.slot ?? null : f.rest[0]) ?? me().slot;
  if (!target) fail("Name the slot (repo@group): this isn't a slot's worktree.", 2);
  if (sub === "take") {
    io().out((await call("take", { slot: target })) ?? "");
  } else if (sub === "badge") {
    const [name, ...label] = f.rest;
    const r = await call("badge", { from: me(), slot: target, name, label: label.join(" "), tone: f.tone });
    if (!f.json) print(`${target}: ${r.badges.map((b) => `${b.label} (${b.tone})`).join(", ") || "no badges"}`);
    else print(JSON.stringify(r, null, 2));
  } else {
    const r = await call("slot", { slot: target });
    print(JSON.stringify(r, null, 2));
  }
} else if (command === "stats") {
  // This machine's memory and each of its agents', for the hub's throttle: their process ids from hc with no command,
  // since ls --json leaves them out.
  const { stats } = await import("./throttle.js");
  print(JSON.stringify(stats(JSON.parse(execFileSync(HC, [], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })).terminals)));
} else if (command === "status") {
  print(JSON.stringify(await call("status"), null, 2));
} else if (command === "errors") await errors(args);
else if (command === "view" || command === "views") await views(command, args);
else fail(USAGE, command ? 2 : 0);
}

// A command the hub's server answers itself: { code, stdout, stderr }. `as`: the slot an agent's request runs as;
// `methods`: the server's own, called directly.
export async function runHere(argv, { input, as = null, methods }) {
  let stdout = "";
  let stderr = "";
  const run = { out: (t) => (stdout += t), err: (t) => (stderr += t), input: () => input ?? "", as: () => as, methods, argv };
  try {
    await context.run(run, () => main(argv, { hub: true }));
    return { code: 0, stdout, stderr };
  } catch (e) {
    if (e instanceof Exit) return { code: e.exitCode, stdout, stderr };
    logError(e, `coord ${argv.slice(0, 2).join(" ")}`);
    return { code: 1, stdout, stderr: `${stderr}${e?.message ?? e}\n` };
  }
}

// Runs as a process: coord itself (system work only), or the hub's own (hub-run.js, any command).
export async function runProcess(argv, options) {
  PROCESS.argv = argv;
  const crash = (e) => {
    logError(e, source());
    process.stderr.write(`${e?.stack ?? e}\n`);
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  // A reader gone (the hub's server that started this one exited, moving to a new version) leaves no one to answer:
  // the command's work goes on, its output unread.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", (e) => { if (e.code !== "EPIPE") crash(e); });
  try {
    await main(argv, options);
  } catch (e) {
    if (e instanceof Exit) process.exit(e.exitCode);
    crash(e);
  }
}

// Run as a command.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await runProcess(process.argv.slice(2));
