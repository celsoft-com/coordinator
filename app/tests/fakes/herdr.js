// A fake of Herdr's herdr module: state a test sets on `fake`, commands it records, and exec that runs
// real programs with each machine's own scratch home (fake.homes[machine ?? ""]).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export const fake = {
  shared: {},
  machines: [{ name: null, layout: "ready" }],
  spaces: [],
  agents: [],
  terminals: [],
  layout: { id: "root", children: [] },
  homes: {},
  appHome: "/tmp/fake-app-home",
  runs: [],
  notes: [],
  overlays: [],
  props: {},
  // A test may replace exec, or answer some calls itself and pass the rest to realExec.
  exec: null,
  // Machines whose coord already matches the mod's: its install there finds every file the same.
  coordCurrent: [],
  knownAgents: null,
};

export function realExec(cmd, args = [], { on = null, timeout = 30000 } = {}) {
  const home = fake.homes[on ?? ""];
  try {
    const stdout = execFileSync(cmd, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...(home ? { HOME: home } : {}) } });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return { code: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e.message) };
  }
}

const SAME = 'f="$HOME/$1"; printf %s "$2" | cmp -s - "$f" 2>/dev/null';
export const exec = async (cmd, args, opts) => {
  if (fake.coordCurrent.includes(opts?.on) && (args ?? []).includes(SAME)) return { code: 0, stdout: "", stderr: "" };
  return (fake.exec ?? realExec)(cmd, args, opts ?? {});
};
export const hc = async (args) => (fake.hc ? fake.hc(args) : { code: 0, stdout: "", stderr: "" });
export const shared = (k) => fake.shared[k];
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
export const settings = () => ({ font_family: "Mono" });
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
export const closeOverlay = () => null;
export const knownAgents = async (o) => (fake.knownAgents ? fake.knownAgents(o) : []);
export const watchFolder = () => Promise.reject(new Error("no watching in tests"));
export const readTextFile = async (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
export const writeTextFile = async () => null;
export const ensureDir = (p) => mkdirSync(dirname(p), { recursive: true });
