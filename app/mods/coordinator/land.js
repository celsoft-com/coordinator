// Landing a slot's work, run by its machine's server: checked, then pushed to
// the default branch or opened as a PR, as the repo's .coordinator/settings.json
// says ("land": "push" | "pr", "pr" when unset). A PR is watched until it merges
// or closes. The slot's stage is a label on its agent's terminal (coord.stage),
// which every Herdr client sees live. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { slotName, slotOf } from "./shared.js";
import { Refusal } from "./refusal.js";
import * as issues from "./issues.js";
import { writeSlot } from "./records.js";

export const STAGE = "coord.stage";

export { Refusal };

function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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

// The repo's settings as its default branch has them: .coordinator/settings.json.
function repoSettings(checkout, base) {
  const text = tryGit(checkout, "show", `origin/${base}:.coordinator/settings.json`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Refusal(`.coordinator/settings.json on origin/${base} isn't valid JSON.`);
  }
}

// The main checkout brought up to the landed default branch, when it sits there with nothing uncommitted.
function fastForward(checkout, base) {
  tryGit(checkout, "fetch", "-q", "origin");
  if (tryGit(checkout, "branch", "--show-current") !== base || tryGit(checkout, "status", "--porcelain")) return false;
  return tryGit(checkout, "merge", "--ff-only", "-q", `origin/${base}`) !== null;
}

export class Landings {
  constructor(store, hc) {
    this.store = store;
    this.hc = hc;
  }

  // The agent's terminal shown its stage and told what happened; it may be gone (closed, resumed elsewhere,
  // removed), which never stops a landing: the slot record keeps what happened.
  stage(address, stage) {
    this.toTerminal("label", address, `${STAGE}=${stage}`);
  }

  tell(address, text) {
    this.toTerminal("send", address, `From coordinator: ${text}`);
  }

  toTerminal(command, address, arg) {
    if (!address) return;
    try {
      this.hc(command, address, arg);
    } catch {}
  }

  // The slot's landing kept on its record; once landed for good, its issue closes if every slot has. Says how it stands.
  record(name, landing) {
    writeSlot(name, { landing: { ...landing, at: new Date().toISOString() } });
    if (landing.state !== "landed" || landing.more) return null;
    try {
      const i = issues.settleLanding(name);
      if (!i) return null;
      return i.state === "closed" ? `${i.slug} is closed: every slot has landed.` : `${i.slug} waits on ${i.slots.filter((s) => s.status !== "landed").map((s) => s.slot).join(", ")}.`;
    } catch (e) {
      return `(the issue wasn't updated: ${e.message})`;
    }
  }

  land({ cwd, address, more = false }) {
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
    const method = repoSettings(checkout, base).land ?? "pr";
    if (method === "push") {
      this.stage(address, "landing");
      try {
        git(cwd, "push", "-q", "origin", `HEAD:refs/heads/${base}`);
      } catch (e) {
        this.stage(address, "");
        throw e;
      }
      const commit = git(cwd, "rev-parse", "--short", "HEAD");
      const current = fastForward(checkout, base);
      this.stage(address, "landed");
      const issue = this.record(name, { method, state: "landed", note: commit, commit, more });
      return { slot: name, method, commit, checkout: current ? "fast-forwarded" : "left as it was", issue };
    }
    if (method !== "pr") throw new Refusal(`.coordinator/settings.json says land "${method}"; it takes "push" or "pr".`);
    git(cwd, "push", "-q", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
    let url = (() => {
      try {
        return run("gh", ["pr", "view", branch, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], cwd) || null;
      } catch {
        return null;
      }
    })();
    url ??= run("gh", ["pr", "create", "--base", base, "--head", branch, "--fill"], cwd).split("\n").pop();
    this.store.landings[name] = { url, address, checkout, base, cwd, more };
    this.store.save();
    this.stage(address, "pr");
    this.record(name, { method, state: "pr", url, more });
    return { slot: name, method, url };
  }

  // One look at every open landing PR; one that fails to settle is tried again next time, never stopping the rest.
  watch() {
    for (const [name, l] of Object.entries(this.store.landings)) {
      try {
        this.settle(name, l);
      } catch (e) {
        console.error(`watching ${name}'s landing: ${e.message}`);
      }
    }
  }

  // A landing PR merged lands its slot; one closed unmerged is let go; one still open waits.
  settle(name, l) {
    let state;
    try {
      state = run("gh", ["pr", "view", l.url, "--json", "state", "-q", ".state"], l.checkout);
    } catch {
      return;
    }
    if (state === "MERGED") {
      const current = fastForward(l.checkout, l.base);
      this.stage(l.address, "landed");
      const issue = this.record(name, { method: "pr", state: "landed", note: l.url, url: l.url, more: l.more });
      this.tell(l.address, `${l.url} merged: ${name} has landed${current ? "" : " (the main checkout wasn't fast-forwarded: it has local changes or isn't on " + l.base + ")"}.${issue ? ` ${issue}` : ""}`);
    } else if (state === "CLOSED") {
      this.stage(l.address, "");
      this.record(name, { method: "pr", state: "closed", url: l.url, more: l.more });
      this.tell(l.address, `${l.url} was closed without merging; ${name} hasn't landed.`);
    } else return;
    delete this.store.landings[name];
    this.store.save();
  }
}
