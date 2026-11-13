// coord: the command on every machine, kept current by the hub. Run as a command (by the hub on a machine, by
// the user), it does its work there; on the hub, its server runs the quick ones itself (main), each request's
// output, input and slot its own, and reaches its own server's methods directly. Run by Node, never loaded by the
// mod.

import { connect } from "node:net";
import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "node:util";
import { realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parseSlot, slotName, slotOf, sender, LABEL } from "./shared.js";
import { SOCKET, STATE, codeVersion, serve } from "./server.js";
import { exclusive, waitWhile } from "./lock.js";
import { HC } from "./hc.js";
import * as issues from "./issues.js";
import * as docs from "./docs.js";
import * as repoSettings from "./repo-settings.js";
import { handlersFor } from "./profiles.js";
import { Refusal } from "./refusal.js";

const USAGE = `coord: the hub's commands (for the user and the mod), each machine's local work (for the hub), and an agent's
start. Agents use their bus tool, never coord. In a slot's worktree, a command's slot defaults to that one.

coord ls                       the agents on this machine, by slot
coord send <slot|user> "<message>" [--about <issue>]
                               a message to that slot's agent (repo@track), kept for its next agent when none
                               is running; or to the user, who sees it in Coordinator
coord log [n] [--slot <slot>]  the last n messages on this machine (default 20), or one slot's
coord land [--more] [--title "<t>"] --summary "<one line>" [--built "<what>"] [--challenges "<what was hard>"]
                               land this worktree's work: push it, or open its PR (its description from the
                               summary) and watch it until it merges; that records the slot landed on its issue
                               (--more: a piece of it), and its summary in the repo's history (coord changes)
coord push [--slot <slot>]     push a slot's branch under its own name, on its machine, landing nothing
coord step <name>              on a slot's machine, for the hub: one step of its local work (steps.js; JSON on stdin and stdout)
coord pr --title "<t>" [--body "<b>"] [--base <branch>] [--head <branch>]
                               a PR that's part of the work (a preview, a bootstrap), never a landing: not watched
coord changes <repo> [--before <n>] [--from <commit> [--to <commit>]]   the repo's landings, newest first
coord doc publish <file.html|folder> [--name <name>] [--title "<t>"] [--issue <slug>]
                               an HTML page into the issue (default: this slot's track's), versioned on the hub
coord doc ls [--issue <slug>]  the issue's documents
coord plan <document|url> [--name "<name>"] [--issue <slug>]   record a plan on the issue
coord plan approve <plan> [--issue <slug>]                     the user's approval; its slots are told
coord issue lead <slug> <repo>|none   the repo whose slot leads the issue's others; each started slot is told
coord issue follower <slug> <repo>   a repo brought onto the issue to follow its lead (from its lead's agent: asked of the user)
coord issue follower-answer <slug> <repo> yes|no   the user's answer to the lead's request
coord issue leash <slug> gated|free   gated: its agents ask before building and before landing
coord issue link <slug> "<label>" <url> [--remove]   a link to its work elsewhere (its ticket, a page)
coord issue comment <slug> "<text>"   a comment (the user's are also told to its working slots)
coord issue block|unblock <slug> <other>   it waits until the other has landed
coord issue move <slug> top|up|down        its place among the open issues
coord repos [add <org/repo|url> | rm <repo>]   the hub's list of repos it works with
coord repo <repo>              how it lands here: each setting, and whether it's yours, the repo's, or the default
coord repo set <repo> [--defaults on|off] [--land push|pr] [--pre-land <path>] [--post-land <path>] [--during-land <path>]
                      [--during-every <minutes>] [--clear <setting>]   your own settings for it on this hub
coord paused                   (the bus's paused) a slot's agent stopping as the throttle asked: it closes, and comes back once memory is clear
coord throttle [--json]        the throttles on the hub: the worst level, each machine's, and the agents away and ready to come back
coord stats                    this machine's memory and each of its agents', for the hub's throttle
coord github [set <org> [--login <account>] [--name "<n>"] [--email <e>] [--ssh "<command>"] | set <org> --forget | apply <repo>]
                               which gh account acts for each org, with its commit name, email and SSH (learned from its repos)
coord github accounts | receive <login> | forget <login>   gh's accounts here (fingerprints only); one the hub pipes in, given to gh; one signed out
coord github give [<machine>] | given | orgs-receive   the hub's accounts and orgs given to its machines (one, or all), how
                               that last went, and (on a machine) which account acts for each org, piped in by the hub
coord github sign-in | sign-in-status   gh's browser sign-in here, kept by the server: its one-time code at once, then whether it finished
coord hub token                 a new token for the user's mod to reach this hub's API with (printed once, as JSON with the API's url)
coord hub settings [--set <json>]  the hub's own settings; --set changes some, keeping the rest
coord hub pair                  a code to pair the user's browser with this hub's pages, good once for 10 minutes
coord hub key                   the hub's public SSH key, which the user's mod adds to each machine under the hub
coord machine ls | add <name> <target> | update [<name>] | rm <name>
                               the machines under this hub: added to its herdr-core (their host keys piped in), coord
                               kept there exactly as here
coord git-credential get        git's helper for GitHub: the org's account, from gh (set by receive)
coord secrets [<repo|slot>]    the names in its .env.secrets and secrets.tmpl, each filled, empty or missing (never a value)
coord secrets add <NAME> --slot <slot> [--worktree]   a secret a slot's work needs, added empty to the repo's file here and
                               the slot's worktree on its machine (--worktree: only there), for the user to fill
coord adopt <address> --slot <repo@track> --repo <org/repo> --on <machine>
                               take on a Claude started in a slot's space outside Coordinator: the slot prepared
                               there, and the session to carry on as its agent
coord session <address> --slot <repo@track>
                               the Claude session running in that terminal on this machine, and the slot's
                               worktree here
coord agent [--resume]         start this slot's agent here (what Herdr runs in its tab): its brief, profiles and skills
coord profiles [--repo <repo>] [--combined]   the user's profiles on this hub, or those on for a repo
coord profiles save <name> '<json>' | delete <name>   change the user's own
coord slot prepare <slot> --repo <org/repo> --on <machine>
                               a slot's start handed to a machine agents run on (the mod then opens its space there)
coord skills [add <source> | rm <source> | sync | sync-soon | groups]
                               the hub's skill installs, applied to it and every machine under it: an npx skills
                               source (org/repo) or a plugin (plugin@org/marketplace-repo); groups: what profiles pick from
coord stage <name> ["<text>"]  (the bus's stage) a slot's stage (planning, building, or a word of its own), with what it's doing
coord slot [<slot>]            a slot's record: stage, landing, properties, badges (default: this slot)
coord slot take                the messages kept for this slot, taken (each agent's start begins with them)
coord slot property <name> [<value>] [--link <https url>] [--slot <slot>]   set one (no value clears it)
coord slot badge <name> [<label>] [--tone neutral|info|success|warning|danger] [--slot <slot>]
coord status                   the landings the hub's server is watching
coord issue [<slug>]           an issue (default: this slot's track's); issues live on the hub
coord issue ls [--all]         open and held issues, with each slot's status (--all: closed ones too)
coord issue new <slug> "<title>" [--body "<text>"] [--repos a,b] [--type bug|feature|task|chore]
                               a new issue; its slug is its track, each repo a slot on it
coord issue draft "<what it's about>"   Claude drafts a new issue's track (one not taken here), title and type
coord issue edit <slug> [--title "<t>"] [--body "<text>"] [--repos a,b] [--type <type>]
coord issue close|reopen <slug> [--note "<why>"]   by hand; it closes by itself once every slot has landed
Add --json for JSON.`;
const NAME = "coordinator";
// Present while the mod writes coord's files here (install.js).
const INSTALLING = join(dirname(fileURLToPath(import.meta.url)), ".installing");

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

// A server running this code: the one there is, else one started now in a hidden terminal of herdr-core's. Never
// while the mod is installing (half the files new), and one restart at a time: a call that finds another
// restarting waits for its server.
async function ready() {
  // Only the hub has a server: anywhere else, coord does its local work and nothing more.
  if (!existsSync(issues.HUB)) throw new Error("This machine isn't the hub: Coordinator's server runs only there.");
  await waitWhile(INSTALLING);
  const want = codeVersion();
  const serving = async () => {
    for (let i = 0; i < 50; i++) {
      if ((await request("hello").catch(() => null))?.version === want) return true;
      await sleep(100);
    }
    return false;
  };
  if ((await request("hello").catch(() => null))?.version === want) return;
  mkdirSync(STATE, { recursive: true });
  await exclusive(join(STATE, "restart.lock"), {}, async () => {
    if ((await request("hello").catch(() => null))?.version === want) return;
    await request("stop").catch(() => {});
    try {
      execFileSync(HC, ["rm", NAME], { stdio: "ignore" });
    } catch {}
    const self = fileURLToPath(import.meta.url);
    execFileSync(HC, ["run", "--bg", "--no-parent", "--no-notify", "--name", NAME, "--", process.execPath, self, "serve", [dirname(HC), dirname(process.execPath), process.env.PATH].join(delimiter)], { stdio: "ignore" });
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
      return fail(e.message, typeof e.code === "number" ? e.code : 1);
    }
  }
  await ready().catch((e) => fail(e.message));
  return request(method, params).catch((e) => fail(e.message, e.refusal ?? 1));
}

// A call that may go unanswered (the server can't start): null then, never an exit.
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

// Who's running this: an agent the hub's API knows by its token runs as its slot (COORD_AS_SLOT, set by the API
// alone); else the slot of the worktree it's run in.
function me() {
  if (io().as()) return { slot: io().as(), address: null };
  const s = slotOf(cwd());
  return { slot: s ? slotName(s.repo, s.track) : null, address: io() === PROCESS ? process.env.HC_TERMINAL_ID ?? null : null };
}

// Flags (--name value, --all) out of the arguments, the rest kept in order.
function flags(args) {
  const out = { rest: [] };
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)$/);
    if (!m) out.rest.push(args[i]);
    else if (["all", "json", "remove", "more", "combined", "resume", "worktree", "forget"].includes(m[1])) out[m[1]] = true;
    else out[m[1]] = args[++i] ?? "";
  }
  return out;
}


const split = (text) => (text === undefined ? undefined : text.split(",").map((r) => r.trim()).filter(Boolean));

function printIssue(i, json) {
  if (json) return print(JSON.stringify(i, null, 2));
  const closed = i.closed ? ` (${i.closed.how}${i.closed.note ? `: ${i.closed.note}` : ""})` : "";
  print(`${i.slug}: ${i.title}, ${i.state}${closed} · ${i.type ?? "task"} · ${i.leash ?? "gated"}`);
  if (i.blocked?.length) print(`  waits on ${i.blocked.join(", ")}`);
  for (const l of i.links ?? []) print(`  ${l.label}: ${l.url}`);
  for (const c of i.comments ?? []) print(`  ${c.by}, ${c.at}: ${c.text}`);
  for (const p of i.plans ?? []) print(`  plan "${p.name}": ${p.target}${p.approved ? `, approved${p.approved.version ? ` (version ${p.approved.version})` : ""}` : ", not approved yet"}`);
  for (const s of i.slots) print(`  ${s.slot}: ${s.status}${s.machine ? ` on ${s.machine}` : ""}${s.lead ? ", leads" : ""}${s.landed?.note ? ` (${s.landed.note})` : ""}`);
  for (const r of i.follower_requests ?? []) print(`  ${r.by} asks to bring ${r.repo} on, following it`);
  if (!i.slots.length) print("  no repos yet");
  print(`\n${i.body.trim() || "(no description)"}`);
}

async function issue(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const [slug, title] = f.rest;
  try {
    if (sub === "ls") {
      const g = flags(args);
      const found = issues.list({ all: Boolean(g.all) });
      if (g.json) return print(JSON.stringify(found, null, 2));
      for (const i of found) print(`${i.slug}\t${i.state}\t${i.title}\t${i.slots.map((s) => `${s.repo}: ${s.status}`).join(", ")}`);
    } else if (sub === "link") {
      printIssue(issues.link(slug, { label: title, url: f.rest[2] ?? f.url, by: me().slot ?? "the user", remove: Boolean(f.remove) }), f.json);
    } else if (sub === "comment") {
      const by = me().slot ?? "the user";
      const issue = issues.comment(slug, { text: f.rest.slice(1).join(" "), by });
      if (!me().slot)
        for (const x of issue.slots.filter((x) => x.status === "working"))
          await attempt("send", { from: { name: "the user" }, to: x.slot, about: slug, message: `Comment on ${slug}: ${f.rest.slice(1).join(" ")}` });
      printIssue(issue, f.json);
    } else if (sub === "block") printIssue(issues.block(slug, title), f.json);
    else if (sub === "unblock") printIssue(issues.unblock(slug, title), f.json);
    else if (sub === "move") printIssue(issues.move(slug, title), f.json);
    else if (sub === "follower" || sub === "follower-answer") {
      // A repo to follow the issue's lead: asked by the lead's agent (kept for the user), or added by the user at
      // once (follower), or the user's answer to the lead's request (follower-answer <slug> <repo> yes|no).
      const repo = f.rest[1];
      const asker = me().slot;
      let i;
      if (sub === "follower" && asker) {
        i = issues.requestFollower(slug, repo, asker);
        await attempt("send", { from: me(), to: "user", about: slug, message: `${asker} asks to bring ${repo} onto ${slug} as its follower: answer in Coordinator's Issues.` });
      } else {
        const yes = sub === "follower" || f.rest[2] === "yes";
        i = issues.addFollower(slug, repo, { yes });
        const lead = `${i.lead}@${slug}`;
        if (i.lead) await attempt("send", { from: { name: "the user" }, to: lead, about: slug, message: yes ? `${repo}@${slug} follows you now: it starts on your machine; give it its task with message.` : `The user declined bringing ${repo} onto ${slug}.` });
      }
      printIssue(i, f.json);
    } else if (sub === "lead") {
      // The lead, or none; each started slot is told what changed.
      const i = issues.setLead(slug, title === "none" || !title ? null : title);
      for (const s of i.slots.filter((s) => s.status === "working"))
        await attempt("send", { from: { name: "the user" }, to: s.slot, about: slug, message: issues.leadBrief(slug, s.repo) || `No one leads ${slug} now: work with its other slots as peers.` });
      printIssue(i, f.json);
    } else if (sub === "leash") {
      printIssue(issues.setLeash(slug, title), f.json);
    } else if (sub === "draft") {
      const d = (await import("./draft.js")).draft(f.rest.join(" "));
      if (f.json) return print(JSON.stringify(d, null, 2));
      print(`${d.track}\t${d.type}\t${d.title}`);
    } else if (sub === "new") printIssue(issues.create({ slug, title, body: f.body ?? "", repos: split(f.repos) ?? [], type: f.type ?? "task" }), f.json);
    else if (sub === "edit") printIssue(issues.update(slug, { title: f.title, body: f.body, repos: split(f.repos), type: f.type }), f.json);
    else if (sub === "close") printIssue(issues.close(slug, { note: f.note ?? null }), f.json);
    else if (sub === "reopen") printIssue(issues.reopen(slug), f.json);
    else {
      const g = flags(args);
      const named = g.rest[0] ?? slotOf(cwd())?.track;
      if (!named) fail(USAGE, 2);
      printIssue(issues.show(named), g.json);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
}

// One run of coord: its command and arguments.
export async function main(argv) {
const [command, ...args] = argv;
if (command === "issue") await issue(args);
else if (command === "serve") serve(args[0]);
else if (command === "ls") for (const a of await call("ls")) print(`${a.slot}\t${a.address}\t${a.status}`);
else if (command === "send") {
  const f = flags(args);
  const [to, ...words] = f.rest;
  if (!to || !words.length) fail(USAGE, 2);
  const m = await call("send", { from: me(), to, message: words.join(" "), about: f.about ?? null });
  if (f.json) print(JSON.stringify(m, null, 2));
  else print(m.state === "delivered" ? `Sent to ${to} (${m.address}).` : m.state === "queued" ? `${to} has no agent running: kept for its next one.` : `Sent to the user.`);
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
  const p = { more: Boolean(f.more), title: f.title ?? null, summary: f.summary ?? null, built: f.built ?? null, challenges: f.challenges ?? null };
  const here = slotOf(cwd());
  // On the hub: as the slot the API names (an agent's land on the bus), or this worktree's.
  if (!existsSync(issues.HUB)) fail("Landing is the hub's: agents land with land on the bus.", 3);
  // Landed here, in this process of its own (never in the hub's server, which a long landing would hold up); the
  // server is asked only for quick things: the agents there are, and messages to send.
  const { Landings, fileStore } = await import("./land.js");
  const { changes } = await import("./changes.js");
  const told = [];
  const agents = (await attempt("ls")) ?? [];
  const landings = new Landings(fileStore(join(STATE, "state.json")), {
    hc: (...a) => execFileSync(HC, a, { stdio: "ignore" }),
    tell: (to, message) => told.push(attempt("send", { from: { name: "coordinator" }, to, message })),
    addressOf: (slot) => agents.find((a) => a.slot === slot)?.address ?? null,
    history: changes(),
  });
  const asked = io().as() ? { ...p, slot: io().as() } : { ...p, cwd: cwd() };
  let r;
  try {
    r = landings.land(asked);
  } catch (e) {
    if (e instanceof Exit) throw e;
    // A refusal carries what the slot's profiles tell it then.
    const s = asked.slot ? parseSlot(asked.slot) : slotOf(asked.cwd);
    await Promise.all(told);
    fail(`${e.message}${e instanceof Refusal && s ? handlersFor(slotName(s.repo, s.track), "land_refused") : ""}`, typeof e.code === "number" ? e.code : 1);
  }
  await Promise.all(told);
  if (r.method === "push") print(`Landed ${r.slot} at ${r.commit}; the main checkout was ${r.checkout}.${r.issue ? ` ${r.issue}` : ""}${r.then ? `\n\n${r.then}` : ""}`);
  else print(`Opened ${r.url} for ${r.slot}. You'll get a message here when it merges or closes.`);
} else if (command === "landings" && args[0] === "watch") {
  // One look at every open landing PR and stuck checkout, in a process of its own, one at a time (the hub's
  // server starts it each minute; one still running when the next is due lets it go).
  const { Landings, fileStore } = await import("./land.js");
  const { changes } = await import("./changes.js");
  const { exclusive } = await import("./lock.js");
  const told = [];
  await exclusive(join(STATE, "watch.lock"), { stale: 30 * 60_000 }, async () => {
    const agents = (await attempt("ls")) ?? [];
    new Landings(fileStore(join(STATE, "state.json")), {
      hc: (...a) => execFileSync(HC, a, { stdio: "ignore" }),
      tell: (to, message) => told.push(attempt("send", { from: { name: "coordinator" }, to, message })),
      addressOf: (slot) => agents.find((a) => a.slot === slot)?.address ?? null,
      history: changes(),
    }).watch();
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
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "doc") {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const slug = f.issue ?? slotOf(cwd())?.track;
  if (!slug) fail("Name the issue (--issue <slug>): this isn't a slot's worktree.", 2);
  try {
    if (sub === "publish") {
      let path = resolve(f.rest[0] ?? "");
      let tmp = null;
      // A page on the slot's own machine (an agent's doc with a path): read there, published here.
      if (f["from-slot"]) {
        const { stepsOn, machineOf } = await import("./steps.js");
        const { mkdtempSync, writeFileSync: write, mkdirSync: mkdir } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const tree = stepsOn(machineOf(f["from-slot"])).readTree({ name: f["from-slot"], path: f.rest[0] });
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
        r = docs.publish({ slug, name: f.name ?? docs.docName(path), path, title: f.title, by: me().slot ?? "the user" });
      } finally {
        if (tmp) (await import("node:fs")).rmSync(tmp, { recursive: true, force: true });
      }
      print(f.json ? JSON.stringify(r, null, 2) : `Published ${r.name} on ${slug}, version ${r.version}. The user opens it from the issue.`);
    } else if (sub === "ls") {
      const all = docs.list(slug);
      if (f.json) print(JSON.stringify(all, null, 2));
      else for (const d of all) print(`${d.name}\tversion ${d.versions.at(-1)?.n}\t${d.title}\t${d.folder}`);
    } else if (sub === "files") print(JSON.stringify(docs.files(slug, f.rest[0], f.version ? Number(f.version) : undefined), null, 2));
    else fail(USAGE, 2);
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "plan") {
  const approving = args[0] === "approve";
  const f = flags(approving ? args.slice(1) : args);
  const slug = f.issue ?? slotOf(cwd())?.track;
  if (!slug || !f.rest[0]) fail(USAGE, 2);
  try {
    if (approving) {
      const { plan, tell } = docs.approvePlan({ slug, plan: f.rest[0] });
      if (tell) await attempt("send", { from: { name: "the user" }, to: tell, about: slug, message: `${plan.by === tell ? "Your" : "The"} plan "${plan.name}" on ${slug} is approved${plan.approved.version ? ` (version ${plan.approved.version})` : ""}: build it.${handlersFor(tell, "plan_approved")}` });
      print(f.json ? JSON.stringify(plan, null, 2) : `Approved ${plan.name} on ${slug}.`);
    } else {
      const issue = docs.recordPlan({ slug, target: f.rest[0], name: f.name ?? "Plan", by: me().slot ?? "the user" });
      print(f.json ? JSON.stringify(issue.plans, null, 2) : `Recorded on ${slug}; the user approves it from the issue.`);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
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
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "paused") {
  await call("paused", { from: me() });
  print("Paused: this agent closes now, and comes back once memory is clear.");
} else if (command === "throttle") {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const r = sub === "admit" ? await call("admit", { slot: f.rest[0], issue: f.issue ?? null, repos: (f.repos ?? "").split(",").filter(Boolean), on: f.on ?? null })
    : sub === "done" ? await call("throttleDone", { slot: f.rest[0] })
    : await call("throttle");
  print(JSON.stringify(r, null, 2));
} else if (command === "push" || command === "pr") {
  // The slot's branch pushed, or a work PR opened, on the slot's machine; a work PR recorded on the slot here.
  const { pushSlot, workPr } = await import("./land.js");
  const f = flags(args);
  const here = slotOf(cwd());
  const slot = io().as() || f.slot || (here && slotName(here.repo, here.track));
  if (!slot) fail(`Name the slot (--slot repo@track), or run coord ${command} in its worktree.`, 2);
  try {
    if (command === "push") {
      const r = pushSlot(slot);
      print(`Pushed ${r.branch} at ${r.commit}.`);
    } else {
      const r = workPr(slot, { title: f.title, body: f.body, base: f.base, head: f.head });
      print(`${r.url}: a work PR, not a landing; it isn't watched.`);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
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
  if (!slot) fail("coord agent runs in a slot's worktree, ~/.herdr/worktrees/<repo>/<track>.", 2);
  // The launch file the hub left for it (start.js): its messages are given once, then cleared from the file.
  const start = await import("./start.js");
  const handed = start.readLaunch(STATE, slot.repo, slot.track);
  // Its terminal marked as Coordinator's, with the stage the hub keeps for it: herdr-core here, no server.
  if (process.env.HC_TERMINAL_ID) {
    const stage = handed?.stage ?? { name: "", text: "" };
    try {
      execFileSync(HC, ["label", process.env.HC_TERMINAL_ID, `${LABEL.stage}=${stage.name}`, `${LABEL.stageText}=${stage.text}`, `${LABEL.slot}=${slotName(slot.repo, slot.track)}`], { stdio: "ignore" });
    } catch {}
  }
  // Every start and resume is prepared by the hub first, which leaves it.
  if (!handed) fail(`The hub hasn't prepared ${slotName(slot.repo, slot.track)} here: start or resume it from Coordinator.`, 3);
  const first = handed.first ?? "";
  if (first) start.receive(STATE, slotName(slot.repo, slot.track), JSON.stringify({ ...handed, first: "" }));
  const { launch } = await import("./launch.js");
  const f = flags(args);
  process.exit(launch({ slot, cwd: cwd(), state: STATE, resume: f.session || Boolean(f.resume), first, handed }));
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
      print(f.json ? JSON.stringify(r) : `Set ${org}.`);
    } else if (sub === "accounts") {
      const r = accounts.signedIn();
      print(f.json ? JSON.stringify(r) : r.accounts.map((a) => `${a.login}${a.active ? " (active)" : ""}${r.received.includes(a.login) ? ", from the app" : ""}`).join("\n") || "No accounts.");
    } else if (sub === "sign-in") {
      const r = await call("githubSignIn", {});
      print(f.json ? JSON.stringify(r) : `Paste ${r.code} at ${r.url}, then approve.`);
    } else if (sub === "sign-in-status") {
      const r = await call("githubSignInStatus", {});
      print(f.json ? JSON.stringify(r) : r ? `${r.state}${r.login ? `: ${r.login}` : ""}${r.error ? `: ${r.error}` : ""}` : "No sign-in started.");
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
      const r = accounts.giveAll(names, machines.coordOn, dev);
      print(f.json ? JSON.stringify(r) : Object.entries(r).map(([m, x]) => `${m}: ${x.error ?? Object.entries(x.accounts).map(([l, a]) => `${l} ${a.state}`).join(", ")}`).join("\n") || "No machines to give to.");
    } else if (sub === "given") {
      print(JSON.stringify(accounts.givenOut()));
    } else if (sub === "forget") {
      const r = accounts.forget(org);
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
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "hub" && args[0] === "token") {
  // A new token for the user's mod to reach this hub's API with, printed once; the one before stops working.
  const api = await import("./api.js");
  try {
    const r = api.newToken();
    await call("listenApi", {});
    print(JSON.stringify(r));
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "hub" && args[0] === "settings") {
  // The hub's own settings, from its State; --set <json> changes some (a null takes one out), keeping the rest.
  const { hubSettings, setHubSettings } = await import("./hub-settings.js");
  const f = flags(args.slice(1));
  try {
    print(JSON.stringify(f.set ? setHubSettings(JSON.parse(f.set)) : hubSettings()));
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "hub" && args[0] === "pair") {
  // A code to pair the user's browser with this hub's pages (its documents), good once for 10 minutes; the one
  // before stops working.
  const pages = await import("./pages.js");
  try {
    // --unless-paired: no code when a browser is paired already (opening a document needs none then).
    print(JSON.stringify(args.includes("--unless-paired") ? (pages.anyPaired() ? { paired: true } : pages.newCode()) : pages.newCode()));
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "repos") {
  const repos = await import("./repo-list.js");
  const f = flags(args);
  const [sub, name] = f.rest;
  try {
    const r = sub === "add" ? repos.add(name) : sub === "rm" ? repos.remove(name) : { repos: repos.list() };
    print(f.json ? JSON.stringify(r, null, 2) : sub ? JSON.stringify(r) : r.repos.join("\n") || "No repos yet.");
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "hub" && args[0] === "key") {
  const { hubKey } = await import("./machines.js");
  const key = hubKey();
  print(args.includes("--json") ? JSON.stringify({ key }) : key);
} else if (command === "machine") {
  // The machines under this hub (machines.js).
  const machines = await import("./machines.js");
  const f = flags(args);
  const [sub, name, target] = f.rest;
  try {
    let r;
    if (sub === "add") {
      if (!name || !target) fail(USAGE, 2);
      r = machines.add(name, target, io().input());
      // The hub's GitHub accounts go with it, so its agents can clone, push and open PRs from the start.
      const { giveAll } = await import("./accounts.js");
      const dev = (await import("./hub-settings.js")).hubSettings().development ?? "~/Development";
      try {
        r = { ...r, github: giveAll([name], machines.coordOn, dev)[name] };
      } catch (e) {
        r = { ...r, github: { error: e.message } };
      }
    } else if (sub === "update") r = name ? { [name]: machines.update(name) } : machines.updateAll();
    else if (sub === "rm") r = name ? machines.remove(name) : fail(USAGE, 2);
    else r = { machines: machines.list() };
    print(JSON.stringify(r, null, f.json ? 2 : 0));
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "git-credential") {
  // git's credential helper for GitHub (set by coord github receive): the org's account's token, on output only.
  if (args[0] === "get") {
    const accounts = await import("./accounts.js");
    const dev = (await import("./hub-settings.js")).hubSettings().development ?? "~/Development";
    io().out(accounts.credential(io().input(), dev, cwd()));
  }
} else if (command === "secrets") {
  // A repo's .env.secrets (its main checkout here), or a slot's (its worktree, on the slot's machine): names and
  // states, never a value; values set from the user's app, on input only; a name an agent's work needs, added
  // empty to both and the user told.
  const secrets = await import("./secrets.js");
  const { stepsOn, machineOf } = await import("./steps.js");
  const f = flags(args);
  const [sub, ...rest] = f.rest;
  const here = slotOf(cwd());
  const mine = io().as() || f.slot || (here && slotName(here.repo, here.track)) || null;
  const repoDir = (repo) => repoSettings.checkoutOf(repo).checkout;
  try {
    if (sub === "set") {
      const target = rest[0];
      const values = JSON.parse(io().input() || "{}");
      const v = parseSlot(target) ? stepsOn(machineOf(target)).setSecrets({ name: target, values }) : secrets.set(repoDir(target), values);
      print(f.json ? JSON.stringify(v, null, 2) : "Saved.");
    } else if (sub === "add") {
      const name = rest[0];
      if (!mine) fail("Name the slot (--slot repo@track).", 2);
      const s = parseSlot(mine);
      // The repo's file here (the hub's, which every later start hands on), then the slot's worktree.
      let added = false;
      if (!f.worktree) {
        try {
          added = secrets.add(repoDir(s.repo), name);
        } catch {}
      }
      added = stepsOn(machineOf(mine)).addSecret({ name: mine, secret: name }).added || added;
      if (added) await attempt("send", { from: { slot: mine, address: null }, to: "user", message: `${mine} needs ${name} in its .env.secrets: give it a value (Coordinator, the slot or its repo, Secrets).` });
      print(added ? `Added ${name}; the user was told it needs a value.` : `${name} is there already.`);
    } else {
      const target = sub ?? mine;
      if (!target) fail("Name a repo or a slot (repo@track), or run it in a slot's worktree.", 2);
      const v = parseSlot(target) ? stepsOn(machineOf(target)).secrets({ name: target }) : secrets.view(repoDir(target));
      if (f.json) print(JSON.stringify(v, null, 2));
      else {
        if (!v.ignored) print("git doesn't ignore .env.secrets here, so nothing is written to it.");
        for (const k of v.keys) print(`${k.name}\t${k.state}${k.declared ? "" : "\t(not in secrets.tmpl)"}`);
      }
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "adopt") {
  // On the hub: a Claude started in a slot's space outside Coordinator (terminal <address> on machine --on), taken
  // on. The hub prepares the slot there as for any start and answers the Claude session to carry on, which the mod
  // brings back in the slot's space as its agent, with everything an agent started here gets.
  const f = flags(args);
  const address = f.rest[0];
  if (!address || !f.slot || !f.repo || !f.on) fail("coord adopt <address> --slot <repo@track> --repo <org/repo> --on <machine>", 2);
  if (!parseSlot(f.slot)) fail(`${f.slot} isn't a slot (repo@track).`, 2);
  try {
    const machines = await import("./machines.js");
    const { session, folder } = JSON.parse(machines.coordOn(f.on, ["session", address, "--slot", f.slot], 60));
    const start = await import("./start.js");
    const api = await import("./api.js");
    const first = (await attempt("peek", { slot: f.slot })) ?? "";
    start.prepare({ slot: f.slot, full: f.repo, on: f.on, first, hub: api.reach() });
    if (first) await attempt("take", { slot: f.slot });
    print(JSON.stringify({ slot: f.slot, machine: f.on, session, folder }));
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "session") {
  // On a machine: the Claude session running in terminal <address> here, by Claude's own record of each process
  // (~/.claude/sessions/<pid>.json), the one whose process is in that terminal, and the slot's worktree here, where
  // its agent carries it on: { session, folder }.
  const f = flags(args);
  const address = f.rest[0];
  const slot = parseSlot(f.slot ?? "");
  if (!address || !slot) fail("coord session <address> --slot <repo@track>", 2);
  const folder = join(homedir(), ".herdr", "worktrees", slot.repo, slot.track);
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
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "skills") {
  const skills = await import("./skills.js");
  const [sub, arg] = args.filter((a) => a !== "--json");
  try {
    if (!sub) print(JSON.stringify(skills.view(), null, 2));
    else if (sub === "add") print(JSON.stringify(skills.add(arg), null, 2));
    else if (sub === "rm") print(JSON.stringify(skills.remove(arg), null, 2));
    else if (sub === "sync") await skills.sync();
    else if (sub === "sync-soon") skills.syncSoon();
    else if (sub === "install-here") skills.installHere(JSON.parse(arg));
    else if (sub === "uninstall-here") skills.uninstallHere(JSON.parse(arg));
    else if (sub === "uninstall-everywhere") skills.uninstallEverywhere(JSON.parse(arg));
    else if (sub === "groups") print(JSON.stringify(skills.groups().map((g) => ({ name: g.name, title: g.title, kind: g.kind, skills: g.skills.map((k) => k.name) })), null, 2));
    else fail(USAGE, 2);
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "stage") {
  if (!args[0]) fail(USAGE, 2);
  const r = await call("stage", { from: me(), name: args[0], text: args.slice(1).join(" ") });
  print(`${r.slot} is ${r.stage}${r.text ? `: ${r.text}` : ""}.`);
} else if (command === "slot" && (args[0] === "prepare" || args[0] === "receive")) {
  // prepare (on the hub): a slot's start handed to the machine the user picked. receive (on that machine): its
  // launch file kept, read from stdin.
  const start = await import("./start.js");
  const f = flags(args.slice(1));
  const slot = f.rest[0];
  if (!slot) fail(USAGE, 2);
  try {
    if (args[0] === "receive") print(JSON.stringify(start.receive(STATE, slot, io().input())));
    else {
      if (!f.repo || !f.on) fail("coord slot prepare <slot> --repo <org/repo> --on <machine>", 2);
      const api = await import("./api.js");
      // The messages kept for it go in its launch file, and stop being kept only once the machine has that.
      const first = (await attempt("peek", { slot })) ?? "";
      const r = start.prepare({ slot, full: f.repo, on: f.on, first, hub: api.reach() });
      if (first) await attempt("take", { slot });
      print(JSON.stringify(r, null, 2));
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    fail(e.message, typeof e.code === "number" ? e.code : 1);
  }
} else if (command === "slot") {
  const [sub, ...rest] = args;
  const onOwn = ["property", "badge", "take"].includes(sub);
  const f = flags(onOwn ? rest : args);
  const target = (sub === "property" || sub === "badge" ? f.slot : onOwn ? f.slot ?? null : f.rest[0]) ?? me().slot;
  if (!target) fail("Name the slot (repo@track): this isn't a slot's worktree.", 2);
  if (sub === "take") {
    io().out((await call("take", { slot: target })) ?? "");
  } else if (sub === "property") {
    const [name, ...value] = f.rest;
    const r = await call("property", { from: me(), slot: target, name, value: value.join(" "), link: f.link });
    if (!f.json) print(`${target}: ${r.properties.map((p) => `${p.name}=${p.value}`).join(", ") || "no properties"}`);
    else print(JSON.stringify(r, null, 2));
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
  // This machine's memory and each of its agents', for the hub's throttle.
  const { stats } = await import("./throttle.js");
  print(JSON.stringify(stats(JSON.parse(execFileSync(HC, ["ls", "--json"], { encoding: "utf8" })).terminals)));
} else if (command === "status") {
  print(JSON.stringify(await call("status"), null, 2));
} else fail(USAGE, command ? 2 : 0);
}

// A command the hub's server answers itself: { code, stdout, stderr }. `as`: the slot an agent's request runs as;
// `methods`: the server's own, called directly.
export async function runHere(argv, { input, as = null, methods }) {
  let stdout = "";
  let stderr = "";
  const run = { out: (t) => (stdout += t), err: (t) => (stderr += t), input: () => input ?? "", as: () => as, methods };
  try {
    await context.run(run, () => main(argv));
    return { code: 0, stdout, stderr };
  } catch (e) {
    if (e instanceof Exit) return { code: e.exitCode, stdout, stderr };
    return { code: 1, stdout, stderr: `${stderr}${e?.message ?? e}\n` };
  }
}

// Run as a command.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    if (e instanceof Exit) process.exit(e.exitCode);
    throw e;
  }
}
