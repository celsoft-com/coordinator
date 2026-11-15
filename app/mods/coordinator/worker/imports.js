// What each area kept in files before the hub's log, read once to bring it in (hub-log.js): State's part for it.
// Run by Node on the hub, never loaded by the mod.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const lines = (file) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const json = (file, or) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return or;
  }
};
const files = (dir, ext) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(ext)) : []);
const dirs = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : []);

// `dir`: the hub's state folder (~/.local/state/coordinator).
export const IMPORTS = {
  // messages.jsonl, pending/<repo>/<track>.jsonl (kept for a slot's next agent), seen.json.
  messages: (dir) => {
    const pending = {};
    for (const repo of dirs(join(dir, "pending")))
      for (const f of files(join(dir, "pending", repo), ".jsonl")) {
        const ats = lines(join(dir, "pending", repo, f)).map((m) => m.at);
        if (ats.length) pending[`${repo}@${f.slice(0, -6)}`] = ats;
      }
    return { messages: lines(join(dir, "messages.jsonl")).slice(-5000), pending, seen: json(join(dir, "seen.json"), {}) };
  },
  // hub/issues/<slug>/issue.json and body.md.
  issues: (dir) => {
    const issues = {};
    for (const slug of dirs(join(dir, "hub", "issues"))) {
      const meta = json(join(dir, "hub", "issues", slug, "issue.json"), null);
      if (!meta) continue;
      let body = "";
      try {
        body = readFileSync(join(dir, "hub", "issues", slug, "body.md"), "utf8");
      } catch {}
      issues[slug] = { ...meta, body };
    }
    return { issues };
  },
  // hub/issues/<slug>/docs/<name>/doc.json (the record; its pages stay where they are).
  docs: (dir) => {
    const docs = {};
    for (const slug of dirs(join(dir, "hub", "issues")))
      for (const name of dirs(join(dir, "hub", "issues", slug, "docs"))) {
        const d = json(join(dir, "hub", "issues", slug, "docs", name, "doc.json"), null);
        if (d) (docs[slug] ??= {})[name] = d;
      }
    return { docs };
  },
  // changes/<repo>.jsonl.
  changes: (dir) => Object.fromEntries([["changes", Object.fromEntries(files(join(dir, "changes"), ".jsonl").map((f) => [f.slice(0, -6), lines(join(dir, "changes", f))]))]]),
  // hub/repos.json, hub/repos/<repo>.json (the user's settings for each), hub/profiles/<name>.json.
  repos: (dir) => ({
    repos: json(join(dir, "hub", "repos.json"), {}).repos ?? [],
    repoSettings: Object.fromEntries(files(join(dir, "hub", "repos"), ".json").map((f) => [f.slice(0, -5), json(join(dir, "hub", "repos", f), {})])),
    profiles: Object.fromEntries(files(join(dir, "hub", "profiles"), ".json").map((f) => [f.slice(0, -5), json(join(dir, "hub", "profiles", f), {})])),
  }),
  // hub/skills.json and skills-status.json.
  skills: (dir) => ({ skills: json(join(dir, "hub", "skills.json"), {}).installs ?? [], skillsStatus: json(join(dir, "hub", "skills-status.json"), {}) }),
  // state.json (the landings being watched, the checkouts stuck after one) and throttle.json.
  watching: (dir) => {
    const d = json(join(dir, "state.json"), {});
    return { landings: d.landings ?? {}, stuck: d.stuck ?? {}, throttle: json(join(dir, "throttle.json"), {}) };
  },
  // hub/github-given.json.
  github: (dir) => ({ given: json(join(dir, "hub", "github-given.json"), {}) }),
  // hub/settings.json.
  hub: (dir) => ({ hub: json(join(dir, "hub", "settings.json"), {}) }),
  // slots/<repo>/<track>.json.
  slots: (dir) => {
    const slots = {};
    for (const repo of dirs(join(dir, "slots")))
      for (const f of files(join(dir, "slots", repo), ".json")) {
        const r = json(join(dir, "slots", repo, f), null);
        if (r) slots[`${repo}@${f.slice(0, -5)}`] = r;
      }
    return { slots };
  },
};
