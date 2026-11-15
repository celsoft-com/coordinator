// A repo's own settings and profiles (on its default branch, as its owners set them), read by the hub from its main
// checkout and kept in State when they change, so the mod has them without asking. Run by Node on the hub.

import { hubLog } from "../worker/hub-log.js";
import { checkoutOf, theirs as settingsTheirs } from "../worker/repo-settings.js";
import { theirs as profilesTheirs } from "../worker/profiles.js";
import { list } from "../worker/repo-list.js";

// What the repo says now: { settings, profiles, error } (error: its settings or a profile broken; null when none,
// or when it isn't cloned here yet, which has nothing to say).
export function readOwn(repo) {
  let where;
  try {
    where = checkoutOf(repo.split("/").pop());
  } catch {
    return { settings: {}, profiles: [], error: null };
  }
  try {
    return { settings: settingsTheirs(where.checkout, where.base), profiles: profilesTheirs(where.checkout, where.base), error: null };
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
