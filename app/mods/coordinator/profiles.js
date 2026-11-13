// Profiles: what a repo's agents get on a hub. Each is a JSON file, the user's own on the hub
// (hub/profiles/<name>.json) or a repo's for its team (.coordinator/profiles/<name>.json on its default
// branch): the repos it's on for, the skills it gives (from any folder of skills: all, or those named), the
// agent's setup (model, permission mode, effort, tools), its handlers (what agents are told at an event), and
// its actions (named tasks that start work). An agent gets every profile on for its repo, the repo's own and
// then the user's, by name. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { announce } from "./records.js";
import { checkoutOf } from "./repo-settings.js";
import { byName } from "./repo-list.js";
import { onFor } from "./shared.js";
import { groups } from "./skills.js";

// The moments handlers are told at: agent_started in the agent's system prompt, the rest as messages.
export const EVENTS = {
  agent_started: "when an agent starts or resumes in a slot (in its system prompt)",
  plan_approved: "when the user approves its plan",
  land_refused: "when its landing is refused (what was wrong follows)",
  pr_feedback: "when its PR has a review, comment, failed check or conflict",
  landed: "when its work has landed",
};
const SETUP = ["model", "permission_mode", "effort", "tools"];
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const expand = (path) => path.replace(/^~(?=$|\/)/, homedir());

function check(p, where) {
  const wrong = (why) => {
    throw new Refusal(`${where}: ${why}.`, 2);
  };
  if (p.on_for !== undefined && !(Array.isArray(p.on_for) && p.on_for.every((r) => typeof r === "string"))) wrong('on_for is a list of org/repo, org/* or *');
  for (const [folder, pick] of Object.entries(p.skills ?? {})) if (pick !== "all" && !(Array.isArray(pick) && pick.every((s) => typeof s === "string"))) wrong(`skills from ${folder} are "all" or a list of names`);
  for (const k of Object.keys(p.agent ?? {})) if (!SETUP.includes(k)) wrong(`agent takes ${SETUP.join(", ")}`);
  for (const [e, texts] of Object.entries(p.handlers ?? {})) {
    if (!(e in EVENTS)) wrong(`there's no event ${e}; there are ${Object.keys(EVENTS).join(", ")}`);
    if (!Array.isArray(texts) || !texts.every((x) => typeof x === "string")) wrong(`handlers of ${e} are a list of texts`);
  }
  for (const a of p.actions ?? []) if (!a?.label || !a?.task) wrong("each action has a label and a task");
  for (const r of p.reminders ?? []) if (!(Number.isInteger(r?.every) && r.every > 0) || typeof r?.text !== "string") wrong("each reminder has every (a number of turns) and a text");
  return p;
}

const read = (file, where) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Refusal(`${where} isn't valid JSON.`, 2);
  }
};

// The user's profiles on this hub: [{ name, from: "yours", ... }].
export function own() {
  const dir = join(HUB, "profiles");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ name: f.slice(0, -5), from: "yours", ...check(read(join(dir, f), `profiles/${f}`), `Your profile ${f.slice(0, -5)}`) }));
}

// A repo's own profiles, from its default branch: [{ name, from: "repo", ... }].
export function theirs(checkout, base) {
  let names = [];
  try {
    names = execFileSync("git", ["ls-tree", "--name-only", `origin/${base}:.coordinator/profiles`], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((f) => f.endsWith(".json"));
  } catch {}
  return names.map((f) => {
    const text = execFileSync("git", ["show", `origin/${base}:.coordinator/profiles/${f}`], { cwd: checkout, encoding: "utf8" });
    let p;
    try {
      p = JSON.parse(text);
    } catch {
      throw new Refusal(`.coordinator/profiles/${f} isn't valid JSON.`, 2);
    }
    return { name: f.slice(0, -5), from: "repo", on_for: ["*"], ...check(p, `.coordinator/profiles/${f}`) };
  });
}

// The profiles on for a repo: the repo's own (on for itself unless they say otherwise), then the user's on for it.
// On a machine that isn't the hub, the hub hands over the user's profiles and the repo's org/repo (`mine`, `full`).
export function forRepo(repo, checkout, base, { mine, full: given } = {}) {
  const full = given ?? (repo.includes("/") ? repo : byName(repo) ?? repo);
  const on = (p) => onFor(p.on_for, full);
  return [...(checkout ? theirs(checkout, base) : []), ...(mine ?? own()).filter(on)].filter((p) => p.from === "repo" || on(p)).sort((a, b) => (a.from === b.from ? a.name.localeCompare(b.name) : a.from === "repo" ? -1 : 1));
}

// What the profiles give an agent together: { skills: { folder: "all" | [names] }, agent: { setup }, handlers:
// { event: [texts] }, actions: [{ label, task, profile }], reminders: [{ every, text }] }. Later profiles' setup
// wins; the rest add up.
export function combine(profiles, { defaults = true } = {}) {
  const out = { skills: defaults ? { default: "all" } : {}, agent: {}, handlers: {}, actions: [], reminders: [] };
  for (const p of profiles) {
    for (const [folder, pick] of Object.entries(p.skills ?? {})) {
      const was = out.skills[folder];
      out.skills[folder] = was === "all" || pick === "all" ? "all" : [...new Set([...(was ?? []), ...pick])];
    }
    Object.assign(out.agent, p.agent ?? {});
    for (const [e, texts] of Object.entries(p.handlers ?? {})) out.handlers[e] = [...(out.handlers[e] ?? []), ...texts];
    for (const a of p.actions ?? []) out.actions.push({ ...a, profile: p.name });
    out.reminders.push(...(p.reminders ?? []));
  }
  return out;
}

// The plugins of an agent's skills, written fresh at `into`: one per group its profiles pick from (named for the
// group, so a skill is group:skill), each skill linked where Claude has it on this machine, and one of Coordinator's
// own for its hooks. Says the plugins' folders, and the skills picked but missing here (group:skill).
export function buildPlugins(skills, into, hooks = null) {
  rmSync(into, { recursive: true, force: true });
  const have = Object.fromEntries(groups().map((g) => [g.name, g]));
  const plugins = [];
  const missing = [];
  const plugin = (name, description) => {
    const dir = join(into, name);
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name, description, version: "1.0.0" }, null, 2)}\n`);
    plugins.push(dir);
    return dir;
  };
  for (const [group, pick] of Object.entries(skills)) {
    const g = have[group];
    const chosen = !g ? [] : pick === "all" ? g.skills : g.skills.filter((k) => pick.includes(k.name));
    if (!g) missing.push(...(pick === "all" ? [`${group}:*`] : pick.map((n) => `${group}:${n}`)));
    else if (pick !== "all") missing.push(...pick.filter((n) => !g.skills.some((k) => k.name === n)).map((n) => `${group}:${n}`));
    if (!chosen.length) continue;
    const dir = plugin(group, `${g.title}: the skills this agent's profiles pick`);
    mkdirSync(join(dir, "skills"), { recursive: true });
    for (const k of chosen) {
      try {
        symlinkSync(k.path, join(dir, "skills", k.name));
      } catch {}
    }
  }
  if (hooks) {
    const dir = plugin("coordinator", "Coordinator's hooks for this agent");
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(join(dir, "hooks", "hooks.json"), `${JSON.stringify({ hooks }, null, 2)}\n`);
  }
  return { plugins, missing };
}

// Claude's flags for an agent's setup.
export function setupFlags(agent) {
  return [
    ...(agent.model ? ["--model", agent.model] : []),
    ...(agent.permission_mode ? ["--permission-mode", agent.permission_mode] : []),
    ...(agent.effort ? ["--effort", agent.effort] : []),
    ...(agent.tools ? ["--tools", Array.isArray(agent.tools) ? agent.tools.join(",") : agent.tools] : []),
  ];
}

// Saves (or, with null, deletes) one of the user's own profiles on this hub.
export function save(name, profile) {
  if (!NAME.test(name ?? "")) throw new Refusal("A profile's name is lowercase letters, digits and single dashes.", 2);
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub.", 6);
  const file = join(HUB, "profiles", `${name}.json`);
  if (profile === null) rmSync(file, { force: true });
  else {
    const { name: _n, from: _f, ...kept } = profile;
    check(kept, `Profile ${name}`);
    mkdirSync(join(HUB, "profiles"), { recursive: true });
    writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`);
  }
  announce();
  return own();
}

// What a slot's profiles tell it at an event, after what the coordinator says ("" when nothing): never a
// reason for the event to fail.
export function handlersFor(slot, event) {
  try {
    const [repo] = slot.split("@");
    const { checkout, base } = checkoutOf(repo);
    const texts = combine(forRepo(repo, checkout, base)).handlers[event] ?? [];
    return texts.length ? `\n\n${texts.join("\n\n")}` : "";
  } catch {
    return "";
  }
}

// Reminders: an agent's profiles' texts, each given every so many of its turns as context on its prompt (a
// hook in its plugin runs coord remind as each turn starts), so they never wake it or pile up. Its own are
// kept at its start in its launch folder, with its turn count.
export function keepReminders(dir, reminders) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "reminders.json"), `${JSON.stringify({ reminders, turns: 0 }, null, 2)}\n`);
}

// One more turn begun: the reminders due on it, as one text ("" when none).
export function remind(dir) {
  let kept;
  try {
    kept = JSON.parse(readFileSync(join(dir, "reminders.json"), "utf8"));
  } catch {
    return "";
  }
  kept.turns += 1;
  writeFileSync(join(dir, "reminders.json"), `${JSON.stringify(kept, null, 2)}\n`);
  return kept.reminders.filter((r) => kept.turns % r.every === 0).map((r) => r.text).join("\n\n");
}
