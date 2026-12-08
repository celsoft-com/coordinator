// What a slot's machine does when the hub asks: the local git, gh and file work on the slot's worktree and its
// repo's main checkout there, and nothing else. `here` does it on this machine; `on(machine)` asks that machine
// (each step a `coord step <name>` run there through herdr-core, JSON in on stdin and out on stdout). The hub
// keeps every record. Run by Node on the hub and on each machine, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const TREE_MAX = 20 * 1024 * 1024;
import { WORKTREE, parseSlot } from "../shared/shared.js";
import { Refusal } from "./refusal.js";
import { readSlot } from "./records.js";
import { effective } from "./repo-settings.js";
import { coordOn, isSelf } from "./machines.js";
import { runScript } from "./scripts.js";
import { ghEnv } from "./accounts.js";
import * as secrets from "./secrets.js";
import { WORKTREES } from "../shared/checks.js";
import { STATE } from "./issues.js";
import { readErrors } from "./errors.js";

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


// The main checkout brought up to the landed default branch: null when it is, else why it can't be (it isn't on
// that branch, it has uncommitted changes to tracked files, naming them, or git refuses the fast-forward, saying why).
// Untracked files never stop it (Claude Code's own .claude/worktrees/ among them): git refuses by itself, naming
// them, only when the merge would overwrite one.
function fastForward(checkout, base) {
  tryGit(checkout, "fetch", "-q", "origin");
  const on = tryGit(checkout, "branch", "--show-current");
  if (on !== base) return `it's on ${on || "no branch"}, not ${base}`;
  const changed = (tryGit(checkout, "status", "--porcelain", "--untracked-files=no") ?? "").split("\n").filter(Boolean).map((l) => l.replace(/^\s*\S+\s+/, ""));
  if (changed.length) return `it has uncommitted changes (${changed.slice(0, 5).join(", ")}${changed.length > 5 ? `, and ${changed.length - 5} more` : ""})`;
  try {
    git(checkout, "merge", "--ff-only", "-q", `origin/${base}`);
    return null;
  } catch (e) {
    return `git won't fast-forward it to origin/${base}: ${e.message.replace(/^git merge failed: (error: )?/, "").replace(/\s*\n\s*/g, " ")}`;
  }
}

const expand = (p) => p.replace(/^~(?=$|\/)/, homedir());

export const worktree = (slot) => join(homedir(), WORKTREE(slot.repo, slot.group));
const baseOf = (checkout) => (tryGit(checkout, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");

// The code of work's refusal of a push whose branch isn't on top of origin's default branch.
export const BEHIND = 6;

// What landing a slot starts from, refused as it can't land: its worktree, on a branch of its own (never detached, never
// the default branch: the branch it's on is the one landed), nothing uncommitted,
// at the commit asked (`expect`), with commits ahead of origin's default branch (fetched); and its repo's settings.
function ready({ name, cwd, mine, expect }) {
  const slot = parseSlot(name);
  cwd ??= worktree(slot);
  if (!existsSync(cwd)) throw new Refusal(`${name} has no worktree here (${cwd}).`);
  const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const branch = git(cwd, "branch", "--show-current");
  if (!branch) throw new Refusal("This worktree is on no branch (a detached HEAD): switch to a branch of your own, then land.");
  const base = baseOf(checkout);
  if (branch === base) throw new Refusal(`This worktree is on ${base}, the default branch: switch to a branch of your own, then land.`);
  if (git(cwd, "status", "--porcelain")) throw new Refusal("There are uncommitted changes: commit or discard them, then land.");
  if (expect && git(cwd, "rev-parse", "HEAD") !== expect) throw new Refusal(`${name}'s branch has moved since it asked to land (it asked at ${expect.slice(0, 7)}, it's at ${git(cwd, "rev-parse", "--short", "HEAD")}), so nothing was landed: ask again with what's there now.`);
  git(cwd, "fetch", "-q", "origin");
  if (git(cwd, "rev-list", "--count", `origin/${base}..HEAD`) === "0") throw new Refusal(`Nothing to land: no commits ahead of origin/${base}.`);
  const settings = mine === undefined ? effective(slot.repo, checkout, base) : effective(slot.repo, checkout, base, mine);
  return { cwd, checkout, branch, base, settings };
}

export const here = {
  // Checked, the Before landing script run, then pushed to the default branch or opened as a PR. `mine`: the
  // user's own settings for the repo, from the hub; `expect`: the commit the user approved, refused when HEAD isn't it.
  work({ name, cwd, more = false, title = null, summary = null, built = null, challenges = null, mine, expect = null, issue = null }) {
    const { cwd: at, checkout, branch, base, settings } = ready({ name, cwd, mine, expect });
    cwd = at;
    // A push must be on top of the default branch; a PR needn't be, since GitHub says whether it can merge.
    if (settings.land === "push" && tryGit(cwd, "merge-base", "--is-ancestor", `origin/${base}`, "HEAD") === null)
      throw new Refusal(`origin/${base} has moved on: rebase onto it, check your work again, then land.`, BEHIND);
    if (settings.pre_land) {
      const r = runScript({ path: settings.pre_land, root: checkout, cwd, slot: name, phase: "before", issue });
      if (!r.ok) throw new Refusal(`Before landing (${settings.pre_land}) failed, so nothing was pushed:\n${r.output}`);
    }
    const out = { method: settings.land, checkout, base, cwd, title: title ?? git(cwd, "log", "-1", "--format=%s"), post_land: settings.post_land ?? null };
    if (settings.land === "push") {
      git(cwd, "push", "-q", "origin", `HEAD:refs/heads/${base}`);
      return { ...out, branch, commit: git(cwd, "rev-parse", "--short", "HEAD") };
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
    return { ...out, branch, url };
  },
  // The quick part of work, before a push landing waits its turn: { method, base, behind (origin's default branch
  // isn't in HEAD) }, refused as work refuses (its worktree, branch, uncommitted changes, the commit asked, nothing
  // to land).
  check({ name, cwd, mine, expect = null }) {
    const { cwd: at, base, settings } = ready({ name, cwd, mine, expect });
    return { method: settings.land, base, behind: tryGit(at, "merge-base", "--is-ancestor", `origin/${base}`, "HEAD") === null };
  },
  // The commit the slot's branch is at, for its Landing Ask: refused while it has uncommitted changes.
  head({ name }) {
    const cwd = worktree(parseSlot(name));
    if (!existsSync(cwd)) throw new Refusal(`${name} has no worktree here (${cwd}).`);
    if (git(cwd, "status", "--porcelain")) throw new Refusal("There are uncommitted changes: commit or discard them, then ask to land.");
    return { commit: git(cwd, "rev-parse", "HEAD") };
  },
  // The main checkout brought up to the landed default branch: null when it is, else why it can't be.
  fastForward: ({ checkout, base }) => fastForward(checkout, base),
  script: (p) => runScript(p),
  // The landing PR as gh sees it, or null when gh can't say.
  pr({ url, checkout }) {
    try {
      return JSON.parse(run("gh", ["pr", "view", url, "--json", "state,reviews,comments,statusCheckRollup,mergeable,mergeStateStatus,mergeCommit,title"], checkout));
    } catch {
      return null;
    }
  },
  // The landing PR brought up to date with its base on GitHub's side, as the user asked: { updated }, or
  // { conflict } when it can't merge cleanly.
  updatePr({ url, checkout }) {
    try {
      run("gh", ["pr", "update-branch", url], checkout);
      return { updated: true };
    } catch (e) {
      const mergeable = (() => {
        try {
          return JSON.parse(run("gh", ["pr", "view", url, "--json", "mergeable"], checkout)).mergeable;
        } catch {
          return null;
        }
      })();
      if (mergeable === "CONFLICTING") return { conflict: true };
      throw e;
    }
  },
  // A landing PR its slot's push landing replaced, closed with a comment saying so.
  closePr({ url, checkout, comment }) {
    run("gh", ["pr", "close", url, "--comment", comment], checkout);
    return { closed: url };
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
  // The copies of Repo Secrets held here: { repo: fingerprint }, never a value.
  secretsHeld: () => secrets.held(),
  // A repo's secrets from the hub (its env file's text, on input only) kept here.
  secretsReceive: ({ repo, text }) => secrets.receive(repo, text),
  // A repo's copy taken off this machine, or every one (repo null).
  secretsForget: ({ repo = null }) => secrets.forget(repo),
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
  // An issue's document's files, from the hub, kept on this machine for its agents to read: under coordinator's
  // state, at `rel` (repo/issue/name/version), written whole each time. Says where.
  writeTree({ rel, files }) {
    const docs = join(STATE, "docs");
    const into = resolve(docs, rel);
    if (!into.startsWith(`${docs}/`)) throw new Refusal(`${rel} isn't a document's folder.`, 2);
    const staged = `${into}.new`;
    rmSync(staged, { recursive: true, force: true });
    for (const x of files) {
      const to = resolve(staged, x.rel);
      if (!to.startsWith(`${staged}/`)) throw new Refusal(`${x.rel} isn't in the document.`, 2);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, Buffer.from(x.b64, "base64"));
    }
    mkdirSync(staged, { recursive: true });
    rmSync(into, { recursive: true, force: true });
    renameSync(staged, into);
    return { folder: into };
  },
  // Once, as Repo Secrets came in: each .env.secrets left in the main checkouts and linked worktrees of the
  // development folder here, with its values and when it last changed, for the hub to move into its store.
  oldSecrets({ development }) {
    const root = join(expand(development), "repos");
    const out = [];
    const read = (repo, path, kind) => {
      const file = join(path, ".env.secrets");
      if (existsSync(file)) out.push({ repo: repo.split("/")[1], path: file, kind, mtime: statSync(file).mtimeMs, values: Object.fromEntries(secrets.parse(readFileSync(file, "utf8"))) });
    };
    for (const org of existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()) : [])
      for (const name of readdirSync(join(root, org.name), { withFileTypes: true }).filter((d) => d.isDirectory()))
        if (existsSync(join(root, org.name, name.name, ".git"))) read(`${org.name}/${name.name}`, join(root, org.name, name.name), "checkout");
    for (const w of here.worktrees({ development })) read(w.repo, w.path, "worktree");
    return out;
  },
  // Once: the worktrees' old .env.secrets files whose values the hub's store now holds, deleted.
  dropOldSecrets: ({ paths }) => {
    for (const p of paths) if (basename(p) === ".env.secrets") rmSync(p, { force: true });
    return { dropped: paths.length };
  },
  // The slot's worktree for `repo` (org/repo) in `group` (WORKTREE), on `branch`, made when it isn't there, origin
  // fetched first: a branch here is checked out (fast-forwarded when it's behind origin's), else
  // origin's branch, else a new one from origin's default branch, else HEAD. `follow`: origin's branch is the
  // slot's (a move), so a branch here that has diverged from it is refused. { folder }, or { missing } when the repo
  // isn't cloned in the development folder here.
  worktree({ repo, group, branch, development, follow = false }) {
    const checkout = join(expand(development), "repos", repo);
    const folder = worktree({ repo: repo.split("/").pop(), group });
    if (existsSync(folder)) return { folder };
    if (!existsSync(join(checkout, ".git"))) return { missing: true };
    tryGit(checkout, "fetch", "-q", "origin");
    const theirs = tryGit(checkout, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`);
    const ancestor = (a, b) => tryGit(checkout, "merge-base", "--is-ancestor", a, b) !== null;
    if (tryGit(checkout, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`) !== null) {
      if (theirs && !ancestor(theirs, branch)) {
        if (ancestor(branch, theirs)) git(checkout, "branch", "-f", branch, theirs);
        else if (follow) throw new Refusal(`${branch} here has diverged from origin's ${branch}: reconcile them here first.`, 3);
      }
      git(checkout, "worktree", "add", "-q", folder, branch);
    } else if (theirs) git(checkout, "worktree", "add", "-q", "--no-track", "-b", branch, folder, theirs);
    else {
      const base = tryGit(checkout, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD") ?? "HEAD";
      git(checkout, "worktree", "add", "-q", "--no-track", "-b", branch, folder, base);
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
      branch: tryGit(path, "symbolic-ref", "-q", "--short", "HEAD") || null,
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
  // Every linked worktree of the repos in the development folder here (repos/<org>/<repo>), a main checkout never
  // one: [{ repo (org/repo), path, branch (null when detached) }].
  worktrees({ development }) {
    const root = join(expand(development), "repos");
    const out = [];
    for (const org of existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()) : [])
      for (const name of readdirSync(join(root, org.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
        const checkout = join(root, org.name, name.name);
        if (!existsSync(join(checkout, ".git"))) continue;
        const listed = (tryGit(checkout, "worktree", "list", "--porcelain") ?? "").split("\n\n").map((block) => {
          const lines = block.split("\n");
          const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
          const branch = lines.find((l) => l.startsWith("branch refs/heads/"))?.slice(18) ?? null;
          return path ? { repo: `${org.name}/${name.name}`, path, branch } : null;
        }).filter(Boolean);
        out.push(...listed.slice(1));
      }
    return out;
  },
  // What deleting a worktree (`path`, ~ for this machine's home) would lose: { gone }, or { path, dirty, unpushed,
  // main }.
  worktreeState({ path }) {
    const at = expand(path);
    if (!existsSync(at)) return { gone: true };
    const count = (...args) => (tryGit(at, ...args) ?? "").split("\n").filter(Boolean).length;
    return {
      path: git(at, "rev-parse", "--show-toplevel"),
      dirty: count("--no-optional-locks", "status", "--porcelain"),
      unpushed: count("log", "--oneline", "HEAD", "--not", "--remotes"),
      main: dirname(git(at, "rev-parse", "--path-format=absolute", "--git-common-dir")),
    };
  },
  // A worktree moved into the slot layout (WORKTREE: ~/.herdr/worktrees/<repo>/<group>) unless it's there: { folder }.
  moveWorktree({ path, repo, group }) {
    const folder = worktree({ repo, group });
    const from = expand(path);
    if (resolve(from) === folder) return { folder };
    if (existsSync(folder)) throw new Refusal(`${folder} is there already.`, 3);
    mkdirSync(dirname(folder), { recursive: true });
    git(from, "worktree", "move", from, folder);
    return { folder };
  },
  // What a folder is, read with git here: { repo (its checkout's org/repo folder), path, branch, main (a repo's main
  // checkout) }, or null when it isn't in a git repo.
  whatIs({ folder }) {
    const at = expand(folder);
    if (!existsSync(at)) return null;
    const top = tryGit(at, "rev-parse", "--show-toplevel");
    if (!top) return null;
    const common = dirname(git(at, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    return { repo: `${basename(dirname(common))}/${basename(common)}`, path: top, branch: tryGit(at, "symbolic-ref", "-q", "--short", "HEAD") || null, main: top === common };
  },
  // A key line taken out of ~/.ssh/authorized_keys here (the hub's, as a machine leaves it).
  unauthorize({ key }) {
    const file = join(homedir(), ".ssh", "authorized_keys");
    if (!existsSync(file)) return { removed: false };
    const lines = readFileSync(file, "utf8").split("\n");
    const kept = lines.filter((l) => l.trim() !== key.trim());
    if (kept.length !== lines.length) writeFileSync(file, kept.join("\n"));
    return { removed: kept.length !== lines.length };
  },
  // Herdr's worktrees folder marked trusted in Claude's own settings here, as answering its question once would.
  trust() {
    const file = join(homedir(), ".claude.json");
    const j = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const folder = join(homedir(), WORKTREES);
    j.projects ??= {};
    j.projects[folder] = { ...(j.projects[folder] ?? {}), hasTrustDialogAccepted: true };
    writeFileSync(`${file}.coord`, JSON.stringify(j, null, 2));
    renameSync(`${file}.coord`, file);
    return { trusted: folder };
  },
  // The repo's settings that apply there, for watching a PR (null when they can't be read).
  // Every launch file here given the hub's new address, so the Ports of agents running here reach it at their next
  // call: { rewritten } (how many).
  // This machine's error log, the lines after `since`, for the hub's `errors`.
  errors: ({ since = null } = {}) => readErrors({ since }),
  launchUrl({ url }) {
    const root = join(STATE, "launch");
    let rewritten = 0;
    const walk = (dir) => {
      for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
        const f = join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (e.name === "launch.json") {
          const launch = JSON.parse(readFileSync(f, "utf8"));
          if (!launch.hub || launch.hub.url === url) continue;
          writeFileSync(f, JSON.stringify({ ...launch, hub: { ...launch.hub, url } }), { mode: 0o600 });
          rewritten++;
        }
      }
    };
    walk(root);
    return { rewritten };
  },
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

