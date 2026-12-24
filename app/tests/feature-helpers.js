// What a Feature's own tests run (CLAUDE.md, Features as plugins): its data changed on a real hub, as the user's mod
// and an agent's bus do, and its section of the Slot view drawn under Herdr's fakes. `mod` is the mod folder to run
// (this checkout's by default; a copy, for a Feature added to one).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, env, freePort, MOD, API, fakeHubApi } from "./helpers.js";
import { drawing } from "gpui-base";

// A view whose every draw is marked as one, so what Herdr refuses while drawing is refused here too.
function whileDrawing(v) {
  const draw = v.render.bind(v);
  v.render = (...a) => {
    drawing.now = true;
    try {
      return draw(...a);
    } finally {
      drawing.now = false;
    }
  };
  return v;
}

// The slot every Feature test works on, and its agent's token on the bus.
export const SLOT = "demo@t1";
const TOKEN = "agent-token";

// A hub holding the repo demo, its slot demo@t1 placed on branch t1 as the hub places every slot, with demo@t1's agent
// known by its token; then each call run in order against its API, in one process: ["user", args] as the user's mod
// asks (coord args, and its input when given), ["bus", type, body] as demo@t1's agent sends, ["as", slot, args] a command run as that slot's
// agent, ["here", args, input] as the user's, run in this process as the server runs a quick one, so what a command the
// API runs in a process of its own sends reaches `sent`; ["together", [calls]] runs those calls at once, its result
// theirs as a list. Says { results (each { code, stdout, stderr }), sent (the messages the hub sent), plugins (demo@t1's
// Features' data in State), groups (each group's Features' data, by its id), seq (the last Event's number) }. `setup`, a snippet run after demo@t1 is
// placed (with `mod`); `mail`, messages delivered by the hub's own (hub/messages.js, no agent running), and `kept`, the
// text each slot's next agent would start with.
export function hubCalls(t, calls, { mod = MOD, setup = "", mail = false } = {}) {
  const home = scratch(t);
  makeHub(home);
  const run = (code) => execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(mod)}; ${code}`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop();
  const port = freePort();
  run(`(await import(mod + "/worker/hub-log.js")).hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    const { placeSlot } = await import(mod + "/hub/work.js");
    if (placeSlot("demo", "default", "t1") !== ${JSON.stringify(SLOT)}) throw new Error("demo@t1 wasn't placed");
    ${setup}`);
  const hash = execFileSync("sh", ["-c", `printf ${TOKEN} | shasum -a 256 | cut -d' ' -f1`], { encoding: "utf8" }).trim();
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ [SLOT]: hash }));
  return JSON.parse(run(`
    const { execFileSync } = await import("node:child_process");
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const sent = [];
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const mail = ${mail} ? (await import(mod + "/hub/messages.js")).messages({ log: hubLog(), agents: () => [], hc: () => {} }) : null;
    const methods = { send: (m) => (sent.push(m), mail?.send(m)) };
    const s = await a.listen(() => {}, () => true, () => methods);
    const { runHere } = await import(mod + "/worker/coord.js");
    const post = (path, token, body) => fetch(made.url + path, { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(body) }).then((r) => r.json());
    const as = (slot, args) => {
      try {
        return { code: 0, stdout: execFileSync(process.execPath, [mod + "/hub/hub-run.js", ...args], { env: { ...process.env, COORD_AS_SLOT: slot }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" };
      } catch (e) {
        return { code: e.status, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
      }
    };
    const one = ([kind, ...c]) => kind === "together" ? Promise.all(c[0].map(one)) : kind === "user" ? post("/coord", made.token, { args: c[0], input: c[1] }) : kind === "bus" ? post("/bus", ${JSON.stringify(TOKEN)}, { type: c[0], body: c[1] }) : kind === "here" ? runHere(c[0], { input: c[1], methods }) : as(c[0], c[1]);
    const results = [];
    for (const call of ${JSON.stringify(calls)}) results.push(await one(call));
    s.forEach((x) => x.close());
    const state = hubLog().state();
    const kept = mail ? Object.fromEntries(Object.keys(state.slots ?? {}).map((x) => [x, mail.peek({ slot: x })])) : undefined;
    const plugins = state.slots?.[${JSON.stringify(SLOT)}]?.plugins ?? {};
    const groups = Object.fromEntries(Object.entries(state.groups ?? {}).map(([id, g]) => [id, g.plugins ?? {}]));
    console.log(JSON.stringify({ results, sent, plugins, groups, kept, seq: state.seq }));`));
}

// The Slot view of demo@t1 drawn by `mod`'s code with its Features' data `plugins` in State (and `record`'s fields on
// its record, `state`'s in State), after its copy of the hub's State is caught up; `calls`, the coord commands its
// clicks asked of the hub (args), answered by `answer(args)`, what it throws the hub's refusal (never the hub out of
// reach, which has the mod look for its address again). Herdr's fakes are this test process's own (the test runs
// with app/tests/fakes/register.js).
let seq = 0;
// `exec`, given, answers every command run through Herdr instead (the hub's and this computer's), and records nothing.
export async function slotView(plugins = {}, { mod = MOD, answer = () => ({}), record = {}, state = {}, exec = null } = {}) {
  const { fake } = await import("herdr");
  const { fakeCx } = await import("gpui-kit");
  const app = scratch();
  execFileSync("ln", ["-s", join(mod, ".."), join(app, "mods")]);
  const calls = [];
  Object.assign(fake, {
    appHome: app,
    coordCurrent: ["mini"],
    exec: exec ?? (async (_sh, argv, options) => {
      const args = argv.slice(3);
      // What it was given on stdin, kept beside its args (an action's input).
      Object.defineProperty(args, "input", { value: options?.input ?? null });
      calls.push(args);
      try {
        return { code: 0, stdout: JSON.stringify(answer(args)), stderr: "" };
      } catch (e) {
        return { code: 1, stdout: "", stderr: e.message };
      }
    }),
    machines: [{ name: null, layout: "ready" }, { name: "mini", layout: "ready" }],
    shared: { "coordinator.settings": { hub: "mini", seen: { machine: "mini", online: true }, api: { mini: API("mini") } } },
    spaces: [], agents: [], terminals: [], focused: {}, props: {}, runs: [], overlays: [], closed: [],
    hubState: { seq: (seq += 1000), imported: [], messages: [], pending: {}, seen: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: ["org/demo"], ...state, slots: { [SLOT]: { machine: "mini", properties: [], badges: [], plugins, ...record }, ...state.slots } },
    hubEvents: [],
  });
  fakeHubApi(fake, mod);
  await (await import(join(mod, "hub-state.js"))).followHub(() => {});
  // Picked in the sidebar, as a slot with no space here is.
  (await import(join(mod, "slots.js"))).pick(SLOT);
  const { SlotView } = await import(join(mod, "slot-view.js"));
  const cx = fakeCx();
  const view = whileDrawing(new SlotView(null, cx));
  await cx.settle();
  // Each Feature's section by its name, for what it keeps (its fields, what's being dragged).
  const section = (name) => view.sections.find((x) => x.name === name)?.section ?? null;
  // A popup as Herdr opens it from openOverlay's props, drawn by the mod's own entry; what it closes is fake.closed.
  const { default: Coordinator } = await import(join(mod, "main.js"));
  const popup = (props) => {
    Object.assign(fake, { props: { ...props, overlay: `ov${(seq += 1)}` }, closed: [] });
    const p = new Coordinator();
    p.init({}, cx);
    return whileDrawing(p);
  };
  // An Event the hub appends, and this copy of the mod caught up with it.
  const event = async (e) => {
    fake.hubEvents.push({ at: "t", ...e, seq: (fake.hubEvents.at(-1)?.seq ?? fake.hubState.seq) + 1 });
    await (await import(join(mod, "hub-state.js"))).followHub(() => {});
  };
  return { view, cx, calls, section, popup, event, fake, app, theme: (await import("herdr")).theme() };
}

// A popup opened as another closes, by the mod's own entry, as Herdr runs it (herdr-shell's scheduler.rs, lifecycle.rs
// and instantiate_view_with_policy): `cx.spawn` runs its work at once up to its first await; the promise jobs left by
// the popup's init are run by the closing popup, whose work they then are; and a host call belongs to the popup it was
// made under, never settling once that one is closed. A timer's callback, and what a settled call wakes, run under the
// popup that made it. `exec` answers the commands run through Herdr. Answers the popup and its cx, once all the work it
// spawned is done (`settle`, for what it's asked next) or a command it needs is lost, and `lost`, the commands made
// under the closing popup.
export async function openedAsAnotherCloses(props, exec, mod = MOD) {
  const { fake } = await import("herdr");
  const { fakeCx } = await import("gpui-kit");
  const { default: Coordinator } = await import(join(mod, "main.js"));
  const lost = [];
  let losing;
  const lose = new Promise((resolve) => (losing = resolve));
  let owner = "opening";
  // What the popup spawned or set a timer for, until it's done: its file reads too, which no host call shows.
  const work = new Set();
  const doing = (p) => {
    work.add(p);
    p.finally(() => work.delete(p));
  };
  // Herdr's next turn, run under `who`, the promise jobs it leaves run before the turn after.
  const turn = (who, fn) => void setImmediate(() => {
    owner = who;
    fn();
  });
  fake.exec = (cmd, args, opts) => new Promise((resolve) => {
    const who = owner;
    if (who === "closing") return void (lost.push(args), losing());
    exec(cmd, args, opts).then((r) => turn(who, () => resolve(r)));
  });
  const cx = { ...fakeCx(), spawn: (fn) => doing(Promise.resolve(fn(cx))) };
  cx.timer = { every() {}, after: (_ms, fn) => doing(new Promise((resolve) => turn(owner, () => resolve(fn(cx))))) };
  const settle = async () => {
    while (work.size && !lost.length) await Promise.race([lose, Promise.all(work)]);
  };
  Object.assign(fake, { props: { ...props, overlay: "ov-opening" }, closed: [] });
  const popup = new Coordinator();
  popup.init({}, cx);
  owner = "closing";
  await settle();
  // What the user does in it next runs under it, as Herdr runs a click.
  owner = "opening";
  return { popup: whileDrawing(popup), cx, settle, lost };
}

// State's slots, agents and issues for issues written as a view lists them: each issue's `slots` ({ repo, status,
// machine, lead, landed }) its started slots (`repo@<slug>`), a working one's agent running, its lead the lead's repo.
// What a view works out (blocked) is left out.
export function issuesState(issues) {
  const slots = {};
  const agents = {};
  const kept = {};
  for (const { slug, slots: ss = [], state, blocked: _derived, ...meta } of issues) {
    for (const x of ss.filter((x) => x.status !== "not started")) {
      const machine = x.machine ?? "mini";
      slots[`${x.repo}@${slug}`] = { machine, properties: [], badges: [], issue: slug, ...(x.status === "landed" ? { landing: { state: "landed", note: x.landed?.note ?? null, at: "t" } } : {}) };
      if (x.status === "working") agents[`${x.repo}@${slug}`] = { machine, address: `${machine}/t2`, status: "working" };
    }
    const lead = ss.find((x) => x.lead)?.repo;
    kept[slug] = { ...meta, ...(lead ? { lead } : {}), ...(state === "closed" ? { state: "closed" } : {}), body: meta.body ?? "" };
  }
  return { slots, agents, issues: kept };
}
