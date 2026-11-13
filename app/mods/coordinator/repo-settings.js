// A repo's settings on a hub: the user's own for it (kept on the hub, hub/repos/<repo>.json) over the repo's
// (.coordinator/settings.json on its default branch, as its owners set them), over the defaults. So the user
// chooses how a team's repo lands for them without committing anything to it. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { announce } from "./records.js";

// Every setting: its default, and what it takes.
export const SETTINGS = {
  land: { default: "pr", check: (v) => ["push", "pr"].includes(v) || 'land is "push" or "pr"' },
  pre_land: { default: null, check: (v) => v === null || typeof v === "string" || "pre_land is a script's path in the repo" },
  post_land: { default: null, check: (v) => v === null || typeof v === "string" || "post_land is a script's path in the repo" },
  during_land: { default: null, check: (v) => v === null || typeof v === "string" || "during_land is a script's path in the repo" },
  defaults: { default: true, check: (v) => typeof v === "boolean" || "defaults is true or false" },
  during_every: { default: 2, check: (v) => (Number.isInteger(v) && v >= 1 && v <= 60) || "during_every is minutes, 1 to 60" },
};
const DEFAULTS = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default]));
const file = (repo) => join(HUB, "repos", `${repo}.json`);

const parse = (text, where) => {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal(`${where} isn't valid JSON.`);
  }
};

// The user's own settings for a repo on this hub ({} when none, or when this machine isn't a hub).
export function own(repo) {
  return existsSync(file(repo)) ? parse(readFileSync(file(repo), "utf8"), file(repo)) : {};
}

// The repo's own settings, from its default branch (checkout: its main checkout).
export function theirs(checkout, base) {
  let text = null;
  try {
    text = execFileSync("git", ["show", `origin/${base}:.coordinator/settings.json`], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {}
  return parse(text, `.coordinator/settings.json on origin/${base}`);
}

// What applies: { ...settings, from: { setting: "yours" | "repo" | "default" } }. On a machine that isn't the hub,
// the hub hands over the user's own settings for the repo (`mine`).
export function effective(repo, checkout, base, mine = own(repo)) {
  const repoOwn = checkout ? theirs(checkout, base) : {};
  const out = { from: {} };
  for (const k of Object.keys(SETTINGS)) {
    const [v, from] = k in mine ? [mine[k], "yours"] : k in repoOwn ? [repoOwn[k], "repo"] : [DEFAULTS[k], "default"];
    const ok = SETTINGS[k].check(v);
    if (ok !== true) throw new Refusal(`${from === "yours" ? `Your settings for ${repo}` : ".coordinator/settings.json"}: ${ok}.`);
    out[k] = v;
    out.from[k] = from;
  }
  return out;
}

// Sets (or, with null in `clear`, removes) the user's own settings for a repo on this hub.
export function set(repo, change) {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub.", 6);
  const next = { ...own(repo) };
  for (const [k, v] of Object.entries(change)) {
    if (!(k in SETTINGS)) throw new Refusal(`There's no repo setting ${k}; there are ${Object.keys(SETTINGS).join(", ")}.`, 2);
    if (v === undefined) continue;
    if (v === null) delete next[k];
    else {
      const ok = SETTINGS[k].check(v);
      if (ok !== true) throw new Refusal(`${ok}.`, 2);
      next[k] = v;
    }
  }
  mkdirSync(join(HUB, "repos"), { recursive: true });
  writeFileSync(file(repo), `${JSON.stringify(next, null, 2)}\n`);
  announce();
  return next;
}

// A repo's main checkout on this hub (in its development folder's repos/<org>/<repo>) and default branch.
export function checkoutOf(repo) {
  let development = "~/Development";
  try {
    development = JSON.parse(readFileSync(join(HUB, "settings.json"), "utf8")).development ?? development;
  } catch {}
  const dev = development.replace(/^~(?=$|\/)/, process.env.HOME);
  const root = join(dev, "repos");
  const org = existsSync(root) ? readdirSync(root).find((o) => existsSync(join(root, o, repo, ".git"))) : null;
  if (!org) throw new Refusal(`There's no ${repo} in ${development}/repos here.`, 3);
  const checkout = join(root, org, repo);
  let base = "main";
  try {
    base = execFileSync("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^origin\//, "");
  } catch {}
  return { checkout, base };
}
