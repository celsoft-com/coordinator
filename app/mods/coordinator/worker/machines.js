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
import { RUN_INSTALL, WITH_NODE } from "../shared/shared.js";
import { live, liveRoot, liveVersion } from "./install-code.js";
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

// The hub's own coord, copied to a machine over the hub's SSH key (every machine under the hub has it): checked
// there by the machine's own installer, and when it isn't the hub's Version, or isn't intact, `shared/` and `worker/`
// rsynced into a staging folder there and installed by that copy's installer (install-code.js), whole or not at all.
const SSH_OPTIONS = ["-o", "BatchMode=yes"];
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const remote = (script, args = []) => ["sh", "-c", quote(script), "sh", ...args.map(quote)].join(" ");
const targetOf = (name) => {
  const target = list().find((m) => m.name === name)?.target;
  if (!target) throw new Refusal(`${name} isn't one of the hub's machines.`, 2);
  return target;
};
// The Version current on a machine, when its installer finds it intact: its name, else nothing.
const CHECK = `${WITH_NODE}
c="$HOME/$1/current"; [ -f "$c/worker/install-code.js" ] || exit 0
node "$c/worker/install-code.js" --check "$c" 2>/dev/null; exit 0`;
const STAGE = `mkdir -p "$HOME/$1" && mktemp -d "$HOME/$1/.staging-XXXXXX"`;

const run_ = (program, args, timeoutSeconds) => execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 });
const runAsync = (program, args, timeoutSeconds) =>
  new Promise((resolve, reject) =>
    execFile(program, args, { encoding: "utf8", timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 }, (e, stdout, stderr) =>
      e ? reject(Object.assign(new Error(String(stderr || e.message).trim()), { stderr })) : resolve(stdout)));

// The steps of making a machine's coord the hub's, each run by `go` (sync or async): { version, changed }.
function* steps(name) {
  const target = targetOf(name);
  const want = liveVersion();
  if (((yield ["ssh", [...SSH_OPTIONS, target, remote(CHECK, [COORD_HOME])], 60]) ?? "").trim() === want) return { version: want, changed: false };
  const staged = (yield ["ssh", [...SSH_OPTIONS, target, remote(STAGE, [COORD_HOME])], 60]).trim();
  const root = liveRoot();
  yield ["rsync", ["-a", "--delete", "-c", "-e", `ssh ${SSH_OPTIONS.join(" ")}`, join(root, "shared"), join(root, "worker"), `${target}:${staged}/`], 300];
  const out = yield ["ssh", [...SSH_OPTIONS, target, remote(RUN_INSTALL, [COORD_HOME, staged])], 120];
  const { version, changed } = JSON.parse(out.trim().split("\n").pop());
  return { version, changed };
}
const refused = (e) => {
  const said = String(e.stderr || e.message).trim();
  return said.includes("Not installed:") ? new Refusal(said.slice(said.indexOf("Not installed:")), 2) : new Error(said);
};

// coord there made exactly the hub's: { version, changed }.
export function update(name) {
  const it = steps(name);
  let r = it.next();
  try {
    while (!r.done) r = it.next(run_(...r.value));
  } catch (e) {
    throw refused(e);
  }
  return r.value;
}

// The same, never holding up the process that asks (the hub's server).
async function updateAsync(name) {
  const it = steps(name);
  let r = it.next();
  try {
    while (!r.done) r = it.next(await runAsync(...r.value));
  } catch (e) {
    throw refused(e);
  }
  return r.value;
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

// coord made current on every machine under the hub: { [name]: { version, changed } | { error } }.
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
