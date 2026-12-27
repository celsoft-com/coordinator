// What a slot's machine does when the hub asks: the local git, gh and file work on the slot's worktree and its
// repo's main checkout there, and nothing else. `here` does it on this machine; `on(machine)` asks that machine
// (each step a `coord step <name>` run there through herdr-core, JSON in on stdin and out on stdout). The hub
// keeps every record. Run by Node on the hub and on each machine, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const TREE_MAX = 20 * 1024 * 1024;
import { STATE } from "./folders.js";
import { WORKTREE, parseSlot } from "../shared/shared.js";
import { Refusal } from "./refusal.js";
import { readSlot } from "./records.js";
import { effective } from "./repo-settings.js";
import { coordOn, isSelf } from "./machines.js";
import { runScript, runContent, inRepo, kept, readForReview } from "./scripts.js";
import { ghEnv } from "./accounts.js";
import { WORKTREES } from "../shared/checks.js";
import { readErrors } from "./errors.js";
import { putToken, refusedOf } from "./start.js";
import { checkNames } from "./private-names.js";

// gh acts as the repo's own account (accounts.js); git as its config says.
function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: cmd === "gh" ? ghEnv(cwd) : process.env }).trim();
  } catch (e) {
    throw new Refusal(`${cmd} ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

// The comments on an open PR's lines, replies included, oldest first, which `gh pr view` leaves out; null when gh can't
// say. Each a line of JSON, so its pages need no joining.
function inlineComments(url, cwd) {
  const [, owner, repo, , number] = new URL(url).pathname.split("/");
  const fields = "{id, user: .user.login, body, path, line, original_line, start_line, side, in_reply_to_id}";
  try {
    return run("gh", ["api", "--paginate", `repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`, "--jq", `.[] | ${fields}`], cwd).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return null;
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

// Origin fetched: null, or why it can't be. Git fails a fetch when another in the same clone moves a ref first, as slots
// started at once do, so one that only lost that race is made again.
function fetchOrigin(cwd, tries = 5) {
  try {
    git(cwd, "fetch", "-q", "origin");
    return null;
  } catch (e) {
    if (tries > 1 && e.message.includes("cannot lock ref")) return fetchOrigin(cwd, tries - 1);
    return e.message.replace(/^git fetch failed/, "origin can't be fetched").replace(/\s*\n\s*/g, " ");
  }
}

// The main checkout brought up to the landed default branch: null when it is, else why it can't be (origin can't be
// fetched, it isn't on that branch, it has uncommitted changes to tracked files, naming them, or git refuses the
// fast-forward, saying why).
// Untracked files never stop it (Claude Code's own .claude/worktrees/ among them): git refuses by itself, naming
// them, only when the merge would overwrite one.
function fastForward(checkout, base) {
  const unfetched = fetchOrigin(checkout);
  if (unfetched) return unfetched;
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

// The uncommitted work keeping a main checkout on its default branch from fast-forwarding, taken out of it whole: its
// changed tracked files (deletions included) and the untracked files the fast-forward would overwrite, committed on a
// new branch `branch` from the checkout's own commit (through an index of its own, the checkout's untouched), then
// checked byte for byte against that commit just before each is restored in the checkout. Says { moved, commit };
// { none } with nothing uncommitted in the way (or on another branch); { recent } while one changed within `quiet` ms,
// since someone may be editing it; { changed } when one changed while it was moved (the branch deleted, the
// checkout untouched). Refused when origin can't be fetched, since what's in the way can't be told.
function rescue(checkout, base, branch, quiet) {
  const unfetched = fetchOrigin(checkout);
  if (unfetched) throw new Refusal(unfetched);
  if (tryGit(checkout, "branch", "--show-current") !== base) return { none: true };
  const list = (...args) => git(checkout, ...args).split("\n").filter(Boolean);
  const incoming = new Set(list("diff", "--name-only", "--no-renames", "HEAD", `origin/${base}`));
  const inWay = list("ls-files", "--others", "--exclude-standard").filter((p) => incoming.has(p));
  const tracked = list("diff", "--name-only", "--no-renames", "HEAD");
  const paths = [...new Set([...tracked, ...inWay])];
  if (!paths.length) return { none: true };
  const at = (p) => join(checkout, p);
  const newest = Math.max(0, ...paths.filter((p) => existsSync(at(p))).map((p) => lstatSync(at(p)).mtimeMs));
  // Date.now() is whole milliseconds and mtimeMs isn't: floored alike, a file written this millisecond is 0 ms old.
  if (Date.now() - Math.floor(newest) < quiet) return { recent: true };
  const index = join(git(checkout, "rev-parse", "--absolute-git-dir"), `coord-rescue-${process.pid}.index`);
  const own = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_INDEX_FILE: index } }).trim();
  try {
    own("read-tree", "HEAD");
    own("update-index", "--add", "--remove", "--", ...paths);
    const commit = own("commit-tree", own("write-tree"), "-p", "HEAD", "-m", "chore: files left uncommitted in the main checkout");
    git(checkout, "branch", branch, commit);
    const changed = own("diff-files", "--name-only", "--", ...paths).split("\n").filter(Boolean);
    const back = paths.filter((p) => existsSync(at(p)) && tryGit(checkout, "cat-file", "-e", `${commit}:${p}`) === null);
    if (changed.length || back.length) {
      git(checkout, "branch", "-D", branch);
      return { changed: [...changed, ...back] };
    }
    const known = new Set(list("ls-tree", "-r", "--name-only", "HEAD", "--", ...paths));
    const restore = paths.filter((p) => known.has(p));
    if (restore.length) git(checkout, "restore", "--source=HEAD", "--staged", "--worktree", "--", ...restore);
    for (const p of paths.filter((p) => !known.has(p))) {
      git(checkout, "rm", "-q", "--cached", "--ignore-unmatch", "--", p);
      rmSync(at(p), { force: true });
    }
    return { moved: paths, commit };
  } finally {
    rmSync(index, { force: true });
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
  const unfetched = fetchOrigin(cwd);
  if (unfetched) throw new Refusal(unfetched);
  if (git(cwd, "rev-list", "--count", `origin/${base}..HEAD`) === "0") throw new Refusal(`Nothing to land: no commits ahead of origin/${base}.`);
  const settings = mine === undefined ? effective(slot.repo, checkout, base) : effective(slot.repo, checkout, base, mine);
  return { cwd, checkout, branch, base, settings };
}

// The one push to a remote: `from` (a commit or branch of the worktree) to origin's `branch`, the very commit checked for
// private names (private-names.js; `names` from the hub, `texts` what's published with it) the one pushed: { commit (its short id), oid }.
function push({ cwd, base, from = "HEAD", branch, force = false, names, texts }) {
  const commit = git(cwd, "rev-parse", "--verify", `${from}^{commit}`);
  checkNames({ cwd, base, commit, branch, names, texts });
  git(cwd, "push", "-q", ...(force ? ["--force-with-lease"] : []), "origin", `${commit}:refs/heads/${branch}`);
  return { commit: git(cwd, "rev-parse", "--short", commit), oid: commit };
}

// A slot's own branch pushed over its last push, unless its repo lands by PR and catches up by merging: then never forced,
// refused when origin's branch holds what this one doesn't.
function pushOwn(settings, p) {
  if (settings.land !== "pr" || settings.catch_up !== "merge") return push({ ...p, force: true });
  const { cwd, branch, from = "HEAD" } = p;
  const there = git(cwd, "ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0];
  if (there && tryGit(cwd, "merge-base", "--is-ancestor", there, from) === null)
    throw new Refusal(`origin's ${branch} holds commits yours doesn't (it was rewritten here, or pushed to since), and this repo's pushes are never forced, so nothing was pushed: fetch origin, merge origin/${branch} into your branch, check your work, then push again.`);
  return push(p);
}

export const here = {
  // Checked, the Before landing script run, then pushed to the default branch or opened as a PR. `mine`: the
  // user's own settings for the repo, from the hub; `expect`: the commit the user approved, refused when HEAD isn't it.
  // `secret`: what the hub hands a Before landing script the user approved (scripts.js runScript); `held`: the
  // user reads what it prints first, so its failing is answered ({ failed }) for the hub to hold; `names`: the repo's
  // private names (private-names.js).
  work({ name, cwd, more = false, title = null, summary = null, built = null, challenges = null, mine, expect = null, issue = null, secret = null, names = null, held = false }) {
    const { cwd: at, checkout, branch, base, settings } = ready({ name, cwd, mine, expect });
    cwd = at;
    // A push must be on top of the default branch; a PR needn't be, since GitHub says whether it can merge.
    if (settings.land === "push" && tryGit(cwd, "merge-base", "--is-ancestor", `origin/${base}`, "HEAD") === null)
      throw new Refusal(`origin/${base} has moved on: rebase onto it, check your work again, then land.`, BEHIND);
    if (settings.pre_land) {
      const r = runScript({ path: settings.pre_land, root: checkout, cwd, slot: name, phase: "before", issue, secret });
      if (!r.ok && held) return { failed: { path: settings.pre_land, ...r } };
      if (!r.ok) throw new Refusal(`Before landing (${settings.pre_land}) failed, so nothing was pushed:\n${r.output}`);
    }
    const out = { method: settings.land, checkout, base, cwd, title: title ?? git(cwd, "log", "-1", "--format=%s"), post_land: settings.post_land ?? null };
    if (settings.land === "push") {
      return { ...out, branch, ...push({ cwd, base, branch: base, names }) };
    }
    // Its description from the summary when there is one, else from its commits.
    const body = summary ? [summary, built && `**Built:** ${built}`, challenges && `**Challenges:** ${challenges}`].filter(Boolean).join("\n\n") : null;
    pushOwn(settings, { cwd, base, branch, names, texts: [["the PR's title", out.title], ["the PR's description", body]] });
    let url = (() => {
      try {
        return run("gh", ["pr", "view", branch, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], cwd) || null;
      } catch {
        return null;
      }
    })();
    url ??= run("gh", ["pr", "create", "--base", base, "--head", branch, ...(body ? ["--title", out.title, "--body", body] : ["--fill"]), ...(settings.draft_prs ? ["--draft"] : [])], cwd).split("\n").pop();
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
  rescue: ({ checkout, base, branch, quiet }) => rescue(checkout, base, branch, quiet),
  script: (p) => runScript(p),
  // A managed script proposed from the slot's worktree, for the user's review: { content, hash }.
  scriptRead({ name, path }) {
    const cwd = worktree(parseSlot(name));
    if (!existsSync(cwd)) throw new Refusal(`${name} has no worktree here (${cwd}).`);
    return readForReview(inRepo(cwd, path), path);
  },
  // A managed script run here as the exact content the user approved, with the secrets it names (`values`,
  // input only) in its environment alone: { ok, status, output }, each value masked (scripts.js runContent).
  scriptRun: ({ name, path, content, hash, values, unset, args = [], issue = null, keep = null }) => runContent({ path, content, hash, values, unset, args, slot: name, issue, keep }),
  // A managed script's output the user shared, too long for a message, kept whole here for the slot's agent to read.
  scriptKept: ({ name, path, output }) => kept({ output }, name, path),
  // The landing PR as gh sees it, or null when gh can't say; while it's open, with the comments on its lines too
  // (`inline`).
  pr({ url, checkout }) {
    try {
      const pr = JSON.parse(run("gh", ["pr", "view", url, "--json", "state,reviews,comments,statusCheckRollup,mergeable,mergeStateStatus,mergeCommit,title,isDraft"], checkout));
      return pr.state === "OPEN" ? { ...pr, inline: inlineComments(url, checkout) } : pr;
    } catch {
      return null;
    }
  },
  // GitHub's runs on a landed commit (its whole id) of the default branch: [{ databaseId, workflowName, status,
  // conclusion, url }], or null when gh can't say.
  runs({ commit, base, checkout }) {
    try {
      return JSON.parse(run("gh", ["run", "list", "--commit", commit, "--branch", base, "--limit", "100", "--json", "databaseId,workflowName,status,conclusion,url"], checkout));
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
  // A draft PR marked ready for review: a landing's, from its main checkout, or a work PR, from its slot's worktree.
  readyPr({ url, checkout = null, name = null }) {
    run("gh", ["pr", "ready", url], checkout ?? worktree(parseSlot(name)));
    return { ready: url };
  },
  // The branch the slot's worktree is on.
  branch: ({ name }) => ({ branch: git(worktree(parseSlot(name)), "branch", "--show-current") }),
  // A landing PR its slot's push landing replaced, closed with a comment saying so.
  closePr({ url, checkout, comment }) {
    run("gh", ["pr", "close", url, "--comment", comment], checkout);
    return { closed: url };
  },
  // The slot's own branch pushed under its own name, landing nothing (refused for the default branch).
  // `mine`: the user's own settings for the repo, from the hub.
  push({ name, mine, names = null }) {
    const slot = parseSlot(name);
    const cwd = worktree(slot);
    const branch = git(cwd, "branch", "--show-current");
    const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const base = baseOf(checkout);
    if (!branch || branch === base) throw new Refusal(`push sends the slot's own branch, never ${base}: land instead.`, 4);
    return { branch, commit: pushOwn(effective(slot.repo, checkout, base, mine), { cwd, base, branch, names }).commit };
  },
  // A PR that's part of the work (a preview, a bootstrap), never a landing: its head pushed and the PR opened, or
  // the open one kept as it is. `draft` in the answer is the PR's own, asked for or not.
  workPr({ name, head, base, title, body, draft = false, mine, names = null }) {
    const slot = parseSlot(name);
    const cwd = worktree(slot);
    const branch = head ?? git(cwd, "branch", "--show-current");
    const checkout = dirname(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const main = baseOf(checkout);
    if (branch === main) throw new Refusal(`A work PR's head is never ${main}.`, 4);
    if (!title?.trim()) throw new Refusal("A work PR needs a title.", 2);
    pushOwn(effective(slot.repo, checkout, main, mine), { cwd, base: main, from: `refs/heads/${branch}`, branch, names, texts: [["the PR's title", title], ["the PR's description", body]] });
    let found = null;
    try {
      found = JSON.parse(run("gh", ["pr", "view", branch, "--json", "url,state,isDraft"], cwd));
    } catch {}
    const at = { head: branch, base: base ?? main };
    if (found?.state === "OPEN") return { url: found.url, ...at, draft: found.isDraft, kept: true };
    const url = run("gh", ["pr", "create", "--base", at.base, "--head", branch, "--title", title, "--body", body ?? "", ...(draft ? ["--draft"] : [])], cwd).split("\n").pop();
    return { url, ...at, draft, kept: false };
  },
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
    const docs = join(STATE(), "docs");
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
  // The slot's worktree for `repo` (org/repo) in `group` (WORKTREE), on `branch`, made when it isn't there, origin
  // fetched first: a branch here is checked out (fast-forwarded when it's behind origin's), else
  // origin's branch, else a new one from origin's default branch, else HEAD. `follow`: origin's branch is the
  // slot's (a move), so a branch here that has diverged from it is refused. With origin out of reach a branch here is used
  // as it is, and one that isn't here, or that a move follows, is refused. `check`: only what would refuse it, nothing made.
  // { folder }, or { missing } when the repo isn't cloned in the development folder here.
  worktree({ repo, group, branch, development, follow = false, check = false }) {
    const checkout = join(expand(development), "repos", repo);
    const folder = worktree({ repo: repo.split("/").pop(), group });
    if (existsSync(folder)) return { folder };
    if (!existsSync(join(checkout, ".git"))) return { missing: true };
    const mine = tryGit(checkout, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`) !== null;
    const unfetched = fetchOrigin(checkout);
    if (unfetched && (!mine || follow)) throw new Refusal(`Can't tell whether origin has ${mine ? `more on ${branch} than here` : `a branch ${branch}`}: ${unfetched}`, 3);
    const theirs = tryGit(checkout, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`);
    const ancestor = (a, b) => tryGit(checkout, "merge-base", "--is-ancestor", a, b) !== null;
    if (mine) {
      if (theirs && !ancestor(theirs, branch)) {
        const behind = ancestor(branch, theirs);
        if (!behind && follow) throw new Refusal(`${branch} here has diverged from origin's ${branch}: reconcile them here first.`, 3);
        if (behind && !check) git(checkout, "branch", "-f", branch, theirs);
      }
      const at = tryGit(checkout, "for-each-ref", "--format=%(worktreepath)", `refs/heads/${branch}`);
      if (at && check) throw new Refusal(`${branch} is checked out here in ${at}: switch that to another branch first.`, 3);
      if (check) return { folder };
      git(checkout, "worktree", "add", "-q", folder, branch);
    } else if (check) return { folder };
    else if (theirs) git(checkout, "worktree", "add", "-q", "--no-track", "-b", branch, folder, theirs);
    else {
      const base = tryGit(checkout, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD") ?? "HEAD";
      git(checkout, "worktree", "add", "-q", "--no-track", "-b", branch, folder, base);
    }
    return { folder };
  },
  // What removing the slot's worktree would lose: { gone }, or its uncommitted files, commits on no remote, commits
  // not landed (not on origin's default branch, else on no remote), its path, its repo's main checkout, and, when its
  // commits are pushed but not landed, `remote`: the remote branch holding them ({ branch, commit }, its own name's
  // first).
  slotState({ name }) {
    const path = worktree(parseSlot(name));
    if (!existsSync(path)) return { gone: true };
    const count = (...args) => (tryGit(path, ...args) ?? "").split("\n").filter(Boolean).length;
    const base = tryGit(path, "rev-parse", "-q", "--verify", "refs/remotes/origin/HEAD") ? "refs/remotes/origin/HEAD" : "--remotes";
    const branch = tryGit(path, "symbolic-ref", "-q", "--short", "HEAD") || null;
    const unpushed = count("log", "--oneline", "HEAD", "--not", "--remotes");
    const unlanded = count("log", "--oneline", "HEAD", "--not", base);
    let remote = null;
    if (unlanded && !unpushed) {
      const holding = (tryGit(path, "for-each-ref", "--contains", "HEAD", "--format=%(refname:short)", "refs/remotes") ?? "").split("\n").filter((r) => r && !r.endsWith("/HEAD"));
      const at = holding.find((r) => r === `origin/${branch}`) ?? holding[0];
      if (at) remote = { branch: at, commit: git(path, "rev-parse", "--short", at) };
    }
    return {
      path,
      dirty: count("--no-optional-locks", "status", "--porcelain"),
      unpushed,
      unlanded,
      branch,
      main: dirname(git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")),
      remote,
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
    const root = join(STATE(), "launch");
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
  // Of these slots ({ slot: the hash the hub knows its agent by, or null }), those whose launch file here holds a token the
  // hub refuses: { refused } (hub/readmit.js).
  refusedTokens: ({ known }) => ({ refused: refusedOf(STATE(), known) }),
  // A fresh token put in such a slot's launch file: { given }, false when the one there isn't refused any more.
  putToken: ({ slot, known, token }) => ({ given: putToken(STATE(), slot, known, token) }),
  settings({ repo, checkout, base, mine }) {
    try {
      return effective(repo, checkout, base, mine);
    } catch {
      return null;
    }
  },
};

// The same steps, asked of `machine` by the hub, each answered as a promise. A refusal there is a refusal here.
export const on = (machine) =>
  Object.fromEntries(Object.keys(here).map((step) => [step, async (p) => {
    try {
      return JSON.parse(await coordOn(machine, ["step", step], 600, JSON.stringify(p)));
    } catch (e) {
      throw new Refusal(`On ${machine}: ${e.message}`, e.code);
    }
  }]));

// Which machine does a slot's git work: the one it was started on (machines.js), else this one.
export const machineOf = (name) => readSlot(name)?.machine ?? null;
export const stepsOn = (machine) => (!machine || isSelf(machine) ? here : on(machine));

