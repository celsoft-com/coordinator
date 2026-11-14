// The machines under the hub: each added to the hub's own herdr-core (reached with the hub's SSH key, its host keys
// given by the user's mod, never trusted blind), and coord kept there exactly as the hub has it.
// Run by Node on the hub, never loaded by the mod.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { HC } from "./hc.js";
import { Refusal } from "./refusal.js";
import { hubSettings } from "./hub-settings.js";
import { hubLog } from "./hub-log.js";
import { SHIM } from "./shared.js";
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

// The files coord is: every one in the hub's own copy, by path under it, with its hash.
export function files() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.name !== ".installing") out.push(relative(HERE, path));
    }
  };
  walk(HERE);
  const files = out.filter((p) => p !== "bin/coord" && p !== "package.json").sort().map((path) => ({ path, text: readFileSync(join(HERE, path), "utf8") }));
  // coord's launcher and its package, always, whatever the hub's own copy holds.
  return [...files, { path: "bin/coord", text: SHIM }, { path: "package.json", text: '{ "type": "module" }\n' }].map((f) => ({ ...f, sum: createHash("sha256").update(f.text).digest("hex") }));
}

// A file of coord's, as the mod names one: a module or data file beside coord.js, its launcher, or its package.
const CODE_FILE = /^(bin\/coord|package\.json|[a-z0-9-]+\.(js|json))$/;

// The hub's own coord made the mod's copy (`sent`: [{ path, text }], the mod's whole copy, from its input): each file
// that differs written, marked installing meanwhile, so the hub's server sees new code and restarts on it at its next
// request. { changed: [paths] }.
export function writeOwn(sent) {
  const bad = sent.find((f) => !CODE_FILE.test(f.path ?? "") || typeof f.text !== "string");
  if (bad) throw new Refusal(`${bad.path} isn't one of coord's files.`, 2);
  const mine = new Map(files().map((f) => [f.path, f.text]));
  const changed = sent.filter((f) => mine.get(f.path) !== f.text);
  if (!changed.length) return { changed: [] };
  const mark = join(HERE, ".installing");
  writeFileSync(mark, "");
  try {
    for (const f of changed) {
      mkdirSync(dirname(join(HERE, f.path)), { recursive: true });
      writeFileSync(join(HERE, f.path), f.text, { mode: f.path.startsWith("bin/") ? 0o755 : 0o644 });
    }
  } finally {
    rmSync(mark, { force: true });
  }
  return { changed: changed.map((f) => f.path) };
}

// Prints "sum path" for each file of coord there (shasum or sha256sum, whichever it has).
const SUMS = `cd "$HOME/$1" 2>/dev/null || exit 0
for f in $(find . -type f ! -name .installing | sed 's|^\\./||'); do
  s=$( (command -v sha256sum >/dev/null && sha256sum "$f" || shasum -a 256 "$f") | cut -d' ' -f1); echo "$s $f"
done`;
// Writes stdin to $HOME/$1/$2 (a bin/ file runnable).
const WRITE = `f="$HOME/$1/$2"; mkdir -p "$(dirname "$f")" && cat > "$f" && case "$2" in bin/*) chmod +x "$f";; esac`;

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

// What differs between the hub's coord and a machine's, from the machine's sums ("sum path" lines).
const differing = (sums) => {
  const have = new Map(sums.split("\n").filter(Boolean).map((l) => l.split(" ").reverse()));
  return files().filter((f) => have.get(f.path) !== f.sum);
};
const MARK = `mkdir -p "$HOME/$1" && touch "$HOME/$1/.installing"`;
const UNMARK = `rm -f "$HOME/$1/.installing"`;

// coord there made exactly the hub's: changed files written, marked installing meanwhile. { changed: [paths] }.
export function update(name) {
  const changed = differing(on(name, SUMS, [COORD_HOME]));
  if (!changed.length) return { changed: [] };
  on(name, MARK, [COORD_HOME]);
  try {
    for (const f of changed) on(name, WRITE, [COORD_HOME, f.path], f.text);
  } finally {
    on(name, UNMARK, [COORD_HOME]);
  }
  return { changed: changed.map((f) => f.path) };
}

// The same, never holding up the process that asks (the hub's server).
async function updateAsync(name) {
  const changed = differing(await onAsync(name, SUMS, [COORD_HOME]));
  if (!changed.length) return { changed: [] };
  await onAsync(name, MARK, [COORD_HOME]);
  try {
    for (const f of changed) await onAsync(name, WRITE, [COORD_HOME, f.path], f.text);
  } finally {
    await onAsync(name, UNMARK, [COORD_HOME]).catch(() => null);
  }
  return { changed: changed.map((f) => f.path) };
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
      return execFileSync(process.execPath, [join(HERE, "coord.js"), ...args], { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], timeout: timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024 });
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
