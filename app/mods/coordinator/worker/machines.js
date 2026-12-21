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

// One way to run a program for the machines: never holding up the process that asks, its stdout, or an Error saying
// what went wrong (its own output whole, herdr-core's refusal by its message), with the program's exit code as `code`.
const run = (program, args, { input, timeoutSeconds = 600 } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(program, args, { encoding: "utf8", timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) => {
      if (!e) return resolve(stdout);
      const said = String(stderr || stdout || e.message).trim();
      let message = said;
      try {
        message = JSON.parse(said).error?.message ?? message;
      } catch {}
      reject(Object.assign(new Error(message), { code: typeof e.code === "number" ? e.code : 1 }));
    });
    // A program that doesn't read its input may have ended before it's written.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
const hc = (args, options) => run(HC, args, options);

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
export const list = async () => JSON.parse(await hc(["machine", "ls", "--json"])).machines ?? [];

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
export async function add(name, target, hostKeys) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name ?? "")) throw new Refusal(`${name} isn't a machine name.`, 2);
  const there = (await list()).find((m) => m.name === name);
  if (!there) {
    trustHost(target, hostKeys);
    try {
      await hc(["machine", "add", "--json", "--install", "--name", name, target]);
    } catch (e) {
      throw new Refusal(`herdr-core here couldn't add ${name} (${target}): ${e.message}`, 3);
    }
  }
  return { name, added: !there, ...(await update(name)) };
}

// A machine agents run on removed: forgotten by the hub's herdr-core (its terminals keep running there; the hub's
// own computer is never in it), and out of the hub's State with everything tied to it (state.js machine.removed).
export async function remove(name) {
  if (!isSelf(name) && (await list()).some((m) => m.name === name)) await hc(["machine", "rm", name]);
  hubLog().append({ type: "machine.removed", machine: name });
  return { name, removed: true };
}

// A plain sh script run on a machine, coord or not (the hub's own computer directly): its output. For what must work
// before coord can run there, such as the setup check finding Node missing.
export function shellOn(name, script, args = [], timeoutSeconds = 120) {
  if (isSelf(name)) return run("sh", ["-c", script, "sh", ...args], { timeoutSeconds });
  return hc(["exec", "--on", name, "--timeout", String(timeoutSeconds), "--", "sh", "-c", script, "sh", ...args], { timeoutSeconds: timeoutSeconds + 30 });
}

// The hub's own coord on a machine, by rsync over the hub's SSH key (every machine under the hub has it): when the
// machine's version isn't the hub's, `shared/` and `worker/` of the hub's current Version are mirrored into `code/` in
// coord's home there (only what differs sent, what the hub's copy doesn't have deleted), then `current` pointed at
// `code/` and `bin/coord` written.
const SSH_OPTIONS = ["-o", "BatchMode=yes"];
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const remote = (script, args = []) => ["sh", "-c", quote(script), "sh", ...args.map(quote)].join(" ");
const targetOf = async (name) => {
  const target = (await list()).find((m) => m.name === name)?.target;
  if (!target) throw new Refusal(`${name} isn't one of the hub's machines.`, 2);
  return target;
};
// coord's home there ($1) made ready to run its code/: its package.json, `current` and the launcher ($3, $2); what
// versions before managed scripts left (the coord-secrets launcher, the copies of Repo Secrets the hub gave it) removed.
const SETUP = `h="$HOME/$1"; mkdir -p "$h/bin"
printf %s "$3" > "$h/code/package.json"
[ "$(readlink "$h/current")" = code ] || ln -sfn code "$h/current"
printf %s "$2" | cmp -s - "$h/bin/coord" 2>/dev/null || { printf %s "$2" > "$h/bin/.coord.new" && chmod +x "$h/bin/.coord.new" && mv -f "$h/bin/.coord.new" "$h/bin/coord"; }
rm -f "$h/bin/coord-secrets"; rm -rf "$HOME/.local/state/coordinator/secrets"`;

// A machine's coord made the hub's, by version: its version.json read there first, and only when it isn't the hub's
// (or `force`: coord there couldn't start) `shared/` and `worker/` rsynced, then `current` and the launcher set up.
// { updated }.
const VERSION = `cat "$HOME/$1/code/shared/version.json" 2>/dev/null; exit 0`;
export async function update(name, force = false) {
  const target = await targetOf(name);
  const root = liveRoot();
  const ssh = (script, args) => run("ssh", [...SSH_OPTIONS, target, remote(script, args)], { timeoutSeconds: 300 });
  if (!force && (await ssh(VERSION, [COORD_HOME])).trim() === readFileSync(join(root, "shared/version.json"), "utf8").trim()) return { updated: false };
  const code = `${COORD_HOME}/code`;
  await run("rsync", ["-a", "-c", "--delete", "--delay-updates", "-e", `ssh ${SSH_OPTIONS.join(" ")}`, `--rsync-path=mkdir -p ${code} && rsync`, join(root, "shared"), join(root, "worker"), `${target}:${code}/`], { timeoutSeconds: 300 });
  await ssh(SETUP, [COORD_HOME, SHIM, PACKAGE]);
  return { updated: true };
}

// A command run in the user's own login shell on a machine (COORD_SHELL: another shell, for tests), from the hub's SSH
// login there (the hub's own computer directly), so it runs as the user would in a shell there, whatever login
// herdr-core keeps: its output, or an error with the last thing it said.
const IN_LOGIN = `s="\${COORD_SHELL:-\${SHELL:-/bin/sh}}"; exec "$s" -lic "$1" </dev/null`;
export async function loginShellOn(name, command, timeoutSeconds = 120) {
  if (isSelf(name)) return run("sh", ["-c", IN_LOGIN, "sh", command], { timeoutSeconds });
  return run("ssh", [...SSH_OPTIONS, await targetOf(name), remote(IN_LOGIN, [command])], { timeoutSeconds });
}

// herdr-core's core on a machine restarted from the hub's SSH login, a healthy one: herdr-core gives new terminals the
// login of whoever restarts it, and retires the old login's holders without ending their programs. (A core started in
// a desktop login keeps that login after logout, when nothing it starts can look up its user or reach the keychain.)
const RESTART = `hc=$(command -v hc || echo "$HOME/.local/bin/hc"); exec "$hc" server restart`;
export const restartCore = async (name) => {
  await run("ssh", [...SSH_OPTIONS, await targetOf(name), remote(RESTART)], { timeoutSeconds: 120 });
};

// The machines this process has found on its own version (a server restarts on a new one, so it checks again then),
// each made current once at a time however many ask meanwhile; one where coord fails to start is copied to at once.
const checked = new Set();
const making = new Map();
const makeCurrent = (name, force = false) => {
  if (!force && checked.has(name)) return Promise.resolve();
  if (!making.has(name)) making.set(name, update(name, force).then(() => checked.add(name)).finally(() => making.delete(name)));
  return making.get(name);
};
// A coord there that couldn't start at all (no launcher, or code that doesn't load), as opposed to one that ran and
// refused.
const unstartable = (e) => e.code === 127 || /SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find module|does not provide an export/.test(e.message);
const COORD = 'c="$HOME/$1/bin/coord"; shift; exec "$c" "$@"';

// coord run on a machine under the hub (herdr-core allows it at most 600 seconds), its coord made the hub's first, the
// hub's own computer's directly: its output, or an error saying what went wrong (coord's own refusal whole, since a
// failed script's output is what says why; herdr-core's by its message), with its exit code as `code`. `input` is given
// on its stdin (how anything secret reaches a machine: never on a command line).
export async function coordOn(name, args, timeoutSeconds = 600, input) {
  if (isSelf(name)) return run(process.execPath, [live("worker/coord.js"), ...args], { input, timeoutSeconds });
  const seconds = Math.min(timeoutSeconds, 600);
  const once = () => hc(["exec", ...(input === undefined ? [] : ["-i"]), "--on", name, "--timeout", String(seconds), "--", "sh", "-c", COORD, "sh", COORD_HOME, ...args], { input, timeoutSeconds: seconds + 30 });
  await makeCurrent(name);
  try {
    return await once();
  } catch (e) {
    if (!unstartable(e)) throw e;
    await makeCurrent(name, true);
    return once();
  }
}

// coord made current on every machine under the hub: { [name]: { updated } | { error } }.
export async function updateAll() {
  const out = {};
  for (const m of await list()) {
    try {
      out[m.name] = await update(m.name);
    } catch (e) {
      out[m.name] = { error: e.message.split("\n").pop() };
    }
  }
  return out;
}
