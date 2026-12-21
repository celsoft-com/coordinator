// A fake of Herdr's herdr module: state a test sets on `fake`, commands it records, and exec that runs
// real programs with each machine's own scratch home (fake.homes[machine ?? ""]).
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Herdr gives every mod a localStorage of its own, kept across restarts: here one Map for the run.
const stored = new Map();
globalThis.localStorage = {
  getItem: (k) => (stored.has(k) ? stored.get(k) : null),
  setItem: (k, v) => stored.set(k, String(v)),
  removeItem: (k) => stored.delete(k),
  clear: () => stored.clear(),
};

export const fake = {
  shared: {},
  machines: [{ name: null, layout: "ready" }],
  spaces: [],
  agents: [],
  terminals: [],
  layout: { id: "root", children: [] },
  homes: {},
  appHome: join(process.env.HOME, "fake-app-home"),
  runs: [],
  notes: [],
  overlays: [],
  props: {},
  // A test may replace exec, or answer some calls itself and pass the rest to realExec.
  exec: null,
  // Machines whose coord already matches the mod's: its install there answered at once.
  coordCurrent: [],
  knownAgents: null,
  // A folder of a test's own stand-ins (its own hc), put before the refusing one.
  bin: null,
};

// A stand-in hc that refuses everything, first on every machine's PATH: a coord a test runs there must never reach
// the real herdr-core (it would start or replace the real hub's server, named coordinator like its own).
const STAND_IN = mkdtempSync(join(tmpdir(), "coord-test-hc-"));
writeFileSync(join(STAND_IN, "hc"), "#!/bin/sh\necho 'no herdr-core in tests' >&2\nexit 1\n");
chmodSync(join(STAND_IN, "hc"), 0o755);
// The home of a machine a test gives none: never the user's own, where coord's real install lives.
const NO_HOME = mkdtempSync(join(tmpdir(), "coord-test-home-"));
process.on("exit", () => [STAND_IN, NO_HOME].forEach((d) => rmSync(d, { recursive: true, force: true })));

// `env` (helpers.js env(home)) is what the command runs with, as a test's own commands there do.
export function realExec(cmd, args = [], { on = null, timeout = 30000, input, env = process.env } = {}) {
  const home = fake.homes[on ?? ""] ?? NO_HOME;
  const first = fake.bin ? `${fake.bin}:${STAND_IN}` : STAND_IN;
  // machine.js runs commands as `sh -c '…PATH="$1:$PATH"…' sh <the user's PATH> …`: the stand-in goes first there too.
  const argv = cmd === "sh" && args[0] === "-c" && String(args[1]).includes('PATH="$1:$PATH"') ? [...args.slice(0, 3), `${first}:${args[3] ?? ""}`, ...args.slice(4)] : args;
  try {
    const stdout = execFileSync(cmd, argv, { encoding: "utf8", timeout, input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...env, PATH: `${first}:${env.PATH}`, ...(home ? { HOME: home } : {}) } });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return { code: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e.message) };
  }
}

// A machine whose coord is already the mod's: asked for its version (bootstrap.js installCoord), it answers the app's
// own mod's, intact, so nothing is sent.
// machine.js sh runs its script as `sh -c <wrapper> sh <PATH> <script> …`: the script, not a file's text given to one.
const asksVersion = (args) => String(args?.[4] ?? "").includes('install-code.js" --check "$c"');
export const exec = async (cmd, args, opts) => {
  if (fake.coordCurrent.includes(opts?.on) && asksVersion(args)) return { code: 0, stdout: `${readFileSync(join(fake.appHome, "mods/coordinator/shared/version.json"), "utf8")}\n--\ncurrent\n`, stderr: "" };
  return (fake.exec ?? realExec)(cmd, args, opts ?? {});
};
export const hc = async (args) => (fake.hc ? fake.hc(args) : { code: 0, stdout: "", stderr: "" });
export const shared = (k) => fake.shared[k];
// The mod's own commands: each nextCommand() waits for a test to give one with fake.command(name).
const waiting = [];
export const nextCommand = () => new Promise((resolve) => waiting.push(resolve));
fake.command = (name) => waiting.splice(0).forEach((resolve) => resolve(name));
export const setShared = (k, v) => {
  fake.shared[k] = v;
  return null;
};
export const machines = () => fake.machines;
export const spaces = () => fake.spaces;
export const panes = () => fake.panes ?? [];
export const agents = () => fake.agents;
export const terminals = () => fake.terminals;
export const layout = () => fake.layout;
export const focused = () => fake.focused ?? null;
export const theme = () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `#${k}` : undefined) });
export const settings = () => ({ font_family: "Mono", zoom: fake.zoom ?? 1 });
export const window = () => ({ platform: "macos" });
export const props = () => fake.props;
export const appHome = () => fake.appHome;
export const home = () => fake.homes[""] ?? "/tmp";
export const run = (name, args) => {
  fake.runs.push([name, args]);
  return null;
};
export const notify = (n) => {
  fake.notes.push(n);
  return "note";
};
export const openOverlay = (spec) => {
  fake.overlays.push(spec);
  return "overlay";
};
// As Herdr's: the overlay to close is required, by its id.
export const closeOverlay = (...args) => {
  if (!args.length) throw new Error("`herdr.closeOverlay`: argument 1 is missing; 0 were passed");
  if (typeof args[0] !== "string") throw new TypeError(`\`herdr.closeOverlay\`: argument 1 must be a string, got ${args[0] === undefined ? "undefined" : args[0] === null ? "null" : typeof args[0]}`);
  fake.closed = [...(fake.closed ?? []), args[0]];
  return null;
};
export const knownAgents = async (o) => (fake.knownAgents ? fake.knownAgents(o) : []);
// A test gives batches of changed paths with fake.watching (a list of batches, then rejected: watching ends).
export const watchFolder = () => (fake.watching?.length ? new Promise((r) => setImmediate(() => r(fake.watching.shift()))) : Promise.reject(new Error("no watching in tests")));
export const readTextFile = async (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
// Herdr's writeTextFile, recorded (fake.written) and never written: a test reads what the mod would have written.
export const writeTextFile = async (path, text, expected) => {
  (fake.written ??= []).push({ path, text, expected });
  return null;
};
export const ensureDir = (p) => mkdirSync(dirname(p), { recursive: true });
