// The Error Watcher: a standing slot, <repo>@error-watch, on the hub's computer, in the repo Mod sync syncs from. Its
// space has one tab of two panes: the slot's Claude agent on top and the Watcher below it (this loop, `coord errors
// watch`, in a terminal of its own, so the user sees both at once). The Watcher reads each machine's errors.log once its stats say it changed, opens one
// issue per new error (by its key; or comments on the open issue already naming it), tells the user of each issue it
// opens, and hands those issues to the agent one at a time, sending it /clear once it says it's done with one (its
// stage `done`). What it handled is State's `errorWatch`; the logs stay the record of every occurrence. Run by Node on the hub, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { hubLog } from "../worker/hub-log.js";
import { liveVersion, versionOf } from "../worker/install-code.js";
import { readErrors } from "../worker/errors.js";
import { errorsChanged } from "../worker/throttle.js";
import { agentMachines, isSelf } from "../worker/machines.js";
import { readSlot } from "../worker/records.js";
import { HC } from "../worker/hc.js";
import * as issues from "../worker/issues.js";
import * as groups from "../worker/groups.js";
import { modSyncOf, issueOf, repoIssuesOf } from "../shared/derive.js";
import { slotName } from "../shared/shared.js";

export const GROUP = "error-watch";
// The stage the agent names once it's done with an error (fixed and landed, or handed on).
export const DONE = "done";
// The label on the Watcher's terminal: its slot.
export const LABEL = "coord.watcher";
// How long the loop waits for State to change before it looks again (the hub's own log has no stats of its own when
// nothing in State changes).
const PERIOD_MS = 60_000;
const BY = "the error watcher";
// Before every line: how far a log is read when all of it is new.
const START = "0";

const state = () => hubLog().state();
const set = (change) => hubLog().append({ type: "errorWatch.set", change });

// Where the Watcher runs: { repo, slot, machine }, or { why } it doesn't.
export function placeOf(s = state(), machines = agentMachines()) {
  if (s.hub?.error_watch === false) return { why: "it's switched off (the hub's error_watch setting)" };
  const sync = modSyncOf(s);
  if (!sync) return { why: "Mod sync doesn't sync from a repo on the hub's list, so it doesn't know Coordinator's repo" };
  const machine = s.hub?.self;
  if (!machine || !machines.includes(machine)) return { why: `the hub's computer${machine ? `, ${machine},` : ""} doesn't run agents: switch it on in Settings, Hub, Machines` };
  const repo = sync.repo.split("/").pop();
  return { repo, machine, slot: slotName(repo, GROUP) };
}

// One machine's lines after `since`, each naming its machine (the mod's, in the hub's own log, name none).
export async function linesOf(machine, since, read = async (m, o) => (await import("../worker/steps.js")).on(m).errors(o)) {
  if (isSelf(machine)) return readErrors({ since }).map((l) => ({ ...l, machine: l.machine ?? (l.place === "mod" ? null : machine) }));
  return (await read(machine, { since })).map((l) => ({ ...l, machine }));
}

// When each machine's log last changed: the hub's own read here, the others' from their stats in State.
export const changedAt = (s, machines) => Object.fromEntries(machines.map((m) => [m, isSelf(m) ? errorsChanged() : s.stats?.[m]?.errors ?? null]));

const where = (l) => `${l.place} on ${l.machine ?? "the user's computer"}`;
const firstLine = (t) => String(t ?? "").split("\n")[0].trim();

// The issue's text for an error: what it said, where and when, its stack, and its key, which later sightings find it by.
function bodyOf(l, before) {
  return [
    `${where(l)} (version ${l.version ?? "unknown"}), in ${l.source}, first seen ${l.at}:`,
    "",
    "```",
    l.stack || l.message,
    "```",
    "",
    `Error key: \`${l.key}\` (every repeat of it has the same key; \`errors\` on the bus reads the logs).`,
    ...(before ? ["", `Seen again after ${before} closed: its fix didn't hold.`] : []),
    "",
    "Tests: a test reproduces the error the way it really runs and fails without the fix; after the fix lands, the error isn't logged again.",
  ].join("\n");
}
const occurrence = (l) => `Logged again: ${where(l)} (version ${l.version ?? "unknown"}), in ${l.source}, at ${l.at}, error key \`${l.key}\`: ${firstLine(l.message)}`;
const titleOf = (l) => {
  const t = `Error in ${l.source}: ${firstLine(l.message)}`;
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
};

// An open issue naming the key in its body or comments, if any.
const naming = (s, key, repo) => repoIssuesOf(s, repo).find((i) => i.state !== "closed" && [i.body, ...(i.comments ?? []).map((c) => c.text)].some((t) => String(t ?? "").includes(key)));

const freeSlug = (s, base, repo) => {
  let slug = base;
  for (let n = 2; s.issues?.[repo]?.[slug]; n++) slug = `${base}-${n}`;
  return slug;
};

// New lines into issues, each key once: a key whose issue is open is a repeat (nothing); one an open issue already
// names gets a comment there; a key whose issue closed, seen again after it closed, and every other new key, get an
// issue of their own, taken on by the Watcher's group and queued for its agent. Says what it did, a line each; each
// issue it opens is added to `opened` ({ id, title }).
export function triage(lines, { repo }, opened = []) {
  const said = [];
  const firsts = new Map();
  for (const l of [...lines].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) if (l.key && !firsts.has(l.key)) firsts.set(l.key, l);
  for (const [key, l] of firsts) {
    const s = state();
    const known = s.errorWatch?.errors?.[key];
    const was = known ? issueOf(s, known.issue) : null;
    if (was && was.state !== "closed") continue;
    if (was && !(l.at > (was.closed?.at ?? ""))) continue;
    const record = (issue) => set({ errors: { ...(state().errorWatch?.errors ?? {}), [key]: { issue, first: l.at, place: l.place, source: l.source, machine: l.machine ?? null } } });
    const on = was ? null : naming(s, key, repo);
    if (on) {
      issues.comment(on.id, { text: occurrence(l), by: BY });
      record(on.id);
      said.push(`${key}: already on ${on.id}, commented there`);
      continue;
    }
    const slug = freeSlug(s, `error-${key}`, repo);
    const id = issues.create({ slug, title: titleOf(l), body: bodyOf(l, was?.slug), repos: [repo], type: "bug", priority: 2 }).id;
    issues.setLeash(id, "free");
    record(id);
    opened.push({ id, title: titleOf(l) });
    set({ queue: [...(state().errorWatch?.queue ?? []), id] });
    said.push(`${key}: opened ${id}${was ? ` (seen again after ${was.id} closed)` : ""}, ${titleOf(l)}`);
  }
  return said;
}

// What the agent is told with each error.
export const taskFor = (slug, title) => `A new error from Coordinator's error logs is yours: ${slug}, ${title}. Its issue has what it said, where and when, its stack and its key.

- Bring your branch up to date with the default branch first: your last fix landed from it.
- Fix its cause here, with a test that fails without the fix, and land it; or, when another slot's change caused it and that slot is still at work, hand it on: message that slot and comment on the issue.
- Once you're done either way, set your stage to \`${DONE}\` (stage, name ${DONE}) and end your turn: the error watcher clears your conversation (/clear) and hands you the next error.`;

// Whether an agent is between turns (idle, or done with its last turn): only then is it cleared or handed an error.
const resting = (status) => status === "idle" || status === "done";

// /clear typed into the agent's terminal while it rests; false when it doesn't. herdr-core's --if knows idle but not
// done, so a done agent's status is read first and /clear sent to it plainly. Sent as the hub, never from this
// terminal, so herdr-core types it as it is.
export function clear(address) {
  const env = { ...process.env, HC_TERMINAL_ID: "" };
  let status = null;
  try {
    const t = JSON.parse(execFileSync(HC, ["get", address, "--json"], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }));
    status = t.status?.state ?? t.status ?? null;
  } catch {}
  if (!resting(status)) return false;
  try {
    execFileSync(HC, ["send", ...(status === "idle" ? ["--if", "idle"] : []), address, "/clear"], { stdio: "ignore", env });
    return true;
  } catch {
    return false;
  }
}

// The agent's current error seen through, then the next one handed to it: once it's done with one (its stage `done`
// named after it was handed, or the issue gone) its conversation is cleared; with no current error and one queued, the
// issue becomes the slot's and it's given the task: a running agent as a message, else a fresh agent started with it.
// Says what it did, or what it waits for.
export async function handOff({ slot }, { send, start, clear: clearIt = clear }) {
  const s = state();
  const w = s.errorWatch ?? {};
  const agent = s.agents?.[slot] ?? null;
  if (w.current) {
    const stage = readSlot(slot).stage;
    const gone = !issueOf(s, w.current);
    if (!gone && !(stage?.name === DONE && stage.at > (w.handed ?? ""))) return [`${slot} works on ${w.current}`];
    if (agent && !clearIt(agent.address)) return [`${slot} is done with ${w.current}; clearing it once its turn ends`];
    set({ current: null, handed: null });
    const said = [`${slot} is done with ${w.current}${agent ? ", its conversation cleared" : ""}`];
    return [...said, ...(await handOff({ slot }, { send, start, clear: clearIt }))];
  }
  const queue = (w.queue ?? []).filter((slug) => {
    const i = issueOf(s, slug);
    return i && i.state !== "closed";
  });
  if (JSON.stringify(queue) !== JSON.stringify(w.queue ?? [])) set({ queue });
  if (!queue.length) return [];
  const [next, ...rest] = queue;
  if (agent && !resting(agent.status)) return [`${next} waits for ${slot} to finish its turn`];
  const task = taskFor(next, issueOf(s, next).title);
  issues.workOn(slot, next);
  if (agent) await send({ from: { name: "coordinator" }, to: slot, about: next, message: task });
  else await start(next, task, slot);
  set({ current: next, handed: new Date().toISOString(), queue: rest });
  return [`${next} handed to ${slot}${agent ? "" : ", started fresh"}${rest.length ? `; ${rest.length} more waiting` : ""}`];
}

// The Watcher kept in its slot's agent's tab, a pane below Claude: once for each agent terminal State names (an agent
// started after the Watcher opens in a tab of its own), so a pane the user moves afterwards stays where they put it.
// `joined`: the agent terminal last joined (in memory, the loop's).
export async function keepBelow({ slot, machine }, joined, join = async (...a) => (await import("./work.js")).joinWatcher(...a)) {
  const agent = state().agents?.[slot]?.address ?? null;
  if (!agent || joined.agent === agent) return;
  joined.agent = agent;
  await join({ slot, machine }, agent, LABEL);
}

// The machines' new lines read and triaged, then the agent handed what's next. `seen`: when each machine's log was
// last read (in memory, the loop's), so a log is read only after it changed; a machine never read before starts at its
// newest line, since what it logged before the Watcher came isn't new, and one with no log yet from its first line.
// The Watcher moved below the agent first (keepBelow). Says what it did.
export async function pass(place, { seen = {}, joined = {}, send, start, clear: clearIt, read } = {}) {
  await keepBelow(place, joined);
  const said = [];
  const s = state();
  const machines = [...new Set([place.machine, ...agentMachines()])];
  const at = changedAt(s, machines);
  const since = { ...(s.errorWatch?.since ?? {}) };
  const lines = [];
  for (const m of machines) {
    // A machine with no log yet: everything it logs from now on is new.
    if (!at[m] && !(m in since)) since[m] = START;
    if (!at[m] || at[m] === seen[m]) continue;
    try {
      const got = await linesOf(m, since[m] ?? null, read);
      seen[m] = at[m];
      const newest = got.reduce((n, l) => (l.at > n ? l.at : n), since[m] ?? "");
      if (m in since) lines.push(...got);
      else said.push(`${m}: watching its log from ${newest || "now"}`);
      since[m] = newest || since[m] || START;
    } catch (e) {
      said.push(`${m}: couldn't read its log: ${firstLine(e.message)}`);
    }
  }
  if (JSON.stringify(since) !== JSON.stringify(s.errorWatch?.since ?? {})) set({ since });
  const opened = [];
  said.push(...triage(lines, place, opened));
  // The user told of each new issue: their bell, and the console's read.
  if (opened.length) await send({ from: { name: "coordinator" }, to: "user", message: `The error watcher opened ${opened.length === 1 ? "an issue" : `${opened.length} issues`} for new errors, handed to ${place.slot} to fix: ${opened.map((o) => `${o.id} (${o.title})`).join("; ")}.` });
  said.push(...(await handOff(place, { send, start, clear: clearIt })));
  return said;
}

// The Watcher's group and slot made, and recorded in State, so the mod lists it below the Console. Says the place.
export function ready(place) {
  const s = state();
  if (!s.groups?.[GROUP]) groups.create({ name: GROUP, id: GROUP, repos: [place.repo] });
  else if (!s.groups[GROUP].repos.includes(place.repo)) groups.addRepo(GROUP, place.repo, { branch: GROUP });
  if (state().errorWatch?.slot !== place.slot) set({ slot: place.slot });
  return place;
}

// The loop in the Watcher's pane: a pass whenever State changes (a machine's log, its agent's stage or status) or a
// minute goes by, each step printed; `once`, a single pass. It runs only on the current code: once newer code is
// current (`fresh`), or the hub's log holds an Event only newer code knows, it stops, and the hub's server opens it
// again on that code (server.js watcherKeeper).
export async function watch({ once = false, print, send, start, report, fresh = () => liveVersion() === versionOf() }) {
  const seen = {};
  const joined = {};
  let last = null;
  // What the last pass said, so a line that still holds (the agent still at work) isn't printed again.
  let shown = new Set();
  const NEWER = "Newer code is current: the watcher stops here, and the hub opens it again on that code.";
  for (;;) {
    if (!fresh()) return print(NEWER);
    try {
      const place = placeOf();
      if (place.why) {
        if (place.why !== last) print(`Not watching: ${place.why}.`);
        last = place.why;
      } else {
        if (last !== "watching") print(`Watching Coordinator's error logs for ${place.slot}.`);
        last = "watching";
        try {
          ready(place);
          const said = await pass(place, { seen, joined, send, start });
          for (const line of said) if (!shown.has(line)) print(line);
          shown = new Set(said);
        } catch (e) {
          if (e.unknown) throw e;
          report(e);
          print(`The pass failed: ${firstLine(e.message)}`);
        }
      }
      if (once) return;
      await hubLog().wait(state().seq, PERIOD_MS);
    } catch (e) {
      if (e.unknown) return print(NEWER);
      throw e;
    }
  }
}
