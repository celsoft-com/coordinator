// What agents are given, fingerprinted on the hub: each bus type (an agent's and the console's), each skill in every
// group the hub has, and the brief. An agent's brief, skills and tool are read as it starts, so when the fingerprint
// changes (a new version of the hub's code, a skill install added or taken off), each running agent is told what
// changed for it, and the console's notice is kept in State for the mod to type in. Run by Node on the hub.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { TYPES, USER_TYPES, catalog } from "./bus.js";
import { typeLine } from "../worker/port.js";
import { brief, parseSlot } from "../shared/shared.js";
import { groups } from "../worker/skills.js";
import { givenFor } from "../worker/start.js";
import { byName } from "../worker/repo-list.js";
import { hubLog } from "../worker/hub-log.js";
import { coordOn, isSelf } from "../worker/machines.js";

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

// A skill's own files under its folder, by path, in order; dot files (a lock, a sum) aside, so only a real change counts.
function folderHash(dir) {
  const h = createHash("sha256");
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).filter((e) => !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        h.update(`${relative(dir, p)}\0`);
        h.update(readFileSync(p));
      }
    }
  };
  walk(dir);
  return h.digest("hex").slice(0, 16);
}

const typeHashes = (types) => Object.fromEntries(catalog(types).map((t) => [t.type, hash(JSON.stringify(t))]));

// The brief as every agent's reads, its slot left as placeholders.
const BRIEF = () => brief("{repo}", "{track}");

// What agents are given now: { fingerprint: { types, user, skills, brief }, skills: { group:name: { path, shipped } } }.
export function take() {
  const skills = {};
  const where = {};
  for (const g of groups())
    for (const k of g.skills) {
      const key = `${g.name}:${k.name}`;
      skills[key] = folderHash(k.path);
      where[key] = { path: join(k.path, "SKILL.md"), shipped: g.origin === "coordinator" };
    }
  return { fingerprint: { types: typeHashes(TYPES), user: typeHashes(USER_TYPES), skills, brief: hash(BRIEF()) }, skills: where };
}

const keys = (was = {}, now = {}) => ({
  added: Object.keys(now).filter((k) => !(k in was)),
  changed: Object.keys(now).filter((k) => k in was && was[k] !== now[k]),
  removed: Object.keys(was).filter((k) => !(k in now)),
});
const any = (d) => d.added.length + d.changed.length + d.removed.length > 0;

// What changed between two fingerprints.
export const diff = (was, now) => ({ types: keys(was.types, now.types), user: keys(was.user, now.user), skills: keys(was.skills, now.skills), brief: was.brief !== now.brief });

const home = (path) => (path.startsWith(`${homedir()}/`) ? `~/${relative(homedir(), path)}` : path);

// The bus types that changed, as `types` describe them now.
function typesSaid(d, types) {
  if (!any(d)) return [];
  const all = catalog(types);
  const lines = [];
  const now = [...d.added, ...d.changed];
  if (now.length) lines.push("Bus types new or changed (send catalog for every type as it is now):", ...all.filter((t) => now.includes(t.type)).map(typeLine));
  if (d.removed.length) lines.push(`Bus types gone: ${d.removed.join(", ")}.`);
  return lines;
}

// Whether profiles' skills ({ group: "all" | [names] }) give `key` (group:name).
const gives = (skills, key) => {
  const [group, name] = key.split(":");
  const pick = skills[group];
  return pick === "all" || (Array.isArray(pick) && pick.includes(name));
};

// What an agent is told: only what changed for it, given its profiles' skills and its slot; null when nothing did.
export function agentNotice(d, { slot, skills, where }) {
  const s = parseSlot(slot);
  const lines = typesSaid(d.types, TYPES);
  const changed = d.skills.changed.filter((k) => gives(skills, k));
  const added = d.skills.added.filter((k) => gives(skills, k));
  const removed = d.skills.removed.filter((k) => gives(skills, k));
  if (changed.length) lines.push(`Skills changed: ${changed.join(", ")}. Reread each with your Skill tool before you next follow it.`);
  if (added.length) lines.push(`Skills new to you, which your Skill tool lists only after a restart: ${added.map((k) => `${k} (read ${home(where[k].path)})`).join(", ")}.`);
  if (removed.length) lines.push(`Skills gone: ${removed.join(", ")}; don't follow them.`);
  if (d.brief) lines.push(`Your brief changed; it now reads:\n${brief(s.repo, s.track)}`);
  return lines.length ? ["What Coordinator gives you changed; carry on with it, no restart needed.", ...lines].join("\n") : null;
}

// What the console is told: its bus types that changed; null when none did.
export function consoleNotice(d) {
  const lines = typesSaid(d.user, USER_TYPES);
  return lines.length ? ["Coordinator's bus changed; carry on with it, no restart needed.", ...lines].join("\n") : null;
}

// The fingerprint taken again and, when it changed, kept in State with the console's notice, then each slot whose
// agent runs told what changed for it, by `send` (the hub's own message, which never starts or wakes a slot). A
// machine whose agents are told of changed shipped skills unpacks them first (`unpack`), so a reread finds them. The
// first fingerprint on a hub is kept without telling anyone. Says whether it changed and who was told.
export async function check({ send, unpack = (machine) => coordOn(machine, ["skills", "unpack-here"], 120), at = new Date().toISOString() }) {
  const { fingerprint, skills: where } = take();
  const log = hubLog();
  const d = log.locked(() => {
    const was = log.state().fingerprint ?? null;
    const same = was && JSON.stringify({ ...was, at: undefined }) === JSON.stringify(fingerprint);
    if (same) return false;
    const d = was ? diff(was, fingerprint) : null;
    const text = d && consoleNotice(d);
    log.append({ type: "fingerprint.changed", fingerprint: { ...fingerprint, at }, console: text ? { at, text } : null });
    return d;
  });
  if (!d) return { changed: d !== false, told: [] };
  const shipped = [...d.skills.added, ...d.skills.changed].some((k) => where[k]?.shipped);
  const unpacked = new Set();
  const told = [];
  for (const [slot, agent] of Object.entries(log.state().agents ?? {})) {
    const s = parseSlot(slot);
    if (!s) continue;
    let skills = {};
    try {
      skills = givenFor(s.repo, byName(s.repo) ?? s.repo).skills;
    } catch {}
    const text = agentNotice(d, { slot, skills, where });
    if (!text) continue;
    if (shipped && agent.machine && !isSelf(agent.machine) && !unpacked.has(agent.machine)) {
      unpacked.add(agent.machine);
      try {
        unpack(agent.machine);
      } catch (e) {
        console.error(`unpacking skills on ${agent.machine}: ${e.message}`);
      }
    }
    await send({ from: { name: "coordinator" }, to: slot, message: text });
    told.push(slot);
  }
  return { changed: true, told };
}
