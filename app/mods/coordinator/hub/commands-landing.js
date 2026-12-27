// The hub's commands on landings, a slot's branch pushed, and what has landed (coord.js main).

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATE, isHub } from "../worker/folders.js";
import { leftBeside, roleOf } from "../shared/feature-runbook.js";
import { ordinal, parseSlot, slotName, slotOf } from "../shared/shared.js";
import { HC } from "../worker/hc.js";
import { hubLog } from "../worker/hub-log.js";
import { live } from "../worker/install-code.js";
import { exclusive } from "../worker/lock.js";
import { handlersFor } from "../worker/profiles.js";
import { Refusal } from "../worker/refusal.js";
import { Exit, USAGE, cwd, fail, failed, flags, io, print } from "../worker/run.js";
import { attempt, call } from "../worker/server-link.js";
import { BEHIND } from "../worker/steps.js";
import { PRIVATE } from "../worker/private-names.js";
import { changes as history } from "./changes.js";
import { rescue } from "./checkout.js";
import { giveCatchUp } from "./feature-pr-update.js";
import { Landings, logStore, pushSlot, readyWorkPr, workPr } from "./land.js";
import { admit, kept, say, sendWaking } from "./sending.js";
import { dueStart, wakeFor } from "./work.js";

// A Waiting slot's landing, its Turn come: started on the hub in a process of its own, as that slot.
const startTurn = (slot) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "land", "--queued"], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: slot, HC_TERMINAL_ID: "" } }).unref();

// A Stuck Checkout handed to a slot (hub/checkout.js), started on the hub in a process of its own.
const rescueCheckout = (key) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "landings", "rescue", key], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();

// The hub's landings, as a process of its own works them (a landing, the minute's watch, a lead closing a follower):
// its messages kept in `told`, to wait on before it exits. `more`: options of its own.
export async function landingsHere(more = {}) {
  const told = [];
  const agents = (await attempt("ls")) ?? [];
  const landings = new Landings(logStore(), {
    hc: (...a) => execFileSync(HC(), a, { stdio: "ignore" }),
    tell: (to, message) => told.push(say(to, message)),
    addressOf: (slot) => agents.find((a) => a.slot === slot)?.address ?? null,
    history: history(),
    startTurn,
    rescue: rescueCheckout,
    catchUp: (slot, l, how, says) => giveCatchUp(hubLog().state(), slot, l, how, says),
    wake: (to, message) => sendWaking({ from: { name: "coordinator" }, to, message }).catch((e) => {
      throw e instanceof Exit ? new Refusal(`The message to ${to} wasn't sent.`) : e;
    }),
    reads: (slot) => {
      const state = hubLog().state();
      return slot in (state.agents ?? {}) || Boolean(wakeFor(slot, state));
    },
    ...more,
  });
  return { landings, told };
}

async function land(args) {
  const f = flags(args);
  // land update <slot>: the user's Update of its landing PR; land ready <slot>: their Mark ready of it; land --queued: a Waiting slot's landing, its Turn come,
  // started by the hub; land withdraw [<slot>] [--all]: landings taken out of their Landing Queues; land settle
  // [--issue <id>]: a slot's landing recorded on its issue (its Runbook's settle Step).
  const sub = ["update", "ready", "withdraw", "settle"].includes(f.rest[0]) ? f.rest[0] : null;
  if (sub === "update" && io().as()) fail("Only the user updates a landing PR.", 2);
  if (sub === "ready" && io().as()) fail("Only the user marks a landing PR ready.", 2);
  const p = { more: Boolean(f.more), title: f.title ?? null, summary: f.summary ?? null, built: f.built ?? null, challenges: f.challenges ?? null, issue: f.issue ?? null };
  // On the hub: as the slot the API names (an agent's land on the bus), or this worktree's.
  if (!isHub()) fail("Landing is the hub's: agents land with land on the bus.", 3);
  // Landed here, in this process of its own (never in the hub's server, which a long landing would hold up); the
  // server is asked only for quick things: the agents there are, and messages to send.
  const { landings, told } = await landingsHere();
  if (sub === "update") {
    if (!parseSlot(f.rest[1] ?? "")) fail(USAGE, 2);
    let r;
    try {
      r = await landings.update(f.rest[1]);
    } catch (e) {
      failed(e);
    }
    await Promise.all(told);
    if (f.json) print(JSON.stringify(r, null, 2));
    else print(r.conflict ? `${r.url} conflicts with its base: its agent has the ${r.catch_up} as a task, and it will need review again.` : `Updated ${r.url} with its base.`);
  } else if (sub === "ready") {
    if (!parseSlot(f.rest[1] ?? "")) fail(USAGE, 2);
    let r;
    try {
      r = await landings.ready(f.rest[1]);
    } catch (e) {
      failed(e);
    }
    print(f.json ? JSON.stringify(r, null, 2) : `Marked ${r.url} ready for review.`);
  } else if (sub === "settle") {
    const slot = io().as();
    if (!slot) fail("A slot settles its own landing, from its Runbook's settle Step.", 2);
    let r;
    try {
      r = landings.settleIssue(slot, f.issue ?? undefined);
    } catch (e) {
      failed(e);
    }
    await Promise.all(told);
    // A one-off follower whose Runbook holds more stays for it (coord slot finish), so its lead isn't told it closes.
    const s = hubLog().state();
    const more = roleOf(s, slot) === "follower" ? leftBeside(s, slot, "settle") : [];
    print(`${r}${more.length ? ` It stays open for what its Runbook still holds: ${more.join(", ")}.` : ""}`);
  } else if (sub === "withdraw") {
    let r;
    try {
      r = landings.withdrawFor(io().as() ?? null, { slot: f.rest[1] ?? null, all: Boolean(f.all) });
    } catch (e) {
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
      // One refused for a private name is recorded already (land.js).
      if (e.code !== BEHIND && e.code !== PRIVATE) landings.record(slot, { method: "push", state: "refused", note: e.message });
    }
    told.push(say(slot, said));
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
}

// On the hub, from a landing or the minute watcher: a Stuck Checkout handed to a slot (hub/checkout.js), one at a time.
async function handOut(args) {
  if (io().as()) fail("Only the hub hands a stuck checkout to a slot.", 2);
  if (!args[1]) fail("coord landings rescue <key>", 2);
  mkdirSync(STATE(), { recursive: true });
  await exclusive(join(STATE(), "rescue.lock"), { stale: 15 * 60_000 }, async () => {
    print(JSON.stringify(await rescue(args[1], { kept: kept(), admit, say })));
  }, async () => {});
}

// One look at every open landing PR and stuck checkout, in a process of its own, one at a time (the hub's
// server starts it each minute; one still running when the next is due lets it go).
async function watch() {
  await exclusive(join(STATE(), "watch.lock"), { stale: 30 * 60_000 }, async () => {
    const { landings, told } = await landingsHere({ running: (slot) => slot in (hubLog().state().agents ?? {}) || Boolean(dueStart(slot)?.how) });
    await landings.watch();
    await Promise.all(told);
  }, async () => {});
}

// The slot's branch pushed, or a work PR opened, on the slot's machine; a work PR recorded on the slot here.
async function push(args, command) {
  const f = flags(args);
  const here = slotOf(cwd());
  const slot = io().as() || f.slot || (here && slotName(here.repo, here.group));
  if (!slot) fail(`Name the slot (--slot repo@group), or run coord ${command} in its worktree.`, 2);
  try {
    if (command === "push") {
      const r = await pushSlot(slot);
      print(`Pushed ${r.branch} at ${r.commit}.`);
    } else if (f.ready) {
      const r = await readyWorkPr(slot, { head: f.head });
      print(`${r.url}: a work PR, marked ready for review.`);
    } else {
      const r = await workPr(slot, { title: f.title, body: f.body, base: f.base, head: f.head, draft: Boolean(f.draft) });
      print(`${r.url}: a work PR, ${r.draft ? "a draft" : "ready for review"}${r.kept ? ", already open and kept as it is" : ""}; not a landing, and it isn't watched.`);
    }
  } catch (e) {
    failed(e);
  }
}

async function changes(args) {
  const f = flags(args);
  if (!f.rest[0]) fail(USAGE, 2);
  const found = await call("changes", { repo: f.rest[0], before: f.before ? Number(f.before) : undefined, from: f.from, to: f.to });
  if (f.json) print(JSON.stringify(found, null, 2));
  else for (const c of found) print(`#${c.n} ${c.at.slice(0, 10)} ${c.slot} ${c.commit ?? ""} ${c.title}\n   ${c.summary}${c.built ? `\n   built: ${c.built}` : ""}${c.challenges ? `\n   challenges: ${c.challenges}` : ""}`);
}

async function landings(args) {
  if (args[0] === "rescue") return handOut(args);
  if (args[0] === "watch") return watch();
  fail(USAGE, 2);
}

export default { land, landings, push, pr: push, changes };
