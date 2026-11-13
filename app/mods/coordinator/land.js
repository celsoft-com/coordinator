// Landing a slot's work, run by its machine's server: checked, then pushed to
// the default branch or opened as a PR, as the repo's .coordinator/settings.json
// says ("land": "push" | "pr", "pr" when unset). A PR is watched until it merges
// or closes. The slot's stage is a label on its agent's terminal (coord.stage),
// which every Herdr client sees live. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { slotName, slotOf, LABEL } from "./shared.js";
import { Refusal } from "./refusal.js";
import * as issues from "./issues.js";
import { writeSlot } from "./records.js";
import { effective } from "./repo-settings.js";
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

// store: the landings being watched, kept across restarts; hc: herdr-core's command; tell(slot, text): a message
// to a slot's agent (kept for its next one when none runs); addressOf(slot): its agent's terminal, or null.
export class Landings {
  constructor(store, { hc, tell, addressOf, history = null }) {
    this.store = store;
    this.store.stuck ??= {};
    this.hc = hc;
    this.tellSlot = tell;
    this.addressOf = addressOf;
    this.history = history;
  }

  // A main checkout left behind after a landing: kept to retry each minute, the user told once it's stuck and
  // again once it's current.
  keepCurrent(checkout, base, name) {
    const why = fastForward(checkout, base);
    if (!why) {
      if (this.store.stuck[checkout]) {
        delete this.store.stuck[checkout];
        this.store.save();
        this.tell("user", `${checkout} is current again with origin/${base}.`);
      }
      return true;
    }
    if (!this.store.stuck[checkout]) {
      this.store.stuck[checkout] = { base, why, since: new Date().toISOString(), slot: name };
      this.store.save();
      this.tell("user", `${checkout} couldn't be brought up to origin/${base} after ${name} landed: ${why}. It's retried each minute.`);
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

  // The slot's landing kept on its record; once landed for good, its issue closes if every slot has. Says how it stands.
  // After landing: once the work is on the default branch, from the main checkout, in it. A failure is told to
  // the slot and the user; the work stays landed.
  after(name, settings, checkout) {
    if (!settings.post_land) return;
    const r = runScript({ path: settings.post_land, root: checkout, cwd: checkout, slot: name, phase: "after" });
    if (r.ok) return;
    const said = `After landing (${settings.post_land}) failed for ${name}; the work stays landed:\n${r.output}`;
    this.tell(name, said);
    this.tell("user", said);
  }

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

  land({ cwd, more = false, title = null, summary = null, built = null, challenges = null }) {
    const slot = slotOf(cwd);
    if (!slot) throw new Refusal("Run coord land in a slot's worktree, ~/.herdr/worktrees/<repo>/<track>.");
    const name = slotName(slot.repo, slot.track);
    const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const branch = git(cwd, "branch", "--show-current");
    if (branch !== slot.track) throw new Refusal(`This worktree is on ${branch || "no branch"}, not ${slot.track}.`);
    if (git(cwd, "status", "--porcelain")) throw new Refusal("There are uncommitted changes: commit or discard them, then land.");
    git(cwd, "fetch", "-q", "origin");
    const base = (tryGit(checkout, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");
    if (git(cwd, "rev-list", "--count", `origin/${base}..HEAD`) === "0") throw new Refusal(`Nothing to land: no commits ahead of origin/${base}.`);
    if (tryGit(cwd, "merge-base", "--is-ancestor", `origin/${base}`, "HEAD") === null)
      throw new Refusal(`origin/${base} has moved on: rebase onto it, check your work again, then land.`);
    const settings = effective(slot.repo, checkout, base);
    const method = settings.land;
    // Before landing: from the main checkout (only landed script code runs), in the slot's worktree.
    if (settings.pre_land) {
      const r = runScript({ path: settings.pre_land, root: checkout, cwd, slot: name, phase: "before" });
      if (!r.ok) throw new Refusal(`Before landing (${settings.pre_land}) failed, so nothing was pushed:\n${r.output}`);
    }
    if (method === "push") {
      this.stage(name, "landing");
      try {
        git(cwd, "push", "-q", "origin", `HEAD:refs/heads/${base}`);
      } catch (e) {
        this.stage(name, "");
        throw e;
      }
      const commit = git(cwd, "rev-parse", "--short", "HEAD");
      const current = this.keepCurrent(checkout, base, name);
      const change = this.remember(slot.repo, { slot: name, issue: slot.track, method, title: title ?? git(cwd, "log", "-1", "--format=%s"), summary, built, challenges, commit, link: null });
      this.stage(name, "landed");
      const issue = this.record(name, { method, state: "landed", note: commit, commit, more });
      this.after(name, settings, checkout);
      return { slot: name, method, commit, checkout: current ? "fast-forwarded" : "left as it was", issue, change, then: more ? "" : handlersFor(name, "landed").trim() };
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
    url ??= run("gh", ["pr", "create", "--base", base, "--head", branch, ...(body ? ["--title", title ?? git(cwd, "log", "-1", "--format=%s"), "--body", body] : ["--fill"])], cwd).split("\n").pop();
    this.store.landings[name] = { url, checkout, base, cwd, more, told: {}, repo: slot.repo, summary: summary ? { title, summary, built, challenges } : null };
    this.store.save();
    this.stage(name, "pr");
    this.record(name, { method, state: "pr", url, more });
    return { slot: name, method, url };
  }

  // One look at every open landing PR (one that fails to settle is tried again next time, never stopping the
  // rest), and every stuck checkout retried.
  watch() {
    for (const [checkout, s] of Object.entries(this.store.stuck)) {
      try {
        this.keepCurrent(checkout, s.base, s.slot);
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
    let pr;
    try {
      pr = JSON.parse(run("gh", ["pr", "view", l.url, "--json", "state,reviews,comments,statusCheckRollup,mergeable,mergeCommit,title"], l.checkout));
    } catch {
      return;
    }
    const settings = (() => {
      try {
        return effective(l.repo ?? name.split("@")[0], l.checkout, l.base);
      } catch {
        return { post_land: null, during_land: null, during_every: 2 };
      }
    })();
    if (pr.state === "MERGED") {
      const current = this.keepCurrent(l.checkout, l.base, name);
      if (l.summary) this.remember(l.repo ?? name.split("@")[0], { slot: name, issue: name.split("@")[1], method: "pr", ...l.summary, title: l.summary.title ?? pr.title, commit: pr.mergeCommit?.oid?.slice(0, 7) ?? null, link: l.url });
      this.stage(name, "landed");
      const issue = this.record(name, { method: "pr", state: "landed", note: l.url, url: l.url, more: l.more });
      this.tell(name, `${l.url} merged: ${name} has landed${current ? "" : " (the main checkout wasn't fast-forwarded: it has local changes or isn't on " + l.base + ")"}.${issue ? ` ${issue}` : ""}${l.more ? "" : handlersFor(name, "landed")}`);
      this.after(name, settings, l.checkout);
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
        const r = runScript({ path: settings.during_land, root: l.checkout, cwd: l.checkout, slot: name, phase: "during" });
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
