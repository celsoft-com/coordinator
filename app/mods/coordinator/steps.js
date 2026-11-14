// What a slot's machine does when the hub asks: the local git, gh and file work on the slot's worktree and its
// repo's main checkout there, and nothing else. `here` does it on this machine; `on(machine)` asks that machine
// (each step a `coord step <name>` run there through herdr-core, JSON in on stdin and out on stdout). The hub
// keeps every record. Run by Node on the hub and on each machine, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const TREE_MAX = 20 * 1024 * 1024;
import { parseSlot } from "./shared.js";
import { Refusal } from "./refusal.js";
import { readSlot } from "./records.js";
import { effective } from "./repo-settings.js";
import { coordOn, isSelf } from "./machines.js";
import { runScript } from "./scripts.js";
import { ghEnv } from "./accounts.js";
import * as secrets from "./secrets.js";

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

const expand = (p) => p.replace(/^~(?=$|\/)/, homedir());

export const worktree = (slot) => join(homedir(), ".herdr", "worktrees", slot.repo, slot.track);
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
  // The slot's own branch pushed under its own name, landing nothing (refused for the default branch).
  push({ name }) {
    const cwd = worktree(parseSlot(name));
    const branch = git(cwd, "branch", "--show-current");
    const base = baseOf(dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")));
    if (!branch || branch === base) throw new Refusal(`push sends the slot's own branch, never ${base}: land instead.`, 4);
    git(cwd, "push", "-q", "--force-with-lease", "origin", `HEAD:refs/heads/${branch}`);
    return { branch, commit: git(cwd, "rev-parse", "--short", "HEAD") };
  },
  // A PR that's part of the work (a preview, a bootstrap), never a landing: its head pushed and the PR opened, or
  // the open one kept.
  workPr({ name, head, base, title, body }) {
    const cwd = worktree(parseSlot(name));
    const branch = head ?? git(cwd, "branch", "--show-current");
    const main = baseOf(dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")));
    if (branch === main) throw new Refusal(`A work PR's head is never ${main}.`, 4);
    if (!title?.trim()) throw new Refusal("A work PR needs a title.", 2);
    git(cwd, "push", "-q", "--force-with-lease", "origin", `${branch}:refs/heads/${branch}`);
    let url = null;
    try {
      url = run("gh", ["pr", "view", branch, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], cwd) || null;
    } catch {}
    url ??= run("gh", ["pr", "create", "--base", base ?? main, "--head", branch, "--title", title, "--body", body ?? ""], cwd).split("\n").pop();
    return { url, head: branch, base: base ?? main };
  },
  // The slot's worktree's .env.secrets: each name and its state, never a value.
  secrets: ({ name }) => secrets.view(worktree(parseSlot(name))),
  // Values set in the slot's worktree's .env.secrets ({ NAME: value }, from the hub's input, never an argument).
  setSecrets: ({ name, values }) => secrets.set(worktree(parseSlot(name)), values),
  // A file or folder on this machine (a path in the slot's worktree, or an absolute one), read for the hub to
  // publish: [{ rel, b64 }], at most 20 MB in all.
  readTree({ name, path }) {
    const root = resolve(worktree(parseSlot(name)), path ?? "");
    if (!existsSync(root)) throw new Refusal(`There's nothing at ${path} on this machine.`, 2);
    const out = [];
    let total = 0;
    const add = (file, rel) => {
      const data = readFileSync(file);
      total += data.length;
      if (total > TREE_MAX) throw new Refusal(`${path} is over ${TREE_MAX / 1024 / 1024} MB.`, 2);
      out.push({ rel, b64: data.toString("base64") });
    };
    if (statSync(root).isFile()) add(root, basename(root));
    else {
      const walk = (dir, rel) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (e.name.startsWith(".")) continue;
          if (e.isDirectory()) walk(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
          else if (e.isFile()) add(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name);
        }
      };
      walk(root, "");
    }
    return { kind: statSync(root).isFile() ? "file" : "folder", name: basename(root), files: out };
  },
  // A name added, empty, to the slot's worktree's .env.secrets; says whether it was new.
  addSecret: ({ name, secret }) => ({ added: secrets.add(worktree(parseSlot(name)), secret) }),
  // The slot's worktree for `repo` (org/repo) on `track`, where Herdr's worktree mod puts it, made when it isn't
  // there: a branch that exists is checked out, a new one starts from origin's default branch (fetched now), else
  // HEAD. { folder }, or { missing } when the repo isn't cloned in the development folder here.
  worktree({ repo, track, development }) {
    const checkout = join(expand(development), "repos", repo);
    const folder = worktree({ repo: repo.split("/").pop(), track });
    if (existsSync(folder)) return { folder };
    if (!existsSync(join(checkout, ".git"))) return { missing: true };
    if (tryGit(checkout, "show-ref", "--verify", "--quiet", `refs/heads/${track}`) !== null) git(checkout, "worktree", "add", "-q", folder, track);
    else {
      tryGit(checkout, "fetch", "-q", "origin");
      const base = tryGit(checkout, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD") ?? "HEAD";
      git(checkout, "worktree", "add", "-q", "--no-track", "-b", track, folder, base);
    }
    return { folder };
  },
  // What removing the slot's worktree would lose: { gone }, or its uncommitted files, commits on no remote, commits
  // not landed (not on origin's default branch, else on no remote), its path and its repo's main checkout.
  slotState({ name }) {
    const path = worktree(parseSlot(name));
    if (!existsSync(path)) return { gone: true };
    const count = (...args) => (tryGit(path, ...args) ?? "").split("\n").filter(Boolean).length;
    const base = tryGit(path, "rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD") ? "refs/remotes/origin/HEAD" : "--remotes";
    return {
      path,
      dirty: count("--no-optional-locks", "status", "--porcelain"),
      unpushed: count("log", "--oneline", "HEAD", "--not", "--remotes"),
      unlanded: count("log", "--oneline", "HEAD", "--not", base),
      main: dirname(git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")),
    };
  },
  // A worktree removed from its repo's main checkout (`force`: over uncommitted files), and its branch deleted when
  // `branch` names it.
  removeWorktree({ main, path, force = false, branch = null }) {
    git(main, "worktree", "remove", ...(force ? ["--force"] : []), path);
    if (branch) git(main, "branch", "-D", branch);
    return { removed: path };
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
export const on = (machine) =>
  Object.fromEntries(Object.keys(here).map((step) => [step, (p) => {
    try {
      return JSON.parse(coordOn(machine, ["step", step], 600, JSON.stringify(p)));
    } catch (e) {
      throw new Refusal(`On ${machine}: ${e.message}`, typeof e.code === "number" ? e.code : 1);
    }
  }]));

// Which machine does a slot's git work: the one it was started on (machines.js), else this one.
export const machineOf = (name) => readSlot(name)?.machine ?? null;
export const stepsOn = (machine) => (!machine || isSelf(machine) ? here : on(machine));

