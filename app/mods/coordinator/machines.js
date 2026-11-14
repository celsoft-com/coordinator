// The machines under the hub: each added to the hub's own herdr-core (reached with the hub's SSH key, its host keys
// given by the user's mod, never trusted blind), and coord kept there exactly as the hub has it.
// Run by Node on the hub, never loaded by the mod.

import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HC } from "./hc.js";
import { Refusal } from "./refusal.js";
import { hubSettings } from "./hub-settings.js";
import { hubLog } from "./hub-log.js";
import { COORD_FILES, PACKAGE, RECEIVE } from "./shared.js";
import { codeId, liveDir } from "./install-code.js";
import { HUB } from "./issues.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SSH = () => join(homedir(), ".ssh");
const KEY = () => join(SSH(), "id_ed25519");
const COORD_HOME = ".local/share/coordinator";

const run = (args, input) =>
  execFileSync(HC, args, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });

// The hub's public SSH key, made the first time (ssh's own default, so herdr-core's ssh uses it as it is).
export function hubKey() {
  if (!existsSync(KEY())) {
    mkdirSync(SSH(), { recursive: true, mode: 0o700 });
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `coordinator-hub@${hostname().split(".")[0]}`, "-f", KEY()], { stdio: "ignore" });
  }
  return readFileSync(`${KEY()}.pub`, "utf8").trim();
}

const settings = () => hubSettings();

// The machines agents run on: exactly those the user switched on (Settings, Hub, Machines), by the names their
// Herdr knows them by. Being the hub has nothing to do with it: the hub's own computer is one only if switched on.
export const agentMachines = () => settings().machines ?? [];

// Whether a machine is the hub's own computer (its name in the user's Herdr, as the mod tells the hub): reached
// directly, never through herdr-core or SSH.
export const isSelf = (name) => (settings().self ?? null) === name;

// The hub's own computer's name among the machines ("" until the mod has told the hub).
export const selfName = () => settings().self ?? "";

// The machines in the hub's herdr-core: [{ name, target, via }].
export const list = () => JSON.parse(run(["machine", "ls", "--json"])).machines ?? [];

// How known_hosts names a target's host: host, or [host]:port.
export function hostOf(target) {
  const m = /^(?:[^@]+@)?(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(target ?? "");
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, "");
  return m[2] && m[2] !== "22" ? `[${host}]:${m[2]}` : host;
}

// The machine's host keys ("type key" lines, as its /etc/ssh/*.pub hold them) trusted for its host here.
export function trustHost(target, hostKeys) {
  const host = hostOf(target);
  if (!host) throw new Refusal(`${target} isn't an ssh target (host, user@host or user@host:port).`, 2);
  const keys = String(hostKeys ?? "").split("\n").map((l) => l.trim().split(/\s+/).slice(0, 2)).filter(([type, key]) => /^(ssh-|ecdsa-)/.test(type ?? "") && key);
  if (!keys.length) throw new Refusal(`No host keys for ${host}: the mod reads them from the machine's /etc/ssh.`, 2);
  const file = join(SSH(), "known_hosts");
  const known = existsSync(file) ? readFileSync(file, "utf8") : "";
  mkdirSync(SSH(), { recursive: true, mode: 0o700 });
  const add = keys.map(([type, key]) => `${host} ${type} ${key}`).filter((line) => !known.split("\n").includes(line));
  if (add.length) appendFileSync(file, `${known && !known.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`, { mode: 0o600 });
  return host;
}

// The machine added to the hub's herdr-core under the name the user's Herdr knows it by (hc there too), then
// coord made current there. Already there: only coord made current.
export function add(name, target, hostKeys) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name ?? "")) throw new Refusal(`${name} isn't a machine name.`, 2);
  const there = list().find((m) => m.name === name);
  if (!there) {
    trustHost(target, hostKeys);
    try {
      run(["machine", "add", "--json", "--install", "--name", name, target]);
    } catch (e) {
      throw new Refusal(`herdr-core here couldn't add ${name} (${target}): ${String(e.stderr || e.message).trim()}`, 3);
    }
  }
  return { name, added: !there, ...update(name) };
}

// A machine agents run on removed: forgotten by the hub's herdr-core (its terminals keep running there; the hub's
// own computer is never in it), and out of the hub's State with everything tied to it (state.js machine.removed).
export function remove(name) {
  if (!isSelf(name) && list().some((m) => m.name === name)) run(["machine", "rm", name]);
  hubLog().append({ type: "machine.removed", machine: name });
  return { name, removed: true };
}

// coord's files as the hub's own copy holds them ([{ path, text }]): its whole Version.
export const files = () => [...COORD_FILES.map((path) => ({ path, text: readFileSync(join(HERE, path), "utf8") })), { path: "package.json", text: PACKAGE }];

// The hub's own Version's id: what a machine's `current` is compared with.
const ownId = () => codeId(files());

// A copy of coord ([{ path, text }]) installed in the coord home on this computer, whole or not at all
// (install-code.js): { version, changed }. How the hub takes the mod's copy (`coord hub code`); its server sees a new
// Version current and restarts on it at its next request.
export function receive(sent) {
  try {
    return result(execFileSync("sh", ["-c", RECEIVE, "sh", COORD_HOME], { encoding: "utf8", input: JSON.stringify({ files: sent }), stdio: ["pipe", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }));
  } catch (e) {
    throw refused(e);
  }
}

const result = (stdout) => {
  const { id, changed } = JSON.parse(stdout.trim().split("\n").pop());
  return { version: id, changed };
};
const refused = (e) => {
  const said = String(e.stderr || e.message).trim();
  return said.startsWith("Not installed:") ? new Refusal(said, 2) : new Error(said);
};

// The id of the Version current on a machine (nothing when it has none yet).
const CURRENT = `l=$(readlink "$HOME/$1/current" 2>/dev/null) && basename "$l"; exit 0`;

const on = (name, script, args, input) => run(["exec", ...(input === undefined ? [] : ["-i"]), "--on", name, "--timeout", "120", "--", "sh", "-c", script, "sh", ...args], input);

// A plain sh script run on a machine, coord or not (the hub's own computer directly): its output. For what must work
// before coord can run there, such as the setup check finding Node missing.
export function shellOn(name, script, args = [], timeoutSeconds = 120) {
  if (isSelf(name)) return execFileSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutSeconds * 1000 });
  return run(["exec", "--on", name, "--timeout", String(timeoutSeconds), "--", "sh", "-c", script, "sh", ...args]);
}

// The same, never holding up the process that asks.
const onAsync = (name, script, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(HC, ["exec", ...(input === undefined ? [] : ["-i"]), "--on", name, "--timeout", "120", "--", "sh", "-c", script, "sh", ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) =>
      e ? reject(Object.assign(new Error(String(stderr || e.message).trim()), { stderr })) : resolve(stdout));
    if (input !== undefined) child.stdin.end(input);
  });

// coord there made exactly the hub's: the hub's Version installed there when another is current (one compare, then
// the whole copy at once). { version, changed }.
export function update(name) {
  const id = ownId();
  if (on(name, CURRENT, [COORD_HOME]).trim() === id) return { version: id, changed: false };
  try {
    return result(on(name, RECEIVE, [COORD_HOME], JSON.stringify({ files: files() })));
  } catch (e) {
    throw refused(e);
  }
}

// The same, never holding up the process that asks (the hub's server).
async function updateAsync(name) {
  const id = ownId();
  if ((await onAsync(name, CURRENT, [COORD_HOME])).trim() === id) return { version: id, changed: false };
  try {
    return result(await onAsync(name, RECEIVE, [COORD_HOME], JSON.stringify({ files: files() })));
  } catch (e) {
    throw refused(e);
  }
}

// coord run on a machine under the hub (herdr-core allows it at most 600 seconds), its coord made the hub's first:
// its output, or an error saying what went wrong, herdr-core's own message when it refused.
// `input` is given on its stdin (how anything secret reaches a machine: never on a command line).
// Machines whose coord this process has made the hub's, so it's checked once per process (a server restarts on
// new code, so it checks again then).
const current = new Set();
function makeCurrent(name) {
  if (current.has(name)) return;
  update(name);
  current.add(name);
}

export function coordOn(name, args, timeoutSeconds = 600, input) {
  if (isSelf(name)) {
    try {
      return execFileSync(process.execPath, [join(liveDir(HERE), "coord.js"), ...args], { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
      throw Object.assign(new Error(String(e.stderr || e.message).trim()), { code: e.status ?? 1 });
    }
  }
  try {
    makeCurrent(name);
    return run(["exec", ...(input === undefined ? [] : ["-i"]), "--on", name, "--timeout", String(Math.min(timeoutSeconds, 600)), "--", "sh", "-c", 'c="$HOME/$1/bin/coord"; shift; exec "$c" "$@"', "sh", COORD_HOME, ...args], input);
  } catch (e) {
    // coord's own refusal, whole (a failed script's output is what says why); herdr-core's refusal is JSON.
    const said = String(e.stderr || e.stdout || e.message).trim();
    let message = said;
    try {
      message = JSON.parse(said).error?.message ?? message;
    } catch {}
    throw Object.assign(new Error(message), { code: e.status ?? 1 });
  }
}

// coordOn without holding up the hub's server while the machine answers: its stdout.
const making = new Map();
const makeCurrentAsync = (name) => {
  if (current.has(name)) return Promise.resolve();
  if (!making.has(name)) making.set(name, updateAsync(name).then(() => current.add(name)).finally(() => making.delete(name)));
  return making.get(name);
};

export async function coordOnAsync(name, args, timeoutSeconds = 60) {
  await makeCurrentAsync(name);
  return new Promise((resolve, reject) =>
    execFile(HC, ["exec", "--on", name, "--timeout", String(Math.min(timeoutSeconds, 600)), "--", "sh", "-c", 'c="$HOME/$1/bin/coord"; shift; exec "$c" "$@"', "sh", COORD_HOME, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) =>
      e ? reject(Object.assign(new Error(String(stderr || e.message).trim()), { code: e.code ?? 1 })) : resolve(stdout)));
}

// coord made current on every machine under the hub: { [name]: { changed } | { error } }.
export function updateAll() {
  const out = {};
  for (const m of list()) {
    try {
      out[m.name] = update(m.name);
    } catch (e) {
      out[m.name] = { error: String(e.stderr || e.message).trim().split("\n").pop() };
    }
  }
  return out;
}
