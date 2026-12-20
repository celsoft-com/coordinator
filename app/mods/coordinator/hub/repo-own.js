// A repo's own settings and profiles (on its default branch, as its owners set them), read by the hub from its main
// checkout and kept in State when they change, so the mod has them without asking. Run by Node on the hub.

import { hubLog } from "../worker/hub-log.js";
import { checkoutOf, theirs as settingsTheirs } from "../worker/repo-settings.js";
import { theirs as profilesTheirs } from "../worker/profiles.js";
import { list } from "../worker/repo-list.js";
import { execFileSync } from "node:child_process";
import { checkTemplate } from "../shared/runbook.js";

// A repo's own Runbooks, from .coordinator/runbooks/<name>.json on its default branch: { runbooks (by name),
// runbookErrors (each broken one, named) }, a broken one left out.
function runbooksTheirs(checkout, base) {
  let files = [];
  try {
    files = execFileSync("git", ["ls-tree", "--name-only", `origin/${base}:.coordinator/runbooks`], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((f) => f.endsWith(".json"));
  } catch {}
  const runbooks = {};
  const runbookErrors = [];
  for (const f of files) {
    const name = f.slice(0, -5);
    try {
      const t = JSON.parse(execFileSync("git", ["show", `origin/${base}:.coordinator/runbooks/${f}`], { cwd: checkout, encoding: "utf8" }));
      checkTemplate(name, t, { strict: true });
      runbooks[name] = t;
    } catch (e) {
      runbookErrors.push(`.coordinator/runbooks/${f}: ${e instanceof SyntaxError ? "isn't valid JSON." : e.message}`);
    }
  }
  return { ...(files.length ? { runbooks } : {}), ...(runbookErrors.length ? { runbookErrors } : {}) };
}

// What the repo says now: { settings, profiles, runbooks?, runbookErrors?, error } (error: its settings or a profile
// broken; null when none, or when it isn't cloned here yet, which has nothing to say).
export function readOwn(repo) {
  let where;
  try {
    where = checkoutOf(repo.split("/").pop());
  } catch {
    return { settings: {}, profiles: [], error: null };
  }
  try {
    return { settings: settingsTheirs(where.checkout, where.base), profiles: profilesTheirs(where.checkout, where.base), ...runbooksTheirs(where.checkout, where.base), error: null };
  } catch (e) {
    return { settings: {}, profiles: [], error: String(e?.message ?? e) };
  }
}

// Each repo on the hub's list read again, and recorded where it says something new: the repos recorded.
export function recordOwn(repos = list()) {
  const read = repos.map((repo) => [repo, readOwn(repo)]);
  return hubLog().locked(() => {
    const was = hubLog().state().repoOwn ?? {};
    const changed = read.filter(([repo, own]) => JSON.stringify(was[repo]) !== JSON.stringify(own));
    for (const [repo, own] of changed) hubLog().append({ type: "repo.own", repo, own });
    return changed.map(([repo]) => repo);
  });
}
