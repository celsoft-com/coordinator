// Landing a slot's work, run by the hub's server, the git work on the slot's machine: checked, then pushed to
// the default branch or opened as a PR, as the repo's .coordinator/settings.json
// says ("land": "push" | "pr", "pr" when unset). A PR is watched until it merges
// or closes. The slot's stage is a label on its agent's terminal (coord.stage),
// which every Herdr client sees live. Run by Node, never loaded by the mod.

import { createHash } from "node:crypto";
import { slotName, slotOf, parseSlot, LABEL } from "../shared/shared.js";
import { Refusal } from "../worker/refusal.js";
import * as issues from "../worker/issues.js";
import * as groups from "../worker/groups.js";
import { readSlot, writeSlot, addWorkPr } from "../worker/records.js";
import { hubLog } from "../worker/hub-log.js";
import { own } from "../worker/repo-settings.js";
import { isSelf } from "../worker/machines.js";
import { handlersFor } from "../worker/profiles.js";
import { machineOf, stepsOn, BEHIND } from "../worker/steps.js";
import { report } from "../worker/errors.js";
import { shownGroupOf, issueOf, workingOn } from "../shared/derive.js";
import { close } from "./work.js";
import { secretFor, landingSecret } from "./feature-scripts.js";

const STAGE = LABEL.stage;


// The landings being watched, the checkouts stuck after one and the push repos' Landing Queues: { landings, stuck,
// queues }, read with get() and changed one entry at a time with put(kind, key, value or undefined); locked(work)
// runs a read and the changes made from it with no other process changing them between. logStore keeps them in the hub's State, each change
// an Event on its log, which every process (a landing, the watcher) shares; memoryStore keeps a plain object
// ({ landings, stuck, save() }).
export function logStore() {
  return {
    get: () => {
      const s = hubLog().state();
      return { landings: s.landings ?? {}, stuck: s.stuck ?? {}, queues: s.queues ?? {} };
    },
    put: (kind, key, value) => hubLog().append({ type: "watch.put", kind, key, value: value === undefined ? null : value }),
    locked: (work) => hubLog().locked(work),
  };
}
export function memoryStore(o) {
  o.landings ??= {};
  o.stuck ??= {};
  o.queues ??= {};
  return {
    get: () => o,
    put: (kind, key, value) => {
      if (value === undefined) delete o[kind][key];
      else o[kind][key] = value;
      o.save?.();
    },
    locked: (work) => work(),
  };
}

// A push repo's landings run one at a time, through its Landing Queue (`queues.<repo>`): the Turn, the one slot whose
// landing may move its default branch now ({ slot, since, step, pid, land }), and the slots Waiting for it, in order
// ({ slot, at, land }). A Turn's step is `landing` (a coord land process, `pid`, lands it) or `rebase` (its agent
// rebases onto what landed before it, once, and lands again). `land` is what the slot lands with.
const REBASE_FOR = 30 * 60_000;
const START_FOR = 2 * 60_000;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// store: the landings being watched, kept across restarts (logStore or memoryStore); hc: herdr-core's command; tell(slot, text): a message
// to a slot's agent (kept for its next one when none runs); addressOf(slot): its agent's terminal, or null;
// stepsFor(machine): where a slot's git work is done; startTurn(slot): a Waiting slot's landing started, its Turn
// come, in a process of its own; rescue(key): a Stuck Checkout handed to a slot, in a process of its own; running(slot): whether its agent runs; closeSlot(slot): a follower done, closed.
export class Landings {
  constructor(store, { hc, tell, addressOf, history = null, stepsFor = stepsOn, startTurn = () => {}, rescue = () => {}, running = null, closeSlot = (name) => close(name, {}) }) {
    this.store = store.put ? store : memoryStore(store);
    this.hc = hc;
    this.tellSlot = tell;
    this.addressOf = addressOf;
    this.history = history;
    this.stepsFor = stepsFor;
    this.startTurn = startTurn;
    this.rescue = rescue;
    this.running = running ?? ((slot) => this.addressOf(slot) !== null);
    this.closeSlot = closeSlot;
  }

  // A one-off follower (a slot of a group with a lead, not the lead, nor a Kept Follower) done once it lands for good:
  // closed completely as Close does (its space's terminals ended, its agent's included, its worktree and landed branch
  // removed, the slot out of State), last, after everything else its landing does. A worktree holding anything more
  // (uncommitted files) is left, saying why, to the user too, since only their Close loses work. A lead and a Kept
  // Follower never close so. Its lead is told (`commit`, the one it landed), since its agent is ended before it can say so.
  done(name, more, commit) {
    if (more || readSlot(name).keep) return;
    const state = hubLog().state();
    const lead = this.leadOf(name);
    if (!lead || lead === name) return;
    const id = readSlot(name).landing?.issue ?? null;
    const issue = id ? issueOf(state, id) : null;
    const landed = `${name} landed${id ? ` ${id}` : ""}${commit ? ` as ${commit}` : ""}${issue ? `; ${id} ${issue.state === "closed" ? "is closed" : "stays open for its other slots"}` : ""}.`;
    let closed;
    try {
      this.closeSlot(name);
      closed = `${name} is closed: a one-off follower is done once it lands.`;
    } catch (e) {
      closed = `${name} wasn't closed: ${e.message}`;
      this.tell("user", `${name} landed, but wasn't closed: ${e.message}`);
    }
    this.tell(lead, `${landed} ${closed}${handlersFor(lead, "follower_landed")}`);
  }

  queue(repo) {
    const q = this.store.get().queues[repo];
    return { turn: q?.turn ?? null, waiting: q?.waiting ?? [] };
  }

  setQueue(repo, q) {
    this.store.put("queues", repo, q.turn || q.waiting.length ? q : undefined);
  }

  // The slot takes its repo's Turn (free, or already its own), or waits for it: null when it holds the Turn, else
  // where it waits ({ place, behind }).
  take(repo, name, land) {
    return this.store.locked(() => {
      const q = this.queue(repo);
      const mine = q.turn?.slot === name || (!q.turn && (!q.waiting.length || q.waiting[0].slot === name));
      if (mine) {
        this.setQueue(repo, { turn: { slot: name, since: new Date().toISOString(), step: "landing", pid: process.pid, land }, waiting: q.waiting.filter((w) => w.slot !== name) });
        return null;
      }
      const at = q.waiting.findIndex((w) => w.slot === name);
      const entry = { slot: name, at: at >= 0 ? q.waiting[at].at : new Date().toISOString(), land };
      const waiting = at >= 0 ? q.waiting.map((w, n) => (n === at ? entry : w)) : [...q.waiting, entry];
      this.setQueue(repo, { ...q, waiting });
      return { place: waiting.findIndex((w) => w.slot === name) + 1, behind: q.turn?.slot ?? waiting[0].slot, free: !q.turn };
    });
  }

  // The slot's Turn given up (when it holds it), and the next Waiting slot's started.
  release(repo, name) {
    this.store.locked(() => {
      const q = this.queue(repo);
      if (q.turn?.slot === name) this.setQueue(repo, { ...q, turn: null });
    });
    this.advance(repo);
  }

  // The slot's landing taken out of its repo's Landing Queue, its branch untouched: out of Waiting, or its Turn given up
  // and the next Waiting slot's started. Refused while its landing runs (a Turn's `landing` whose process is alive),
  // since a push may be under way. Where it was ({ turn: true } or { place }), or null when it wasn't in the queue.
  withdraw(repo, name) {
    const was = this.store.locked(() => {
      const q = this.queue(repo);
      if (q.turn?.slot === name) {
        if (q.turn.step === "landing" && q.turn.pid && alive(q.turn.pid)) throw new Refusal(`${name} is landing in ${repo} now: it can't be taken out of the Landing Queue until that landing ends.`, 3);
        this.setQueue(repo, { ...q, turn: null });
        return { turn: true };
      }
      const at = q.waiting.findIndex((w) => w.slot === name);
      if (at < 0) return null;
      this.setQueue(repo, { ...q, waiting: q.waiting.filter((w) => w.slot !== name) });
      return { place: at + 1 };
    });
    if (was) this.record(name, { method: "push", state: "withdrawn" });
    if (was?.turn) this.advance(repo);
    return was;
  }

  // Landings withdrawn on `as`'s word (a slot, or null for the user): a slot's own, or a follower's of the group it
  // leads, and with `all` every follower's in any Landing Queue (a lead's pause: one landing now is named and left);
  // the user's any slot's. A slot withdrawn by another is told, so it waits for no Turn. [{ slot, repo, turn | place
  // | queued: false | landing }].
  withdrawFor(as, { slot = null, all = false } = {}) {
    if (all && !as) throw new Refusal("all is a lead's, for its followers: name the slot to withdraw.", 2);
    if (all) {
      const queued = Object.values(this.store.get().queues).flatMap((q) => [q.turn?.slot, ...(q.waiting ?? []).map((w) => w.slot)]);
      return queued.filter((s) => s && s !== as && this.leadOf(s) === as).map((s) => this.withdrawOne(as, s, true));
    }
    const name = slot ?? as;
    if (!parseSlot(name ?? "")) throw new Refusal("Name the slot to withdraw, repo@group.", 2);
    if (as && name !== as && this.leadOf(name) !== as) throw new Refusal(`${name} isn't a follower of yours: a slot withdraws its own landing, and a lead its own group's followers'.`, 4);
    return [this.withdrawOne(as, name, false)];
  }

  withdrawOne(as, name, gentle) {
    const { repo } = parseSlot(name);
    let was;
    try {
      was = this.withdraw(repo, name);
    } catch (e) {
      if (gentle && e instanceof Refusal) return { slot: name, repo, landing: e.message };
      throw e;
    }
    if (was && name !== as)
      this.tell(name, `${as ? `${as}, your lead,` : "The user"} took your landing out of ${repo}'s Landing Queue${was.turn ? ", where it held the Turn" : ""}; your branch is as it was. Land again only when ${as ? "your lead" : "the user"} says so.`);
    return { slot: name, repo, ...(was ?? { queued: false }) };
  }

  // With the Turn free, the first Waiting slot takes it and its landing starts.
  advance(repo) {
    const next = this.store.locked(() => {
      const q = this.queue(repo);
      if (q.turn || !q.waiting.length) return null;
      const [head, ...waiting] = q.waiting;
      this.setQueue(repo, { turn: { slot: head.slot, since: new Date().toISOString(), step: "landing", pid: null, land: head.land }, waiting });
      return head.slot;
    });
    if (next) this.startTurn(next);
    return next;
  }

  // The slot holding its repo's Turn, behind what landed before it, keeps it while its agent rebases: the refusal
  // that tells it so. An approved landing stays approved through the rebase (its Turn keeps the approval).
  toRebase(repo, name, base, more, approved) {
    this.store.locked(() => {
      const q = this.queue(repo);
      if (q.turn?.slot === name) this.setQueue(repo, { ...q, turn: { ...q.turn, step: "rebase", since: new Date().toISOString(), pid: null } });
    });
    this.stage(name, "rebase");
    this.record(name, { method: "push", state: "rebase", more });
    const then = approved
      ? "rebase onto it and check your work again. Your landing is approved and stays approved, so land again with land; ask to land again (ask_land) only if your rebase changed the work enough that you want the user to see it."
      : "rebase onto it, check your work again, then land again (or ask to land again, when your issue is gated).";
    return new Refusal(`origin/${base} has moved on: ${then} You hold ${repo}'s Turn, so nothing else lands there meanwhile; it goes to the next slot after ${REBASE_FOR / 60_000} minutes, or if your agent stops.`, BEHIND);
  }

  // A Waiting slot's landing, its Turn come: what it asked to land with, landed now.
  landTurn(name) {
    const slot = parseSlot(name);
    const turn = slot ? this.queue(slot.repo).turn : null;
    if (turn?.slot !== name || turn.step !== "landing") throw new Refusal(`It isn't ${name}'s Turn to land.`, 3);
    return this.land({ ...turn.land, slot: name });
  }

  // Each push repo's Turn kept moving: one whose landing process is gone (or never started), or held to rebase past
  // REBASE_FOR or with no agent running, given up and its slot told; a free Turn with slots Waiting started.
  keepQueues() {
    for (const [repo, q] of Object.entries(this.store.get().queues)) {
      const t = q.turn;
      const age = t ? Date.now() - Date.parse(t.since) : 0;
      if (t?.step === "landing" && (t.pid ? !alive(t.pid) : age > START_FOR)) {
        this.record(t.slot, { method: "push", state: "lost" });
        this.tell(t.slot, `Your landing in ${repo} stopped before it finished, so its Turn went to the next slot. Land again when you're ready.`);
        this.release(repo, t.slot);
      } else if (t?.step === "rebase" && (age > REBASE_FOR || !this.running(t.slot))) {
        this.record(t.slot, { method: "push", state: "lost" });
        this.tell(t.slot, `You held ${repo}'s Turn to rebase ${age > REBASE_FOR ? `for ${REBASE_FOR / 60_000} minutes` : "with no agent running"} without landing, so it went to the next slot. Land again when you're ready; you'll wait your turn.`);
        this.release(repo, t.slot);
      } else if (!t && q.waiting?.length) this.advance(repo);
    }
  }

  // A main checkout left behind after a landing (a Stuck Checkout): kept to retry each minute (outliving the slot that
  // landed), with the group that slot worked in when it has a lead, its reason kept as it now is; until the hub has
  // opened an issue for it, each retry hands it to a slot (rescue, a process of its own: checkout.js); once it's
  // current it's let go, told to no one. Says why it's stuck, else null.
  keepCurrent(machine, checkout, base, name) {
    const key = machine ? `${machine}:${checkout}` : checkout;
    const why = this.stepsFor(machine).fastForward({ checkout, base });
    const stuck = this.store.get().stuck;
    if (!why) {
      if (stuck[key]) this.store.put("stuck", key, undefined);
      return null;
    }
    if (!stuck[key]) this.store.put("stuck", key, { machine, checkout, base, why, since: new Date().toISOString(), slot: name, group: this.ledGroupOf(name) });
    else if (stuck[key].why !== why) this.store.put("stuck", key, { ...stuck[key], why });
    if (!this.store.get().stuck[key]?.issue) this.rescue(key);
    return why;
  }

  // The group a slot works in, as the panel shows it, or null.
  groupOf(name) {
    const state = hubLog().state();
    const s = name ? parseSlot(name) : null;
    return s ? shownGroupOf(state, readSlot(name).group ?? s.group) : null;
  }

  // The group a slot works in when it has a lead, else null.
  ledGroupOf(name) {
    const g = this.groupOf(name);
    return g && hubLog().state().groups?.[g]?.lead ? g : null;
  }

  // The lead of the group a slot works in, or null.
  leadOf(name) {
    const g = this.groupOf(name);
    return g ? hubLog().state().groups?.[g]?.lead ?? null : null;
  }

  // The landing's Change Summary, once its work is on the default branch.
  remember(repo, entry) {
    if (!this.history || !entry.summary) return null;
    return this.history.add(repo, entry);
  }

  // The slot's agent's terminal shows its stage; there may be none (closed, removed), which never stops a
  // landing: the slot record keeps what happened.
  stage(name, stage) {
    const address = this.addressOf(name);
    if (!address) return;
    try {
      this.hc("label", address, `${STAGE}=${stage}`);
    } catch {}
  }

  tell(name, text) {
    try {
      this.tellSlot(name, text);
    } catch {}
  }

  // After landing: once the work is on the default branch, from the main checkout, in it. A failure is told to
  // the slot and the user; the work stays landed.
  after(machine, name, postLand, checkout) {
    if (!postLand) return;
    const r = this.stepsFor(machine).script({ path: postLand, root: checkout, cwd: checkout, slot: name, phase: "after", issue: readSlot(name).landing?.issue ?? readSlot(name).issue ?? null, secret: secretFor(parseSlot(name).repo, postLand) });
    if (r.ok) return;
    const said = `After landing (${postLand}) failed for ${name}; the work stays landed:\n${r.output}`;
    this.tell(name, said);
    this.tell("user", said);
  }

  // The slot's landing kept on its record; once landed for good, its issue closes if every slot has. Says how it stands.
  record(name, landing) {
    const issue = readSlot(name).issue ?? null;
    writeSlot(name, { landing: { ...landing, ...(issue ? { issue } : {}), at: new Date().toISOString() } });
    if (landing.state !== "landed" || landing.more) return null;
    try {
      const i = issues.settleLanding(name, issue);
      if (!i) return null;
      if (i.state === "closed") for (const ready of issues.readied(i.id)) this.tell("user", `${ready} is ready: everything it waited on has landed, ${i.id} last.`);
      if (i.state === "closed") return `${i.id} is closed: ${name} landed it.`;
      const others = workingOn(i).map((x) => x.slot);
      return others.length ? `${i.id} stays open: ${others.join(", ")} still ${others.length > 1 ? "work" : "works"} on it.` : null;
    } catch (e) {
      return `(the issue wasn't updated: ${e.message})`;
    }
  }

  // A slot's Landing Ask: what it would land with, and the commit its branch is at on its machine, kept on its record
  // (replacing one before) until a landing takes it. Asked while holding a rebase Turn, the Turn goes to the next
  // slot, so no one waits on the user.
  ask({ slot: name, more = false, title = null, summary = null, built = null, challenges = null }) {
    if (!parseSlot(name)) throw new Refusal(`${name} isn't a slot (repo@group).`, 2);
    if (!summary?.trim()) throw new Refusal("Say what this landing does (summary).", 2);
    const { commit } = this.stepsFor(machineOf(name)).head({ name });
    const ask = { summary, built, challenges, title, more, commit, at: new Date().toISOString() };
    writeSlot(name, { ask });
    const { repo } = parseSlot(name);
    const t = this.queue(repo).turn;
    const gaveUp = t?.slot === name && t.step === "rebase";
    if (gaveUp) {
      this.record(name, { method: "push", state: "lost" });
      this.release(repo, name);
    }
    this.stage(name, "land_review");
    return { slot: name, ...ask, ...(gaveUp ? { gaveUp: repo } : {}) };
  }

  // A slot's work landed, the git work on the slot's machine: `slot` (repo@group), or `cwd` (its worktree, here).
  // `expect`: the commit the user approved, refused when its branch isn't there; `approved`: how the user approved
  // it ({ from: "coordinator" }, or { words } they said in the agent's session), kept on its Change Summary.
  land({ slot: given = null, cwd = null, more = false, title = null, summary = null, built = null, challenges = null, expect = null, approved = null }) {
    const slot = given ? parseSlot(given) : slotOf(cwd);
    if (!slot) throw new Refusal("Run coord land in a slot's worktree, ~/.herdr/worktrees/<repo>/<group>.");
    const name = slotName(slot.repo, slot.group);
    const machine = machineOf(name);
    const steps_ = this.stepsFor(machine);
    const mine = own(slot.repo);
    const where = machine && !isSelf(machine) ? null : cwd;
    // Landing again after the rebase its Turn asked for: under the approval that landing had.
    const held = this.queue(slot.repo).turn;
    if (!approved && held?.slot === name && held.step === "rebase") approved = held.land?.approved ?? null;
    // A push lands only with its repo's Turn: taken when free, else waited for; behind what landed before it, the
    // slot keeps the Turn while its agent rebases.
    let c;
    try {
      c = steps_.check({ name, cwd: where, mine, expect });
    } catch (e) {
      if (this.queue(slot.repo).turn?.slot === name) this.release(slot.repo, name);
      throw e;
    }
    const queued = c.method === "push";
    if (queued) {
      const waits = this.take(slot.repo, name, { more, title, summary, built, challenges, expect, approved });
      if (waits) {
        if (waits.free) this.advance(slot.repo);
        this.stage(name, "waiting");
        this.record(name, { method: "push", state: "waiting", more });
        return { slot: name, method: "push", waiting: waits.place, behind: waits.behind };
      }
      if (c.behind) throw this.toRebase(slot.repo, name, c.base, more, approved);
    }
    this.stage(name, "landing");
    let w;
    try {
      w = steps_.work({ name, cwd: where, more, title, summary, built, challenges, mine, expect, issue: readSlot(name).issue ?? null, secret: landingSecret(slot.repo, "pre_land") });
    } catch (e) {
      this.stage(name, "");
      // Another landing moved the default branch since the check: the slot keeps its Turn to rebase, as above.
      if (queued && e.code === BEHIND) throw this.toRebase(slot.repo, name, c.base, more, approved);
      if (queued) this.release(slot.repo, name);
      throw e;
    }
    if (readSlot(name).ask) writeSlot(name, { ask: null });
    // The branch it landed, as its worktree is on it now.
    if (w.branch && readSlot(name).branch !== w.branch) writeSlot(name, { branch: w.branch });
    const by = approved ? { approved } : {};
    if (w.method === "push") {
      const stuck = this.keepCurrent(machine, w.checkout, w.base, name);
      const change = this.remember(slot.repo, { slot: name, issue: readSlot(name).issue ?? null, method: "push", title: w.title, summary, built, challenges, commit: w.commit, link: null, ...by });
      this.stage(name, "landed");
      const issue = this.record(name, { method: "push", state: "landed", note: w.commit, commit: w.commit, more });
      this.release(slot.repo, name);
      this.after(machine, name, w.post_land, w.checkout);
      const then = more ? "" : handlersFor(name, "landed").trim();
      this.done(name, more, w.commit);
      return { slot: name, method: "push", commit: w.commit, checkout: stuck ? `left as it was: ${stuck}; it's retried each minute` : "fast-forwarded", issue, change, then };
    }
    // Landing again on the same PR keeps what its slot was told of it, so nothing old is told again.
    const before = this.store.get().landings[name];
    const told = before?.url === w.url ? (before.told ?? {}) : {};
    this.store.put("landings", name, { url: w.url, machine, checkout: w.checkout, base: w.base, cwd: w.cwd, more, told, repo: slot.repo, summary: summary ? { title, summary, built, challenges, ...by } : null });
    this.stage(name, "pr");
    this.record(name, { method: "pr", state: "pr", url: w.url, more });
    return { slot: name, method: "pr", url: w.url };
  }

  // Every Landing Queue kept moving, one look at every open landing PR (one that fails to settle is tried again next
  // time, never stopping the rest), and every stuck checkout retried.
  watch() {
    try {
      this.keepQueues();
    } catch (e) {
      report("keeping the Landing Queues", e);
    }
    const { stuck, landings } = this.store.get();
    for (const [key, s] of Object.entries(stuck)) {
      try {
        this.keepCurrent(s.machine ?? null, s.checkout ?? key, s.base, s.slot);
      } catch {}
    }
    for (const [name, l] of Object.entries(landings)) {
      try {
        this.settle(name, l);
      } catch (e) {
        report(`watching ${name}'s landing`, e);
      }
    }
  }

  // A landing PR merged lands its slot; one closed unmerged is let go; one still open has what's new on it told
  // to its slot: reviews, comments, failed checks, conflicts, each once.
  settle(name, l) {
    const machine = l.machine ?? null;
    const at = this.stepsFor(machine);
    const pr = at.pr({ url: l.url, checkout: l.checkout });
    if (!pr) return;
    // Landed by push since: the PR's work is on its base already, so it's closed as replaced (GitHub never marks
    // rebased commits merged) and let go, never recorded as a landing again.
    const pushed = readSlot(name).landing;
    if (pushed?.method === "push") {
      if (pr.state === "OPEN") at.closePr({ url: l.url, checkout: l.checkout, comment: `Landed by push as ${pushed.commit}, so this PR is closed as replaced.` });
      return this.letGo(name);
    }
    const repo = l.repo ?? name.split("@")[0];
    const settings = at.settings({ repo, checkout: l.checkout, base: l.base, mine: own(repo) }) ?? { post_land: null, during_land: null, during_every: 2 };
    if (pr.state === "MERGED") {
      const stuck = this.keepCurrent(machine, l.checkout, l.base, name);
      if (l.summary) this.remember(l.repo ?? name.split("@")[0], { slot: name, issue: readSlot(name).landing?.issue ?? readSlot(name).issue ?? null, method: "pr", ...l.summary, title: l.summary.title ?? pr.title, commit: pr.mergeCommit?.oid?.slice(0, 7) ?? null, link: l.url });
      this.stage(name, "landed");
      const issue = this.record(name, { method: "pr", state: "landed", note: l.url, url: l.url, more: l.more });
      this.tell(name, `${l.url} merged: ${name} has landed${stuck ? ` (the main checkout wasn't fast-forwarded: ${stuck}; it's retried each minute)` : ""}.${issue ? ` ${issue}` : ""}${l.more ? "" : handlersFor(name, "landed")}`);
      this.after(machine, name, settings.post_land, l.checkout);
      this.done(name, l.more, pr.mergeCommit?.oid?.slice(0, 7) ?? null);
    } else if (pr.state === "CLOSED") {
      this.stage(name, "");
      this.record(name, { method: "pr", state: "closed", url: l.url, more: l.more });
      this.tell(name, `${l.url} was closed without merging; ${name} hasn't landed.`);
    } else {
      const { told, said } = feedback(l, pr);
      let next = said.length ? { ...l, told } : l;
      // Behind its base: shown on the slot for the user's Update, never told.
      const behind = pr.mergeStateStatus === "BEHIND";
      if (Boolean(l.behind) !== behind) next = { ...next, behind };
      // During landing: every so many minutes while the PR is open, in the main checkout; its last run kept.
      if (settings.during_land && Date.now() - Date.parse(l.during?.at ?? 0) >= settings.during_every * 60_000) {
        const r = at.script({ path: settings.during_land, root: l.checkout, cwd: l.checkout, slot: name, phase: "during", issue: readSlot(name).landing?.issue ?? readSlot(name).issue ?? null, secret: secretFor(repo, settings.during_land) });
        next = { ...next, during: { at: new Date().toISOString(), ok: r.ok, output: r.output } };
      }
      // Kept before it's told: a record refused tells nothing, rather than the same again at every watch.
      if (next !== l) this.store.put("landings", name, next);
      if (said.length) this.tell(name, `${said.join("\n\n")}${handlersFor(name, "pr_feedback")}`);
      return;
    }
    this.letGo(name);
  }

  // A settled PR no longer watched; a slot closed while it was leaves the list with it.
  letGo(name) {
    this.store.put("landings", name, undefined);
    if (readSlot(name).closed) groups.dropSlot(name);
  }

  // The user's Update of a slot's open landing PR, behind its base: brought up to date on GitHub's side, or, when
  // it conflicts, its agent asked to rebase and the user told it will need review again.
  update(name) {
    const l = this.store.get().landings[name];
    if (!l) throw new Refusal(`${name} has no landing PR open.`, 3);
    const r = this.stepsFor(l.machine ?? null).updatePr({ url: l.url, checkout: l.checkout });
    if (r.conflict) {
      this.tell(name, `The user asked to update ${l.url} with ${l.base}, and it conflicts: rebase onto origin/${l.base}, check your work again, then land again to update the PR. It will need review again.`);
      return { slot: name, url: l.url, conflict: true };
    }
    this.store.put("landings", name, { ...l, behind: false });
    return { slot: name, url: l.url, updated: true };
  }
}

// What's new on an open landing PR since last told: { told (to keep), said (messages for the slot) }.
export function feedback(l, pr) {
  const told = { reviews: [], comments: {}, failed: [], conflict: false, ...(l.told ?? {}) };
  const said = [];
  const who = (x) => x.author?.login ?? "someone";
  const body = (x) => (x.body?.trim() ? `: ${x.body.trim()}` : "");
  for (const r of pr.reviews ?? []) {
    const id = r.id ?? `${who(r)}@${r.submittedAt}`;
    if (told.reviews.includes(id) || r.state === "PENDING") continue;
    told.reviews.push(id);
    said.push(`Review on ${l.url} from ${who(r)}, ${String(r.state).toLowerCase().replace(/_/g, " ")}${body(r)}`);
  }
  // Each comment told by its id with a hash of its body: told once, and again, as an edit, only when its body changes.
  told.comments = { ...told.comments };
  for (const c of pr.comments ?? []) {
    const id = c.id ?? `${who(c)}@${c.createdAt}`;
    const hash = createHash("sha256").update(c.body?.trim() ?? "").digest("hex").slice(0, 12);
    const was = told.comments[id];
    if (was === hash) continue;
    told.comments[id] = hash;
    said.push(`Comment on ${l.url} from ${who(c)}${was ? ", edited" : ""}${body(c)}`);
  }
  const failed = (pr.statusCheckRollup ?? []).filter((c) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(c.conclusion ?? c.state)).map((c) => c.name ?? c.context ?? "a check");
  const newly = failed.filter((n) => !told.failed.includes(n));
  if (newly.length) said.push(`Checks failed on ${l.url}: ${newly.join(", ")}. Read why with gh run view, fix it, commit, and land again.`);
  told.failed = failed;
  const conflict = pr.mergeable === "CONFLICTING";
  if (conflict && !told.conflict) said.push(`${l.url} has conflicts with ${l.base}: rebase onto origin/${l.base}, check your work again, then land again to update the PR.`);
  told.conflict = conflict;
  return { told, said };
}

// The slot's branch pushed, on its machine.
export const pushSlot = (name, stepsFor = stepsOn) => ({ slot: name, ...stepsFor(machineOf(name)).push({ name }) });

// A work PR opened on the slot's machine, recorded on the slot here, never watched.
export function workPr(name, { head, base, title, body }, stepsFor = stepsOn) {
  const r = stepsFor(machineOf(name)).workPr({ name, head, base, title, body });
  addWorkPr(name, { url: r.url, head: r.head, base: r.base, title });
  return { slot: name, url: r.url };
}
