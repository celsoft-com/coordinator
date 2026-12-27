// What the tests of a lead told of its followers share (feature-led*.test.js): a group with its lead and followers on a
// real hub, made in one process, and changes to their Runbooks made as the hub's API makes them.
import { node, setHub, sh } from "./helpers.js";
import { workHub } from "./work-helpers.js";

export const LEAD = "demo@lead";
export const work = (id) => ({ add: { id, kind: "work", text: `Do ${id}.` } });
export const wait = (id, w = {}) => ({ add: { id, kind: "wait", text: `Update ${id}.`, with: { for: "user", ...w } } });

// Each [slot, change, feature?] ("runbook" by default) made in turn by the user, in one process, each message it sends
// taken as told, as the hub's server notes it, but kept among no slot's messages.
export const change = (home, ...list) => node(home, `
  const { runHere } = await import(mod + "/worker/coord.js"); const { changeFeature } = await import(mod + "/worker/records.js");
  const send = ({ to, given }) => (given && changeFeature(to, "runbook", { given }), { state: "delivered" });
  for (const [slot, c, feature = "runbook"] of ${JSON.stringify(list)}) {
    const r = await runHere(["feature", feature, slot, "--change", JSON.stringify(c)], { methods: { send } });
    if (r.code) throw new Error(r.stderr);
  }
  console.log("{}");`);

// demo@lead leading group team, its own issue lead, and a started follower per name in `names`, each on its own issue; each of `changes` then made. The lead is so
// in State alone, without the lead Runbook that comes with it.
export function group(t, names, ...changes) {
  const home = workHub(t);
  const all = ["lead", ...names];
  setHub(home, { throttle: false, error_watch: false });
  sh(home, all.map((s) => `git -C "${home}/Development/repos/org/demo" worktree add -q -b ${s} "${home}/.herdr/worktrees/demo/${s}"`).join(" && "));
  node(home, `
    const { placeSlot } = await import(mod + "/hub/work.js"); const groups = await import(mod + "/worker/groups.js");
    const issues = await import(mod + "/worker/issues.js"); const { writeSlot } = await import(mod + "/worker/records.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    groups.create({ name: "team" });
    for (const s of ${JSON.stringify(all)}) {
      issues.create({ slug: s, title: "Issue " + s, repos: ["demo"] });
      issues.workOn(placeSlot("demo", "team", s), "demo#" + s);
      writeSlot("demo@" + s, { machine: "m" });
    }
    hubLog().append({ type: "group.saved", name: "team", group: { ...hubLog().state().groups.team, lead: "${LEAD}" } });
    console.log("{}");`);
  if (changes.length) change(home, ...changes);
  return home;
}

// The hub's watcher through `steps`, each { at (seconds), agents (each slot's status, or [status, turn, whether a
// program of its own runs]; those left out have none), before (a list of [slot, change, feature?] made first), landing ([slot, record]), js (code run first) }:
// what each step had it tell the lead, run as its process would, and whether it started it for messages kept.
export const steps = (home, list) => node(home, `
  const { watcher } = await import(mod + "/hub/feature-led.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { changeFeature, writeSlot } = await import(mod + "/worker/records.js");
  const { runHere } = await import(mod + "/worker/coord.js");
  const { messages } = await import(mod + "/hub/messages.js");
  const log = hubLog();
  const agents = () => Object.entries(log.state().agents ?? {}).map(([slot, a]) => ({ slot, ...a }));
  const mail = messages({ log, agents, hc: () => "" });
  const asked = [], started = [];
  const watch = watcher((lead, due) => asked.push([lead, due]), (lead, again) => started.push([lead, again]));
  const out = [];
  for (const { at, agents: now, before = [], landing, js } of ${JSON.stringify(list)}) {
    for (const [slot, c, feature = "runbook"] of before) changeFeature(slot, feature, c);
    if (landing) writeSlot(landing[0], { landing: landing[1] });
    if (js) await new (Object.getPrototypeOf(async () => {}).constructor)("log", "mod", js)(log, mod);
    if (now) log.append({ type: "agents.read", agents: Object.fromEntries(Object.entries(now).map(([slot, s]) => [slot, { machine: "m", address: "t-" + slot, status: [s].flat()[0], turn: [s].flat()[1] ?? 1, ...([s].flat()[2] ? { running: true } : {}) }])) });
    watch({ state: log.state(), now: at * 1000 });
    const sent = [];
    const seen = log.state().messages.length;
    for (const [lead, due] of asked.splice(0)) {
      const r = await runHere(["feature", "led", lead, "--action", "tell"], { input: JSON.stringify({ due }), methods: { send: (m) => mail.send(m) } });
      if (r.code) throw new Error(r.stderr);
    }
    for (const m of log.state().messages.slice(seen)) sent.push({ from: m.from.name ?? m.from.slot, to: m.to, state: m.state, text: m.message });
    out.push({ sent, started: started.splice(0) });
  }
  console.log(JSON.stringify(out));`);
export const texts = (r) => r.map((x) => x.sent.map((m) => m.text));
