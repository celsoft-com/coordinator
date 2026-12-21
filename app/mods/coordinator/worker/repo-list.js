// The repos the hub works with: one list, in the hub's State (changed only by Events on its log), each org/repo on GitHub. What any
// machine has cloned has nothing to do with it; a repo is cloned where work needs it.
// Run by Node on the hub, never loaded by the mod.

import { existsSync } from "node:fs";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { hubLog, hubState } from "./hub-log.js";
import { hubSettings } from "./hub-settings.js";
import { onGithub, createOnGithub } from "./accounts.js";

// "org/repo" from what was typed: org/repo, or a GitHub URL (https or ssh); else null.
export function repoName(text) {
  const t = String(text ?? "").trim().replace(/\.git$/, "").replace(/\/$/, "");
  const m = t.match(/^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

// The hub's repos, sorted: ["org/repo"].
export const list = () => hubState().repos ?? [];

function save(repos) {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't the hub.", 6);
  hubLog().append({ type: "repos.set", repos: [...new Set(repos)].sort((a, b) => a.localeCompare(b)) });
}

// Added to the list (org/repo or a GitHub URL), only once GitHub has it: refused when the account acting for its org
// can't see it there (accounts.js onGithub), unless `create` (private or public, the user's pick in the Repos panel)
// makes it first. Herdr names a worktree's folder by the repo's name alone, so two orgs' repos of one name can't
// both be on it. GitHub is asked outside the log's lock, then the list read again under it.
export function add(text, { create = null } = {}) {
  const repo = repoName(text);
  if (!repo) throw new Refusal(`${text} isn't a GitHub repo: org/repo, or its URL.`, 2);
  if (listed(repo)) return { repo, added: false };
  const development = hubSettings().development ?? "~/Development";
  if (create) createOnGithub(repo, create, development);
  else onGithub(repo, development);
  return existsSync(HUB) ? hubLog().locked(() => add_(repo, create)) : add_(repo, create);
}

// Whether it's on the list already; refused when another org's repo of its name is.
function listed(repo) {
  const now = list();
  if (now.some((r) => r.toLowerCase() === repo.toLowerCase())) return true;
  const twin = now.find((r) => r.split("/")[1].toLowerCase() === repo.split("/")[1].toLowerCase());
  if (twin) throw new Refusal(`${twin} is on the list already; its worktrees and ${repo}'s would share ~/.herdr/worktrees/${repo.split("/")[1]}.`, 4);
  return false;
}

function add_(repo, create) {
  if (listed(repo)) return { repo, added: false };
  save([...list(), repo]);
  return { repo, added: true, ...(create ? { created: create } : {}) };
}

// Taken off the list: State takes out everything naming it (its issues' share, its slots, settings and history;
// schema.js). Its clones stay on the machines; the mod decides on its worktrees first.
export const remove = (repo) => (existsSync(HUB) ? hubLog().locked(() => remove_(repo)) : remove_(repo));
function remove_(repo) {
  const now = list();
  const found = now.find((r) => r.toLowerCase() === String(repo ?? "").toLowerCase() || r.split("/")[1] === repo);
  if (!found) throw new Refusal(`${repo} isn't on the hub's list.`, 3);
  save(now.filter((r) => r !== found));
  return { repo: found, removed: true };
}

// The list's org/repo for a repo's name (its last part), or null.
export const byName = (name) => list().find((r) => r.split("/")[1] === name) ?? null;
