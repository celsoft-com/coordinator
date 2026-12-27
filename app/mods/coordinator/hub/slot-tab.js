// A slot's tab: its one place in the user's Herdr, its Claude above with three quarters of the height and a shell in
// its worktree below (the Error Watcher's slot has its Watcher below instead). However the agent ends, the lower pane
// keeps the space and its tab open, and every start puts the agent back above it.
//
// The Herdr app puts a labelled terminal that joins a tab to the right of what it holds, at half the width, and has no
// command for a pane's share. But it keeps its layout as a document, herdr-app, in each machine's herdr-core (doc.get,
// doc.set, docs/labels.md there), shared by every screen and followed as it changes, whether the app is open or not.
// So the pair is arranged there, in the slot's own tab alone, before the terminals get the labels that would have the
// app place them itself. Run by Node on the hub, never loaded by the mod.

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { api, hc } from "../worker/hc.js";
import { report } from "../worker/errors.js";
import { lockedSync } from "../worker/lock.js";
import { isSelf } from "../worker/machines.js";
import { Refusal } from "../worker/refusal.js";
import { LABEL, agentSlotOf, isAgentStart, slotName, slotOfTerminal } from "../shared/shared.js";

export const SPACE = "herdr.space";
export const TAB = "herdr.tab";
const LAYOUT = "herdr-app";
const UPPER = 3;
const LOWER = 1;
// Writes tried over the app's own landing first.
const TRIES = 5;

const fresh = (prefix) => `${prefix}${randomBytes(16).toString("hex")}`;

// Every live terminal herdr-core lists, with its labels.
export const listing = () => JSON.parse(hc()).terminals ?? [];
// Every terminal herdr-core still knows, the finished ones too (until removed), which no listing of hc's gives with labels.
export const everyTerminal = () => api("terminal.list", { all: true }).terminals;

export const onMachine = (machine) => (t) => {
  const at = String(t.address ?? "");
  return isSelf(machine) ? !at.includes("/") : at.startsWith(`${machine}/`);
};
const localOf = (address) => String(address).split("/").pop();

// The slot's terminals on its machine: those its agent's start labelled, and those started in its worktree.
export const slotTerminals = (slot, machine, all = listing()) =>
  all.filter(onMachine(machine)).filter((t) => {
    const s = slotOfTerminal(t);
    return s && slotName(s.repo, s.group) === slot;
  });

const isWatcher = (t) => Boolean(t.labels?.[LABEL.watcher]);
const isLower = (t) => isWatcher(t) || Boolean(t.labels?.[LABEL.shell]);
// Nothing but the shell itself runs in it.
export const atRest = (t) => !t.status && t.foreground?.pid === t.pid;
const isShell = (t) => !t.status && !isAgentStart(t.argv) && !t.labels?.[LABEL.agent] && /^-?(sh|bash|zsh|fish|dash|ksh|nu|pwsh)$/.test(basename(String(t.argv?.[0] ?? "sh")));

// The slot's agent: a terminal of its that its own start labelled, above its lower pane, whose program reports a status.
export const agentIn = (mine) => mine.find((t) => t.status && agentSlotOf(t) && !isLower(t)) ?? null;
// Whether anything of the slot's but its lower pane reports a status: its agent, or a Claude started by hand there.
export const busy = (mine) => mine.some((t) => t.status && !isLower(t));

// A terminal started in `folder` on `machine`, its address; refused with herdr-core's own reason when it can't be.
function run(machine, folder, argv, labels) {
  let out;
  try {
    out = hc("run", "--json", "--bg", "--keep", "--no-parent", ...(isSelf(machine) ? [] : ["--on", machine]), "--cwd", folder,
      ...Object.entries({ ...labels, "herdr.seen": 0 }).flatMap(([k, v]) => ["--label", `${k}=${v}`]), ...(argv.length ? ["--", ...argv] : []));
  } catch (e) {
    let why = null;
    try {
      why = JSON.parse(e.stderr).error?.message;
    } catch {}
    throw new Refusal(`herdr-core couldn't start a terminal in ${folder}: ${why || String(e.stderr ?? "").trim() || `exit ${e.status}`}`, 3);
  }
  const r = JSON.parse(out);
  return r.address ?? r.terminal;
}

const isNode = (n) => Boolean(n) && (n.type === "block" || (["row", "column"].includes(n.type) && Array.isArray(n.children) && n.children.every(isNode)));
const isLayout = (v) => Array.isArray(v?.spaces) && v.spaces.every((s) => s.id && Array.isArray(s.tabs) && s.tabs.every((t) => t.id && isNode(t.root)));
const block = (terminal, weight) => ({ id: fresh("n"), type: "block", content: { terminal }, size: { weight } });
const holds = (n, terminal) => (n.type === "block" ? n.content?.terminal === terminal : n.children.some((c) => holds(c, terminal)));

// `n` without the terminals `gone` says, a pane left alone in a row or column taking its place; null when none is left.
function without(n, gone) {
  if (n.type === "block") return n.content?.terminal && gone(n.content.terminal) ? null : n;
  const children = n.children.map((c) => without(c, gone)).filter(Boolean);
  if (!children.length) return null;
  return children.length === 1 && n.children.length > 1 ? { ...children[0], size: n.size } : { ...n, children };
}
const replaced = (n, terminal, by) =>
  n.type === "block" ? (n.content?.terminal === terminal ? { ...by, size: n.size } : n) : { ...n, children: n.children.map((c) => replaced(c, terminal, by)) };

// The layout with `upper` above `lower` in the space and tab named (made when they aren't there), where either already
// is in that tab, else beside what the tab holds; everything else in it kept as it is. The same layout when both are in
// that tab already (where the user has put them), or null when it's in a shape this doesn't know. Terminals by their
// machine's own addresses; `running` those that run.
export function arranged(layout, { space, tab, folder, upper, lower, running }) {
  const value = layout ?? { spaces: [] };
  if (!isLayout(value)) return null;
  const now = value.spaces.find((s) => s.id === space)?.tabs.find((t) => t.id === tab);
  if (now && holds(now.root, upper) && holds(now.root, lower)) return layout;
  const pair = { id: fresh("n"), type: "column", children: [block(upper, UPPER), block(lower, LOWER)], size: { weight: 1 } };
  const at = now && [lower, upper].find((t) => holds(now.root, t));
  const gone = (t) => t !== at && (t === upper || t === lower || !running.has(t));
  const left = now && without(now.root, gone);
  const root = !left ? { id: tab, type: "row", children: [pair] }
    : at ? replaced(left, at, pair)
    : left.type === "row" ? { ...left, children: [...left.children, pair] }
    : { id: tab, type: "row", children: [{ ...left, id: fresh("n"), size: { weight: 1 } }, pair] };
  const kept = { ...now, id: tab, name: now?.name ?? "", root: root.type === "row" ? { ...root, id: tab } : { id: tab, type: "row", children: [root.id === tab ? { ...root, id: fresh("n") } : root] } };
  // Neither terminal in two places.
  const moved = (t) => t === upper || t === lower;
  const elsewhere = (t) => {
    const r = without(t.root, moved);
    return r && { ...t, root: r.type === "block" ? { id: t.id, type: "row", children: [r] } : { ...r, id: t.id } };
  };
  const tabsOf = (s) => s.tabs.map((t) => (s.id === space && t.id === tab ? kept : holds(t.root, upper) || holds(t.root, lower) ? elsewhere(t) : t)).filter(Boolean);
  const spaces = value.spaces.map((s) => ({ ...s, tabs: s.id === space && !now ? [...tabsOf(s), kept] : tabsOf(s) }));
  return { ...value, spaces: spaces.some((s) => s.id === space) ? spaces : [...spaces, { id: space, name: "", folder, tabs: [kept] }] };
}

// The pair arranged in the machine's layout, written over what the app has there now. One it can't arrange is logged and
// left: the terminals then open in the slot's tab side by side, where the app puts them.
function arrange(slot, machine, where) {
  const on = isSelf(machine) ? null : machine;
  try {
    for (let i = 1; ; i++) {
      const { value, version } = api("doc.get", { name: LAYOUT, on });
      const next = arranged(value, where);
      if (!next) throw new Error(`Herdr's layout on ${machine} is in a shape Coordinator doesn't know, so ${slot}'s terminals weren't arranged in it.`);
      if (next === value) return;
      try {
        api("doc.set", { name: LAYOUT, on, version, value: next });
        return;
      } catch (e) {
        if (e.kind !== "conflict" || i === TRIES) throw e;
      }
    }
  } catch (e) {
    report(`${slot}'s layout`, e);
  }
}

// The slot's tab as it should be, in `folder` on `machine`: its lower pane there (the one it has, else a shell of the
// user's own beside its agent, else a new one), and, given `argv`, its agent started above it. `near`: a terminal whose
// tab it is, whatever else the slot has. `leaving`: terminals (their addresses) about to end, never kept as the lower
// pane. `watcher`: the command of the lower pane of the Error Watcher's slot. `ended`: finished terminals of the slot's,
// whose tab is taken over when nothing of the slot's still runs. { agent, lower }: their addresses, agent
// the one running already when `argv` starts none.
export function openTab(slot, machine, folder, { argv = null, near = null, leaving = [], watcher = null, ended = [], lower: wants = true } = {}) {
  return lockedSync(join(homedir(), ".local/state/coordinator/hub", `tab-${slot.replaceAll("/", "-")}.lock`), () => {
    const all = listing();
    const here = all.filter(onMachine(machine));
    const mine = slotTerminals(slot, machine, all);
    const staying = mine.filter((t) => !leaving.includes(t.address));
    const running = agentIn(mine);
    const from = near ?? running;
    const own = staying.find(isLower) ?? null;
    const theirs = own || watcher || !wants ? null : staying.find((t) => isShell(t) && t.labels?.[TAB] && (!from || t.labels[TAB] === from.labels?.[TAB])) ?? null;
    if (!argv && own?.labels?.[SPACE]) return { agent: running?.address ?? null, lower: own.address };
    const place = [from, own, theirs, ...mine, ...ended].find((t) => t?.labels?.[SPACE])?.labels ?? {};
    const labels = { [SPACE]: place[SPACE] ?? fresh("sp"), [TAB]: place[TAB] ?? fresh("tb") };
    const agent = argv ? run(machine, folder, argv, { [LABEL.slot]: slot }) : running?.address ?? null;
    let lower = own?.address ?? theirs?.address ?? null;
    if (!lower && wants) {
      try {
        lower = watcher ? run(machine, folder, watcher, { [LABEL.watcher]: slot, [LABEL.slot]: slot }) : run(machine, folder, [], { [LABEL.shell]: slot });
      } catch (e) {
        // An agent that started runs on without it.
        if (!argv) throw e;
        report(`${slot}'s shell`, e);
      }
    }
    if (agent && lower)
      arrange(slot, machine, { space: labels[SPACE], tab: labels[TAB], folder, upper: localOf(agent), lower: localOf(lower), running: new Set([...here.map((t) => t.address), agent, lower].map(localOf)) });
    const relabel = (address, more = {}) => {
      const want = Object.entries({ ...labels, ...more }).filter(([k, v]) => here.find((t) => t.address === address)?.labels?.[k] !== v);
      if (address && want.length) hc("label", address, ...want.map(([k, v]) => `${k}=${v}`));
    };
    relabel(agent);
    relabel(lower, theirs ? { [LABEL.shell]: slot } : {});
    return { agent, lower };
  });
}
