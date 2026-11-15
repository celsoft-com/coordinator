// The machines under the hub: each added to the hub's own herdr-core (reached with the hub's SSH key, its host keys
// given by the user's mod, never trusted blind), and coord kept there exactly as the hub has it.
// Run by Node on the hub, never loaded by the mod.

import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { HC } from "./hc.js";
import { Refusal } from "./refusal.js";
import { hubSettings } from "./hub-settings.js";
import { hubLog } from "./hub-log.js";
import { PACKAGE, SHIM } from "../shared/shared.js";
import { live, liveRoot } from "./install-code.js";
import { HUB } from "./issues.js";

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

// A plain sh script run on a machine, coord or not (the hub's own computer directly): its output. For what must work
// before coord can run there, such as the setup check finding Node missing.
export function shellOn(name, script, args = [], timeoutSeconds = 120) {
  if (isSelf(name)) return execFileSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutSeconds * 1000 });
  return run(["exec", "--on", name, "--timeout", String(timeoutSeconds), "--", "sh", "-c", script, "sh", ...args]);
}

// The hub's own coord on a machine, by rsync over the hub's SSH key (every machine under the hub has it): `shared/` and
// `worker/` of the hub's current Version mirrored into `code/` in coord's home there, only what differs sent and what
// the hub's copy doesn't have deleted, so a missing, partial or damaged copy is made the hub's by the same command
// that keeps it current; then `current` pointed at `code/` and `bin/coord` written, when they aren't already.
const SSH_OPTIONS = ["-o", "BatchMode=yes"];
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const remote = (script, args = []) => ["sh", "-c", quote(script), "sh", ...args.map(quote)].join(" ");
const targetOf = (name) => {
  const target = list().find((m) => m.name === name)?.target;
  if (!target) throw new Refusal(`${name} isn't one of the hub's machines.`, 2);
  return target;
};
// coord's home there ($1) made ready to run its code/: its package.json, `current` and the launcher ($3, $2).
const SETUP = `h="$HOME/$1"; mkdir -p "$h/bin"
printf %s "$3" > "$h/code/package.json"
[ "$(readlink "$h/current")" = code ] || ln -sfn code "$h/current"
printf %s "$2" | cmp -s - "$h/bin/coord" 2>/dev/null || { printf %s "$2" > "$h/bin/.coord.new" && chmod +x "$h/bin/.coord.new" && mv -f "$h/bin/.coord.new" "$h/bin/coord"; }`;

// rsync, then the setup, for a machine: [program, args] each.
function commands(name) {
  const target = targetOf(name);
  const root = liveRoot();
  const code = `${COORD_HOME}/code`;
  return [
    ["rsync", ["-a", "-c", "--delete", "--delay-updates", "-e", `ssh ${SSH_OPTIONS.join(" ")}`, `--rsync-path=mkdir -p ${code} && rsync`, join(root, "shared"), join(root, "worker"), `${target}:${code}/`]],
    ["ssh", [...SSH_OPTIONS, target, remote(SETUP, [COORD_HOME, SHIM, PACKAGE])]],
  ];
}
const failed = (e) => new Error(String(e.stderr || e.message).trim());

// coord there made exactly the hub's.
export function update(name) {
  try {
    for (const [program, args] of commands(name)) execFileSync(program, args, { stdio: ["ignore", "pipe", "pipe"], timeout: 300000 });
  } catch (e) {
    throw failed(e);
  }
  return { updated: true };
}

// The same, never holding up the process that asks (the hub's server).
async function updateAsync(name) {
  for (const [program, args] of commands(name))
    await new Promise((resolve, reject) => execFile(program, args, { timeout: 300000 }, (e, _out, stderr) => (e ? reject(failed(Object.assign(e, { stderr }))) : resolve())));
  return { updated: true };
}

// coord run on a machine under the hub (herdr-core allows it at most 600 seconds), its coord made the hub's first:
// its output, or an error saying what went wrong, herdr-core's own message when it refused.
// `input` is given on its stdin (how anything secret reaches a machine: never on a command line).
// When this process last made each machine's coord the hub's: it checks again after 10 minutes, and at once when coord
// there fails to start.
const AGAIN_MS = 10 * 60 * 1000;
const checked = new Map();
const due = (name) => Date.now() - (checked.get(name) ?? 0) >= AGAIN_MS;
// A coord there that couldn't start at all (no launcher, or code that doesn't load), as opposed to one that ran and
// refused.
const unstartable = (e) => e.status === 127 || e.code === 127 || /SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find module|does not provide an export/.test(String(e.stderr ?? e.message));
const COORD = 'c="$HOME/$1/bin/coord"; shift; exec "$c" "$@"';

export function coordOn(name, args, timeoutSeconds = 600, input) {
  if (isSelf(name)) {
    try {
      return execFileSync(process.execPath, [live("worker/coord.js"), ...args], { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
      throw Object.assign(new Error(String(e.stderr || e.message).trim()), { code: e.status ?? 1 });
    }
  }
  const once = () => run(["exec", ...(input === undefined ? [] : ["-i"]), "--on", name, "--timeout", String(Math.min(timeoutSeconds, 600)), "--", "sh", "-c", COORD, "sh", COORD_HOME, ...args], input);
  try {
    if (due(name)) {
      update(name);
      checked.set(name, Date.now());
    }
    try {
      return once();
    } catch (e) {
      if (!unstartable(e)) throw e;
      update(name);
      checked.set(name, Date.now());
      return once();
    }
  } catch (e) {
    // coord's own refusal, whole (a failed script's output is what says why); herdr-core's refusal is JSON.
    const said = String(e.stderr || e.stdout || e.message).trim();
    let message = said;
    try {
      message = JSON.parse(said).error?.message ?? message;
    } catch {}
    throw Object.assign(new Error(message), { code: e.status ?? e.code ?? 1 });
  }
}

// coordOn without holding up the hub's server while the machine answers: its stdout.
const making = new Map();
const makeCurrentAsync = (name, force = false) => {
  if (!force && !due(name)) return Promise.resolve();
  if (!making.has(name)) making.set(name, updateAsync(name).then(() => checked.set(name, Date.now())).finally(() => making.delete(name)));
  return making.get(name);
};

export async function coordOnAsync(name, args, timeoutSeconds = 60) {
  await makeCurrentAsync(name);
  const once = () =>
    new Promise((resolve, reject) =>
      execFile(HC, ["exec", "--on", name, "--timeout", String(Math.min(timeoutSeconds, 600)), "--", "sh", "-c", COORD, "sh", COORD_HOME, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) =>
        e ? reject(Object.assign(new Error(String(stderr || e.message).trim()), { code: e.code ?? 1, stderr })) : resolve(stdout)));
  try {
    return await once();
  } catch (e) {
    if (!unstartable(e)) throw e;
    await makeCurrentAsync(name, true);
    return once();
  }
}

// coord made current on every machine under the hub: { [name]: { updated } | { error } }.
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
