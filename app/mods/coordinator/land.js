// Landing a slot's work, run by the hub's server, the git work on the slot's machine: checked, then pushed to
// the default branch or opened as a PR, as the repo's .coordinator/settings.json
// says ("land": "push" | "pr", "pr" when unset). A PR is watched until it merges
// or closes. The slot's stage is a label on its agent's terminal (coord.stage),
// which every Herdr client sees live. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { slotName, slotOf, parseSlot, LABEL } from "./shared.js";
import { Refusal } from "./refusal.js";
import * as issues from "./issues.js";
import { readSlot, writeSlot } from "./records.js";
import { effective, own } from "./repo-settings.js";
import { coordOn, isSelf } from "./machines.js";
import { runScript } from "./scripts.js";
import { handlersFor } from "./profiles.js";
import { ghEnv } from "./accounts.js";

const STAGE = LABEL.stage;


// gh acts as the repo's own account (accounts.js); git as its config says.
function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: cmd === "gh" ? ghEnv(cwd) : process.env }).trim();
  } catch (e) {
    throw new Refusal(`${cmd} ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

const git = (cwd, ...args) => run("git", args, cwd);
const tryGit = (cwd, ...args) => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};


// The main checkout brought up to the landed default branch, when it sits there with nothing uncommitted.
// The main checkout brought up to the landed default branch: null when it is, else why it can't be (it isn't on
// that branch, it has uncommitted changes, or git refuses the fast-forward).
function fastForward(checkout, base) {
  tryGit(checkout, "fetch", "-q", "origin");
  const on = tryGit(checkout, "branch", "--show-current");
  if (on !== base) return `it's on ${on || "no branch"}, not ${base}`;
  if (tryGit(checkout, "status", "--porcelain")) return "it has uncommitted changes";
  return tryGit(checkout, "merge", "--ff-only", "-q", `origin/${base}`) === null ? `git won't fast-forward it to origin/${base}` : null;
}

// A landing's git work, on the machine its slot's worktree is on (`here`), or asked of that machine by the hub
// (`on(machine)`, each step a `coord landing <step>` run there with JSON in and out). The hub keeps everything
// else: the record, the issue, the Change Summary, the PR it watches.
const worktree = (slot) => join(homedir(), ".herdr", "worktrees", slot.repo, slot.track);
const baseOf = (checkout) => (tryGit(checkout, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");

export const here = {
  // Checked, the Before landing script run, then pushed to the default branch or opened as a PR. `mine`: the
  // user's own settings for the repo, from the hub.
  work({ name, cwd, more = false, title = null, summary = null, built = null, challenges = null, mine }) {
    const slot = parseSlot(name);
    cwd ??= worktree(slot);
    if (!existsSync(cwd)) throw new Refusal(`${name} has no worktree here (${cwd}).`);
    const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const branch = git(cwd, "branch", "--show-current");
    if (branch !== slot.track) throw new Refusal(`This worktree is on ${branch || "no branch"}, not ${slot.track}.`);
    if (git(cwd, "status", "--porcelain")) throw new Refusal("There are uncommitted changes: commit or discard them, then land.");
    git(cwd, "fetch", "-q", "origin");
    const base = baseOf(checkout);
    if (git(cwd, "rev-list", "--count", `origin/${base}..HEAD`) === "0") throw new Refusal(`Nothing to land: no commits ahead of origin/${base}.`);
    if (tryGit(cwd, "merge-base", "--is-ancestor", `origin/${base}`, "HEAD") === null)
      throw new Refusal(`origin/${base} has moved on: rebase onto it, check your work again, then land.`);
    const settings = mine === undefined ? effective(slot.repo, checkout, base) : effective(slot.repo, checkout, base, mine);
    if (settings.pre_land) {
      const r = runScript({ path: settings.pre_land, root: checkout, cwd, slot: name, phase: "before" });
      if (!r.ok) throw new Refusal(`Before landing (${settings.pre_land}) failed, so nothing was pushed:\n${r.output}`);
    }
    const out = { method: settings.land, checkout, base, cwd, title: title ?? git(cwd, "log", "-1", "--format=%s"), post_land: settings.post_land ?? null };
    if (settings.land === "push") {
      git(cwd, "push", "-q", "origin", `HEAD:refs/heads/${base}`);
      return { ...out, commit: git(cwd, "rev-parse", "--short", "HEAD") };
    }
    git(cwd, "push", "-q", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
    let url = (() => {
      try {
        return run("gh", ["pr", "view", branch, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], cwd) || null;
      } catch {
        return null;
      }
    })();
    // Its description from the summary when there is one, else from its commits.
    const body = summary ? [summary, built && `**Built:** ${built}`, challenges && `**Challenges:** ${challenges}`].filter(Boolean).join("\n\n") : null;
    url ??= run("gh", ["pr", "create", "--base", base, "--head", branch, ...(body ? ["--title", out.title, "--body", body] : ["--fill"])], cwd).split("\n").pop();
    return { ...out, url };
  },
  // The main checkout brought up to the landed default branch: null when it is, else why it can't be.
  fastForward: ({ checkout, base }) => fastForward(checkout, base),
  script: (p) => runScript(p),
  // The landing PR as gh sees it, or null when gh can't say.
  pr({ url, checkout }) {
    try {
      return JSON.parse(run("gh", ["pr", "view", url, "--json", "state,reviews,comments,statusCheckRollup,mergeable,mergeCommit,title"], checkout));
    } catch {
      return null;
    }
  },
  // The repo's settings that apply there, for watching a PR (null when they can't be read).
  settings({ repo, checkout, base, mine }) {
    try {
      return effective(repo, checkout, base, mine);
    } catch {
      return null;
    }
  },
};

// The same steps, asked of `machine` by the hub. A refusal there is a refusal here.
export const on = (machine) => {
  const ask = (step, p) => {
    try {
      return JSON.parse(coordOn(machine, ["landing", step], 600, JSON.stringify(p)));
    } catch (e) {
      throw new Refusal(`On ${machine}: ${e.message}`);
    }
  };
  return { work: (p) => ask("work", p), fastForward: (p) => ask("fastForward", p), script: (p) => ask("script", p), pr: (p) => ask("pr", p), settings: (p) => ask("settings", p) };
};

// Which machine does a slot's git work: the one it was started on (machines.js), else this one.
const machineOf = (name) => readSlot(name)?.machine ?? null;
const steps = (machine) => (!machine || isSelf(machine) ? here : on(machine));

// store: the landings being watched, kept across restarts; hc: herdr-core's command; tell(slot, text): a message
// to a slot's agent (kept for its next one when none runs); addressOf(slot): its agent's terminal, or null;
// stepsFor(machine): where a slot's git work is done.
export class Landings {
  constructor(store, { hc, tell, addressOf, history = null, stepsFor = steps }) {
    this.store = store;
    this.store.stuck ??= {};
    this.hc = hc;
    this.tellSlot = tell;
    this.addressOf = addressOf;
    this.history = history;
    this.stepsFor = stepsFor;
  }

  // A main checkout left behind after a landing: kept to retry each minute, the user told once it's stuck and
  // again once it's current.
  keepCurrent(machine, checkout, base, name) {
    const key = machine ? `${machine}:${checkout}` : checkout;
    const why = this.stepsFor(machine).fastForward({ checkout, base });
    const where = machine ? ` on ${machine}` : "";
    if (!why) {
      if (this.store.stuck[key]) {
        delete this.store.stuck[key];
        this.store.save();
        this.tell("user", `${checkout}${where} is current again with origin/${base}.`);
      }
      return true;
    }
    if (!this.store.stuck[key]) {
      this.store.stuck[key] = { machine, checkout, base, why, since: new Date().toISOString(), slot: name };
      this.store.save();
      this.tell("user", `${checkout}${where} couldn't be brought up to origin/${base} after ${name} landed: ${why}. It's retried each minute.`);
    }
    return false;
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
    const r = this.stepsFor(machine).script({ path: postLand, root: checkout, cwd: checkout, slot: name, phase: "after" });
    if (r.ok) return;
    const said = `After landing (${postLand}) failed for ${name}; the work stays landed:\n${r.output}`;
    this.tell(name, said);
    this.tell("user", said);
  }

  // The slot's landing kept on its record; once landed for good, its issue closes if every slot has. Says how it stands.
  record(name, landing) {
    writeSlot(name, { landing: { ...landing, at: new Date().toISOString() } });
    if (landing.state !== "landed" || landing.more) return null;
    try {
      const i = issues.settleLanding(name);
      if (!i) return null;
      // With a lead: its followers are told when it lands, and it's told as each of them does.
      for (const n of issues.landingNews(i, name)) this.tell(n.to, n.message);
      if (i.state === "closed") for (const ready of issues.readied(i.slug)) this.tell("user", `${ready} is ready: everything it waited on has landed, ${i.slug} last.`);
      return i.state === "closed" ? `${i.slug} is closed: every slot has landed.` : `${i.slug} waits on ${i.slots.filter((s) => s.status !== "landed").map((s) => s.slot).join(", ")}.`;
    } catch (e) {
      return `(the issue wasn't updated: ${e.message})`;
    }
  }

  // A slot's work landed, the git work on the slot's machine: `slot` (repo@track), or `cwd` (its worktree, here).
  land({ slot: given = null, cwd = null, more = false, title = null, summary = null, built = null, challenges = null }) {
    const slot = given ? parseSlot(given) : slotOf(cwd);
    if (!slot) throw new Refusal("Run coord land in a slot's worktree, ~/.herdr/worktrees/<repo>/<track>.");
    const name = slotName(slot.repo, slot.track);
    const machine = machineOf(name);
    const steps_ = this.stepsFor(machine);
    const mine = own(slot.repo);
    this.stage(name, "landing");
    let w;
    try {
      w = steps_.work({ name, cwd: machine && !isSelf(machine) ? null : cwd, more, title, summary, built, challenges, mine });
    } catch (e) {
      this.stage(name, "");
      throw e;
    }
    if (w.method === "push") {
      const current = this.keepCurrent(machine, w.checkout, w.base, name);
      const change = this.remember(slot.repo, { slot: name, issue: slot.track, method: "push", title: w.title, summary, built, challenges, commit: w.commit, link: null });
      this.stage(name, "landed");
      const issue = this.record(name, { method: "push", state: "landed", note: w.commit, commit: w.commit, more });
      this.after(machine, name, w.post_land, w.checkout);
      return { slot: name, method: "push", commit: w.commit, checkout: current ? "fast-forwarded" : "left as it was", issue, change, then: more ? "" : handlersFor(name, "landed").trim() };
    }
    this.store.landings[name] = { url: w.url, machine, checkout: w.checkout, base: w.base, cwd: w.cwd, more, told: {}, repo: slot.repo, summary: summary ? { title, summary, built, challenges } : null };
    this.store.save();
    this.stage(name, "pr");
    this.record(name, { method: "pr", state: "pr", url: w.url, more });
    return { slot: name, method: "pr", url: w.url };
  }

  // One look at every open landing PR (one that fails to settle is tried again next time, never stopping the
  // rest), and every stuck checkout retried.
  watch() {
    for (const [key, s] of Object.entries(this.store.stuck)) {
      try {
        this.keepCurrent(s.machine ?? null, s.checkout ?? key, s.base, s.slot);
      } catch {}
    }
    for (const [name, l] of Object.entries(this.store.landings)) {
      try {
        this.settle(name, l);
      } catch (e) {
        console.error(`watching ${name}'s landing: ${e.message}`);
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
    const repo = l.repo ?? name.split("@")[0];
    const settings = at.settings({ repo, checkout: l.checkout, base: l.base, mine: own(repo) }) ?? { post_land: null, during_land: null, during_every: 2 };
    if (pr.state === "MERGED") {
      const current = this.keepCurrent(machine, l.checkout, l.base, name);
      if (l.summary) this.remember(l.repo ?? name.split("@")[0], { slot: name, issue: name.split("@")[1], method: "pr", ...l.summary, title: l.summary.title ?? pr.title, commit: pr.mergeCommit?.oid?.slice(0, 7) ?? null, link: l.url });
      this.stage(name, "landed");
      const issue = this.record(name, { method: "pr", state: "landed", note: l.url, url: l.url, more: l.more });
      this.tell(name, `${l.url} merged: ${name} has landed${current ? "" : " (the main checkout wasn't fast-forwarded: it has local changes or isn't on " + l.base + ")"}.${issue ? ` ${issue}` : ""}${l.more ? "" : handlersFor(name, "landed")}`);
      this.after(machine, name, settings.post_land, l.checkout);
    } else if (pr.state === "CLOSED") {
      this.stage(name, "");
      this.record(name, { method: "pr", state: "closed", url: l.url, more: l.more });
      this.tell(name, `${l.url} was closed without merging; ${name} hasn't landed.`);
    } else {
      const { told, said } = feedback(l, pr);
      if (said.length) this.tell(name, `${said.join("\n\n")}${handlersFor(name, "pr_feedback")}`);
      let next = said.length ? { ...l, told } : l;
      // During landing: every so many minutes while the PR is open, in the main checkout; its last run kept.
      if (settings.during_land && Date.now() - Date.parse(l.during?.at ?? 0) >= settings.during_every * 60_000) {
        const r = at.script({ path: settings.during_land, root: l.checkout, cwd: l.checkout, slot: name, phase: "during" });
        next = { ...next, during: { at: new Date().toISOString(), ok: r.ok, output: r.output } };
      }
      if (next !== l) {
        this.store.landings[name] = next;
        this.store.save();
      }
      return;
    }
    delete this.store.landings[name];
    this.store.save();
  }

}

// What's new on an open landing PR since last told: { told (to keep), said (messages for the slot) }.
export function feedback(l, pr) {
  const told = { reviews: [], comments: [], failed: [], conflict: false, ...(l.told ?? {}) };
  const said = [];
  const who = (x) => x.author?.login ?? "someone";
  const body = (x) => (x.body?.trim() ? `: ${x.body.trim()}` : "");
  for (const r of pr.reviews ?? []) {
    const id = r.id ?? `${who(r)}@${r.submittedAt}`;
    if (told.reviews.includes(id) || r.state === "PENDING") continue;
    told.reviews.push(id);
    said.push(`Review on ${l.url} from ${who(r)}, ${String(r.state).toLowerCase().replace(/_/g, " ")}${body(r)}`);
  }
  for (const c of pr.comments ?? []) {
    const id = c.id ?? `${who(c)}@${c.createdAt}`;
    if (told.comments.includes(id)) continue;
    told.comments.push(id);
    said.push(`Comment on ${l.url} from ${who(c)}${body(c)}`);
  }
  const failed = (pr.statusCheckRollup ?? []).filter((c) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(c.conclusion ?? c.state)).map((c) => c.name ?? c.context ?? "a check");
  const newly = failed.filter((n) => !told.failed.includes(n));
  if (newly.length) said.push(`Checks failed on ${l.url}: ${newly.join(", ")}. Read why with gh run view, fix it, commit, and coord land again.`);
  told.failed = failed;
  const conflict = pr.mergeable === "CONFLICTING";
  if (conflict && !told.conflict) said.push(`${l.url} has conflicts with ${l.base}: rebase onto origin/${l.base}, check your work again, then coord land to update the PR.`);
  told.conflict = conflict;
  return { told, said };
}

// The slot's own branch pushed under its own name, landing nothing (refused for the default branch).
export function pushBranch(cwd) {
  const slot = slotOf(cwd);
  if (!slot) throw new Refusal("Run coord push in a slot's worktree.", 2);
  const branch = git(cwd, "branch", "--show-current");
  const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const base = (tryGit(checkout, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");
  if (!branch || branch === base) throw new Refusal(`coord push pushes the slot's own branch, never ${base}: use coord land.`, 4);
  git(cwd, "push", "-q", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
  return { slot: slotName(slot.repo, slot.track), branch, commit: git(cwd, "rev-parse", "--short", "HEAD") };
}

// A PR that is part of the work (a preview, a bootstrap), never a landing: its head pushed and the PR opened
// (or the open one kept), recorded on the slot, never watched.
export function workPr(cwd, { head, base, title, body }) {
  const slot = slotOf(cwd);
  if (!slot) throw new Refusal("Run coord pr in a slot's worktree.", 2);
  const branch = head ?? git(cwd, "branch", "--show-current");
  const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const main = (tryGit(checkout, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");
  if (branch === main) throw new Refusal(`A work PR's head is never ${main}.`, 4);
  if (!title?.trim()) throw new Refusal("A work PR needs a title.", 2);
  git(cwd, "push", "-q", "--force-with-lease", "origin", `${branch}:refs/heads/${branch}`);
  let url = null;
  try {
    url = run("gh", ["pr", "view", branch, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], cwd) || null;
  } catch {}
  url ??= run("gh", ["pr", "create", "--base", base ?? main, "--head", branch, "--title", title, "--body", body ?? ""], cwd).split("\n").pop();
  const name = slotName(slot.repo, slot.track);
  writeSlot(name, (r) => ({ workPrs: [...(r.workPrs ?? []).filter((p) => p.url !== url), { url, head: branch, base: base ?? main, title, at: new Date().toISOString() }] }));
  return { slot: name, url };
}
