// Skills, as the old coordinator had them: installed for Claude on every machine (npx skills sources and
// marketplace plugins), read from what Claude has installed as groups, and given to an agent only as its profiles
// pick them. The hub keeps the list of installs and applies it to itself and every machine under it; each machine
// also has the skills Coordinator ships (Default and Extra), unpacked from skills-bundle.json (beside coord) into its
// state folder.
// Run by Node on the hub and on each machine, never loaded by the mod.

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { hubLog, hubState } from "./hub-log.js";
import * as machines from "./machines.js";
import { exclusive, waitWhile } from "./lock.js";
import { live } from "./install-code.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIPPED = { default: "Default", extra: "Extra" };

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// A group's name from where it came from: lowercase words joined by dashes.
export const groupName = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// The skill in a folder: its name the folder's, its description from its SKILL.md.
function skillAt(path, name) {
  const text = readFileSync(join(path, "SKILL.md"), "utf8");
  let description = text.match(/^description:\s*(.*)$/m)?.[1].trim() ?? "";
  try {
    if (description.startsWith('"')) description = JSON.parse(description);
  } catch {}
  return { name, description, path };
}

// Every skill folder directly in a folder, following links.
function skillsUnder(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((n) => !n.startsWith(".")).filter((n) => {
    try {
      return statSync(join(folder, n)).isDirectory() && existsSync(join(folder, n, "SKILL.md"));
    } catch {
      return false;
    }
  }).map((n) => skillAt(join(folder, n), n)).sort((a, b) => a.name.localeCompare(b.name));
}

// The shipped skills unpacked into coord's state folder, once per bundle: their folder.
export function unpack() {
  const bundle = join(HERE, "skills-bundle.json");
  const dir = join(homedir(), ".local/state/coordinator/skills-shipped");
  if (!existsSync(bundle)) return dir;
  const text = readFileSync(bundle, "utf8");
  const sum = createHash("sha256").update(text).digest("hex");
  if (readJson(join(dir, ".sum.json"))?.sum === sum) return dir;
  rmSync(dir, { recursive: true, force: true });
  for (const [path, f] of Object.entries(JSON.parse(text).files)) {
    const to = join(dir, path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, f.text);
    if (f.x) chmodSync(to, 0o755);
  }
  writeFileSync(join(dir, ".sum.json"), JSON.stringify({ sum }));
  return dir;
}

// The groups an agent's profiles pick from, as this machine has them: the shipped ones, then one per npx skills
// source (~/.agents/.skill-lock.json) and per marketplace plugin (~/.claude/plugins/installed_plugins.json).
// [{ name, title, kind, origin, skills: [{ name, description, path }] }].
export function groups(home = homedir()) {
  const shipped = unpack();
  const out = Object.entries(SHIPPED).map(([kind, title]) => ({ name: kind, title: `${title}, shipped`, kind, origin: "coordinator", skills: skillsUnder(join(shipped, kind)) }));
  const lock = readJson(join(home, ".agents", ".skill-lock.json"));
  const bySource = new Map();
  for (const [name, entry] of Object.entries(lock?.skills ?? {})) {
    const path = [join(home, ".claude", "skills", name), join(home, ".agents", "skills", name)].find((p) => existsSync(join(p, "SKILL.md")));
    if (path && entry?.source) bySource.set(entry.source, [...(bySource.get(entry.source) ?? []), skillAt(path, name)]);
  }
  for (const [origin, skills] of bySource) out.push({ name: groupName(origin), title: origin, kind: "npx", origin, skills: skills.sort((a, b) => a.name.localeCompare(b.name)) });
  const installed = readJson(join(home, ".claude", "plugins", "installed_plugins.json"));
  for (const [origin, installs] of Object.entries(installed?.plugins ?? {})) {
    const at = installs.at(-1)?.installPath;
    const skills = at ? skillsUnder(join(at, "skills")) : [];
    if (skills.length) out.push({ name: groupName(origin.split("@")[0]), title: origin, kind: "plugin", origin, skills });
  }
  return out;
}

// --- The hub's list of installs ---------------------------------------------------------------------------------

// What was typed as an install: { kind: "plugin", source: "plugin@org/repo", plugin, marketplace } or
// { kind: "npx", source }; else null.
export function parse(text) {
  const t = String(text ?? "").trim();
  const plugin = /^([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)$/.exec(t);
  if (plugin) return { kind: "plugin", source: t, plugin: plugin[1], marketplace: plugin[2] };
  if (/^[^\s@'"`$;|&<>]+$/.test(t)) return { kind: "npx", source: t };
  return null;
}

export const list = () => hubState().skills ?? [];
const status = () => hubState().skillsStatus ?? {};

function save(installs) {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't the hub.", 6);
  hubLog().append({ type: "skills.set", installs });
}

const setStatus = (source, machine, state) => hubLog().append({ type: "skills.status", source, machine, state: state === null ? null : { ...state, at: Date.now() } });

// Every machine skills go on: each one agents run on (switched on in Settings, Hub, Machines).
const everywhere = () => machines.agentMachines();

// Added to the list, then installed everywhere in the background.
export const add = (text) => hubLog().locked(() => add_(text));
function add_(text) {
  const install = parse(text);
  if (!install) throw new Refusal(`${text} isn't something to install: an npx skills source (org/repo), or plugin@org/marketplace-repo.`, 2);
  if (list().some((i) => i.source === install.source)) return { install, added: false };
  save([...list(), install]);
  for (const m of everywhere()) setStatus(install.source, m, { state: "installing" });
  syncSoon();
  return { install, added: true };
}

// Taken off the list, then uninstalled everywhere in the background.
export const remove = (source) => hubLog().locked(() => remove_(source));
function remove_(source) {
  const install = list().find((i) => i.source === source);
  if (!install) throw new Refusal(`${source} isn't on the hub's list of skills.`, 3);
  save(list().filter((i) => i.source !== source));
  setStatus(source, null, null);
  spawn(process.execPath, [live("hub/hub-run.js"), "skills", "uninstall-everywhere", JSON.stringify(install)], { detached: true, stdio: "ignore" }).unref();
  return { install, removed: true };
}

// What Settings shows: the shipped groups, each install with its group and how every machine has it.
export function view() {
  const gs = groups();
  const st = status();
  const ms = everywhere();
  return {
    shipped: gs.filter((g) => g.kind === "default" || g.kind === "extra").map((g) => ({ name: g.name, title: SHIPPED[g.kind], skills: g.skills.map((s) => s.name) })),
    installs: list().map((i) => {
      const g = gs.find((x) => (i.kind === "plugin" ? x.kind === "plugin" && x.origin.startsWith(`${i.plugin}@`) : x.kind === "npx" && x.origin === i.source));
      return { ...i, group: g?.name ?? null, skills: g?.skills.length ?? 0, machines: Object.fromEntries(ms.map((m) => [m, st[i.source]?.[m] ?? { state: "missing" }])) };
    }),
    groups: gs.map((g) => ({ name: g.name, title: g.title, kind: g.kind, skills: g.skills.map((s) => s.name), about: Object.fromEntries(g.skills.map((s) => [s.name, s.description ?? ""])) })),
  };
}

// --- Installing, on one machine and everywhere ------------------------------------------------------------------

// Runs a command as the user's own shell there would (an interactive login shell, so npx and claude are found);
// COORD_SHELL names another (tests use one that runs the command as it is).
function shell(script, args) {
  const sh = process.env.COORD_SHELL || userInfo().shell || process.env.SHELL || "/bin/sh";
  try {
    execFileSync(sh, ["-lic", script, "sh", ...args], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    throw new Error(reason(`${e.stdout ?? ""}\n${e.stderr ?? ""}`) ?? e.message);
  }
}

// Why a command failed, from what it printed (npx skills says it on stdout, in color, with spinners): a line naming
// its error code when there is one, else the last line that says something.
export function reason(output) {
  const lines = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).map((l) => l.replace(/^[\s│■◇└┌◒◐◓◑]+/, "").trim()).filter(Boolean);
  return lines.find((l) => /\[[A-Z][A-Z_]+\]/.test(l)) ?? lines.filter((l) => !/^(Canceled|Installation failed)$/.test(l)).pop() ?? null;
}

const marketplaceName = (repo) => {
  const known = readJson(join(homedir(), ".claude", "plugins", "known_marketplaces.json")) ?? {};
  return Object.entries(known).find(([, m]) => String(m?.source?.repo ?? "").toLowerCase() === repo.toLowerCase())?.[0] ?? null;
};

// The install made on this machine.
export function installHere(install) {
  if (install.kind === "npx") return shell(`npx -y skills add "$1" -g -a claude-code -s '*' -y`, [install.source]);
  if (!marketplaceName(install.marketplace)) shell(`claude plugin marketplace add "$1"`, [install.marketplace]);
  const name = marketplaceName(install.marketplace);
  if (!name) throw new Error(`claude didn't add the marketplace ${install.marketplace}`);
  shell(`claude plugin install "$1" --scope user`, [`${install.plugin}@${name}`]);
}

// The install taken off this machine.
export function uninstallHere(install) {
  if (install.kind === "npx") {
    const lock = readJson(join(homedir(), ".agents", ".skill-lock.json"));
    const names = Object.entries(lock?.skills ?? {}).filter(([, e]) => e?.source === install.source).map(([n]) => n);
    if (names.length) shell(`npx -y skills remove -g -y "$@"`, names);
    return;
  }
  const name = marketplaceName(install.marketplace);
  if (name) shell(`claude plugin uninstall "$1" --scope user`, [`${install.plugin}@${name}`]);
}

// Each install made on every machine that lacks it (through coord there; the hub's own computer directly), one sync at
// a time: one that finds another running waits for it, then runs itself, since the other may have found nothing left
// just before an install was added. A failed try begun since this sync was asked for (`asked`, ms) already answers it, so
// it isn't made again; one begun before that is.
export async function sync(asked = Date.now()) {
  const lock = join(HUB, "skills-sync.lock");
  const work = async () => {
    const tried = new Set();
    for (;;) {
      const st = status();
      const settled = (s) => s?.state === "ok" || (s?.state === "failed" && s.began >= asked);
      const todo = everywhere().flatMap((m) => list().filter((i) => !settled(st[i.source]?.[m]) && !tried.has(`${m} ${i.source}`)).map((i) => [m, i]));
      if (!todo.length) return;
      for (const [m, install] of todo) {
        tried.add(`${m} ${install.source}`);
        const began = Date.now();
        setStatus(install.source, m, { state: "installing" });
        try {
          await machines.coordOn(m, ["skills", "install-here", JSON.stringify(install)]);
          setStatus(install.source, m, { state: "ok" });
        } catch (e) {
          setStatus(install.source, m, { state: "failed", error: String(e?.message ?? e), began });
        }
      }
    }
  };
  const wait = () => waitWhile(lock, { stale: 30 * 60_000, max: 30 * 60_000 });
  while (!(await exclusive(lock, { stale: 30 * 60_000 }, work, wait)));
}

// The install taken off every machine.
export async function uninstallEverywhere(install) {
  for (const m of everywhere()) {
    try {
      await machines.coordOn(m, ["skills", "uninstall-here", JSON.stringify(install)]);
    } catch {}
  }
}

// sync() in a process of its own, so the call that asked returns at once; one at a time. It's told when it was asked
// for, since it may start, or get its turn, only after another sync has done its work.
export function syncSoon() {
  spawn(process.execPath, [live("hub/hub-run.js"), "skills", "sync", String(Date.now())], { detached: true, stdio: "ignore" }).unref();
}
