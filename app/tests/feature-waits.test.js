// A Feature's own kind of Wait (shared/waits.js; CLAUDE.md, Features as plugins): one declared by a Feature added to a
// copy of the mod by its own files and its line in each list alone, put in a slot's Runbook on a real hub, waiting
// beside its agent's task, decided by the user there with that kind's own buttons, its answer told to the agent, which
// is started for it when none runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { MOD, scratch, env, onIssue, fakeTerminals } from "./helpers.js";
import { workHub, hubRun, resetFake } from "./work-helpers.js";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { until } from "./until.js";

// Two kinds: `nod`, answered with words by its buttons or once its slot's own data says so, and `hush`, a quiet one.
const DATA = `const nod = {
  for: "nod",
  form: '{ for: "nod", about } (the user says yes to it)',
  check: (w) => typeof w.about === "string" && Object.keys(w).every((k) => ["for", "about"].includes(k)),
  says: (x) => "say yes to " + x.with.about,
  over: (state, slot, x) => (state.slots[slot]?.plugins?.nod?.yes === x.with.about ? { note: "yes, from State", result: "one\\ntwo" } : null),
  refuses: (_state, _slot, _x, { result }) => (result == null ? "Say yes or no: a nod closes with an answer." : null),
};
export default { name: "nod", fields: ["yes"], empty: () => ({ yes: null }), change: (_d, { yes }) => ({ yes }), writers: "own", wait: nod };
`;
const HUSH = `export default { name: "hush", fields: ["done"], empty: () => ({ done: false }), change: (_d, { done }) => ({ done }), writers: "own",
  wait: { for: "hush", form: '{ for: "hush" }', check: () => true, says: () => "bring it up to date", quiet: true, over: (state, slot) => (state.slots[slot]?.plugins?.hush?.done ? { note: "up to date" } : null) } };
`;
const UI = `import { changeFeature } from "./hub-features.js";
export default { name: "nod", wait: { for: "nod", buttons: (_t, { slot, step }) => [
  { id: "yes", label: "Yes", busy: "Saying yes…", primary: true, run: () => changeFeature("runbook", slot, { close: step.address, result: "yes" }) },
  { id: "look", label: "Look", run: () => { globalThis.looked = step.with.about; } },
] } };
`;

let sample = null;
// This checkout's mod copied, with those two Features added by their files and their lines in the two lists alone.
function withKinds() {
  if (sample) return sample;
  const mod = join(scratch({}), "mods/coordinator");
  cpSync(MOD, mod, { recursive: true });
  writeFileSync(join(mod, "shared/feature-nod.js"), DATA);
  writeFileSync(join(mod, "shared/feature-hush.js"), HUSH);
  writeFileSync(join(mod, "feature-nod.js"), UI);
  const list = (file, from, to) => {
    const was = readFileSync(join(mod, file), "utf8");
    assert.ok(was.includes(from), `${file} lists its Features as ${from}`);
    writeFileSync(join(mod, file), was.replace(from, to));
  };
  list("shared/features.js", "export const FEATURES = [", 'import nod from "./feature-nod.js";\nimport hush from "./feature-hush.js";\nexport const FEATURES = [nod, hush, ');
  list("features.js", "export const features = () => [", 'import nod from "./feature-nod.js";\nexport const features = () => [nod, ');
  return (sample = mod);
}

const work = (id) => ({ id, kind: "work", text: `Do ${id}.` });
const change = (c, slot = SLOT) => ["user", ["feature", "runbook", slot, "--change", JSON.stringify(c), "--json"]];
const step = (body = {}) => ["bus", "step", body];
const nod = (about, more = {}) => ({ kind: "wait", text: `May I ${about}?`, with: { for: "nod", about }, ...more });
const calls = (t, list, more = {}) => hubCalls(t, list, { mod: withKinds(), ...more });
const stateOf = (r, address) => r.plugins.runbook.states[address];
const toAgent = (r) => r.sent.filter((m) => m.to === SLOT).map((m) => m.message);

test("an agent's ask waits from the moment it's added beside the Step it's on, holding up nothing: the user's answer closes it and is told whole", (t) => {
  const r = calls(t, [
    change({ add: work("one") }),
    change({ add: work("two") }),
    step({ change: { add: nod("ship"), now: true } }),
    step({ change: { add: nod("ship"), now: true } }),
    step({ change: { add: nod("rest"), now: true } }),
    step({ close: true }),
    step({ close: true }),
    change({ close: "nod" }),
    change({ close: "nod", result: "yes\nbut slowly" }),
    change({ close: "nod-2", result: "no" }),
  ]);
  const [, , asked, again, , two, idle, bare, yes] = r.results;
  assert.equal(asked.code, 0, asked.stderr);
  assert.match(asked.stdout, /Your current Step, one:/, "its Step stays its own");
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(Object.keys(r.plugins.runbook.states).sort(), ["nod", "nod-2", "one", "two"], "the same ask isn't put in twice; ids numbered from the kind's name");
  assert.match(two.stdout, /Your current Step, two:/, "the task after it isn't held up");
  assert.match(idle.stdout, /nod \(May I ship\?\) waits for the user to say yes to ship\./);
  assert.ok(!/Your Runbook is done/.test(idle.stdout), "not done while it waits");
  assert.match(bare.stderr, /a nod closes with an answer/, "its kind refuses a close without one, whoever asks");
  assert.equal(yes.code, 0, yes.stderr);
  assert.deepEqual([stateOf(r, "nod").state, stateOf(r, "nod").result], ["done", "yes\nbut slowly"]);
  assert.ok(toAgent(r).some((m) => m.includes("nod (May I ship?) finished: yes\nbut slowly")), JSON.stringify(toAgent(r)));
  assert.match(toAgent(r).at(-1), /finished: no\n[\s\S]*Your Runbook is done/);
});

test("one put in the order holds what follows; the agent takes back one it added, never the user's; a kind's form is checked, and only a Feature's kind starts now", (t) => {
  const r = calls(t, [
    step({ change: { add: nod("wait", { id: "gate" }) } }),
    step({ change: { add: work("after") } }),
    step(),
    step({ change: { skip: "gate", why: "decided it myself" } }),
    change({ add: nod("theirs"), now: true }),
    step({ change: { skip: "nod", why: "no" } }),
    step({ change: { add: { kind: "wait", text: "x", with: { for: "nod", bout: "x" } } } }),
    step({ change: { add: { kind: "wait", text: "x", with: { for: "nothing" } } } }),
    step({ change: { add: { kind: "wait", text: "x", with: { for: "user" } }, now: true } }),
    step({ change: { add: work("soon"), now: true } }),
    step({ change: { add: { kind: "work", text: "Do it." }, now: true } }),
    ["user", ["catalog", "step"]],
    ["user", ["catalog", "runbooks"]],
  ]);
  const [, , held, back, , notMine, form, unknown, user, task, unnamed, catalog, runbooks] = r.results;
  assert.match(held.stdout, /gate \(May I wait\?\) waits for the user to say yes to wait/, "what follows it is held");
  assert.match(back.stdout, /Your current Step, after:/, "taken back, it goes on");
  assert.equal(stateOf(r, "nod").state, "running", "beside, in a slot with a Step running");
  assert.match(notMine.stderr, /has started, so it can't be skipped/);
  assert.match(form.stderr, /this Wait's with is \{ for: "nod", about \}/);
  assert.match(unknown.stderr, /for: "nod", about/, "a kind there isn't names those there are");
  for (const x of [user, task, unnamed]) assert.match(x.stderr, /Only a Feature's kind of Wait is added with now/);
  for (const x of [catalog, runbooks]) assert.match(x.stdout, /for: \\?"nod\\?", about/, "agents are told its form");
});

test("the hub puts one where it says, in its Goal or a slot with no Runbook, for that Goal's issue and never the slot's work", (t) => {
  const setup = `{ const i = await import(mod + "/worker/issues.js"); for (const s of ["x", "y"]) i.create({ slug: s, title: s, repos: ["demo"] }); i.workOn(${JSON.stringify(SLOT)}, "demo#x");
    (await import(mod + "/worker/records.js")).changeFeature("hub", "templates", { ship: { pair: { items: [${JSON.stringify(work("a"))}, ${JSON.stringify(work("b"))}] } } }, null); }`;
  const r = calls(t, [
    change({ add: nod("first"), now: true }),
    change({ use: "pair", for: "y" }),
    step({ close: true }),
    change({ add: nod("inside"), now: true, after: "pair/a" }),
    ["bus", "issue", {}],
  ], { setup });
  assert.equal(stateOf(r, "nod").state, "running", "a slot with no Runbook gets one");
  assert.equal(stateOf(r, "pair/nod").state, "running");
  assert.equal(stateOf(r, "pair/b").state, "running", "its agent's Step goes on");
  const op = r.plugins.runbook.sections.pair.at(-1);
  assert.deepEqual([op.after, op.issue], ["a", undefined], "placed there, for its Goal's issue");
  assert.equal(JSON.parse(r.results[4].stdout).id, "demo#y", "the slot's issue is its agent's Step's");
});

test("one over by State is closed by the watcher with what its kind says; a quiet kind's closing tells the agent nothing", async (t) => {
  const mod = withKinds();
  const { watcher, waitsOver } = await import(join(mod, "hub/feature-runbook.js"));
  const at = "2026-12-23T10:00:00.000Z";
  const ask = (kind) => ({ add: { id: kind, kind: "wait", text: "x", with: { for: kind, ...(kind === "nod" ? { about: "ship" } : {}) }, beside: true }, after: null, by: null, at });
  const slot = (plugins) => ({ slots: { [SLOT]: { plugins: { runbook: { template: null, held: false, next: 3, sections: { "": [ask("nod"), ask("hush")] }, states: { nod: { state: "running", at }, hush: { state: "running", at } } }, ...plugins } } } });
  assert.deepEqual(waitsOver(slot({})), []);
  const asked = [];
  watcher((s, c) => asked.push([s, c]))({ state: slot({ nod: { yes: "ship" }, hush: { done: true } }), now: 0 });
  assert.deepEqual(asked, [[SLOT, { close: "hush", note: "up to date" }], [SLOT, { close: "nod", note: "yes, from State", result: "one\ntwo" }]]);
  const r = calls(t, [
    change({ add: work("one") }),
    change({ add: { kind: "wait", text: "Behind.", with: { for: "hush" } }, now: true }),
    change({ close: "hush", note: "up to date" }),
    change({ add: nod("ship"), now: true }),
    change({ close: "nod", note: "yes, from State", result: "one\ntwo" }),
  ]);
  assert.ok(!toAgent(r).some((m) => m.includes("up to date")), JSON.stringify(toAgent(r)));
  assert.ok(toAgent(r).at(-1).includes("finished: yes, from State\none\ntwo\n"), "its note and its whole result");
});

test("a Feature's kind of Wait the user answered never counts as their approval of a gated landing, and none can be named as one of the Runbook's own", async (t) => {
  const setup = `{ const i = await import(mod + "/worker/issues.js"); i.create({ slug: "x", title: "x", repos: ["demo"], leash: "gated" }); i.workOn(${JSON.stringify(SLOT)}, "demo#x"); }`;
  const r = calls(t, [
    change({ add: nod("land"), now: true }),
    change({ close: "nod", result: "yes" }),
    change({ add: { id: "go", kind: "action", text: "Land.", with: { action: "land", summary: "s" } } }),
    ["here", ["feature", "runbook", SLOT, "--action", "run"], JSON.stringify({ address: "go" })],
  ], { setup });
  assert.equal(stateOf(r, "nod").state, "done");
  assert.match(stateOf(r, "go").failed?.[0]?.why ?? "", /land runs on a gated issue only after the user approves it/, JSON.stringify(r.results[3]));
  const { declareWait } = await import(join(withKinds(), "shared/waits.js"));
  for (const name of ["user", "document", "plan", "step", "nod", "Not one"]) assert.throws(() => declareWait({ for: name }), /can't be named/, name);
});

test("the user's answer starts a slot's agent when none runs, and their approval does when its next Step is the agent's; a quiet kind's closing, or an approval Coordinator goes on from, starts none", async (t) => {
  resetFake();
  const mod = withKinds();
  const home = workHub(t);
  const slots = {};
  for (const name of ["nod", "approve", "hush", "action"]) {
    hubRun(home, "issue", "new", name, name, "--repos", "demo");
    slots[name] = onIssue(home, "demo", name, "Team", name);
  }
  // In one process as the hub's API runs them, its messages kept by its own.
  const go = (list) => JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(mod)};
    const { hubLog } = await import(mod + "/worker/hub-log.js"); const { runHere } = await import(mod + "/worker/coord.js");
    (await import(mod + "/hub/feature-runbook.js")).setLaunch(() => {});
    const mail = (await import(mod + "/hub/messages.js")).messages({ log: hubLog(), agents: () => [], hc: () => {} });
    const out = [];
    for (const [slot, change] of ${JSON.stringify(list)}) out.push(await runHere(["feature", "runbook", slot, "--change", JSON.stringify(change)], { methods: { send: (m) => mail.send(m) } }));
    console.log(JSON.stringify(out.map((x) => [x.code, x.stderr])));`], { env: env(home), encoding: "utf8" }).trim().split("\n").pop());
  const user = { id: "ok", kind: "wait", text: "Go on?", with: { for: "user" } };
  const setup = go([
    [slots.nod, { add: nod("ship"), now: true }],
    [slots.approve, { add: user }], [slots.approve, { add: work("then") }],
    [slots.hush, { add: { kind: "wait", text: "Behind.", with: { for: "hush" } }, now: true }],
    [slots.action, { add: user }], [slots.action, { add: { id: "then", kind: "action", text: "Say it.", with: { action: "stage", name: "x" } } }],
  ]);
  assert.ok(setup.every(([code]) => code === 0), JSON.stringify(setup));
  assert.equal(fakeTerminals(home).length, 0, "asking starts nothing");
  const quiet = go([[slots.hush, { close: "hush", note: "up to date" }], [slots.action, { close: "ok" }]]);
  assert.ok(quiet.every(([code]) => code === 0), JSON.stringify(quiet));
  const decided = go([[slots.nod, { close: "nod", result: "yes" }], [slots.approve, { close: "ok" }]]);
  assert.ok(decided.every(([code]) => code === 0), JSON.stringify(decided));
  const started = () => fakeTerminals(home).map((x) => x.labels["coord.slot"]).filter(Boolean).sort();
  await until(() => started().length, "the agent its answer starts");
  assert.deepEqual(started(), [slots.nod], "its agent asked, so its answer starts one");
  // The approval hands its slot a Step, for which the Runbook's watcher starts it; nothing else is due an agent.
  const due = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(mod)};
    const { hubLog } = await import(mod + "/worker/hub-log.js"); const { watcher, setStart } = await import(mod + "/hub/feature-runbook.js");
    const due = []; setStart((slot) => due.push(slot));
    watcher(() => {})({ state: hubLog().state(), now: 0 });
    console.log(JSON.stringify(due));`], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(due, [slots.approve]);
});

test("the Slot view draws its kind's buttons in the row and the task's popup, its notice and waiting dot open that popup, each with no Done; none once it's over", async () => {
  const mod = withKinds();
  const at = "2026-12-23T10:00:00.000Z";
  const runbook = { template: null, held: false, next: 2, sections: { "": [{ add: { id: "nod", ...nod("ship"), beside: true }, after: null, by: SLOT, at }] }, states: { nod: { state: "running", at } } };
  let refuse = true;
  const v = await slotView({ runbook }, { mod, exec: null, answer: () => {
    if (refuse) throw new Error("The hub said no.");
    return {};
  } });
  const draw = () => v.view.render(v.theme);
  assert.ok(textOf(find(draw(), "slot-step-nod")).includes("Wait for you to say yes to ship"), textOf(find(draw(), "slot-step-nod")));
  assert.ok(!find(draw(), "slot-step-nod-done"), "no Done of its own");
  find(draw(), "slot-step-nod-look").handlers.on_click(null, v.cx);
  assert.equal(globalThis.looked, "ship");
  find(draw(), "slot-step-nod-yes").handlers.on_click(null, v.cx);
  assert.equal(textOf(find(draw(), "slot-step-nod-yes")), "Saying yes…", "busy while the hub is asked");
  await v.cx.settle();
  assert.equal(textOf(find(draw(), "slot-step-nod-yes")), "Yes");
  assert.ok(textOf(draw()).includes("The hub said no."), "refused where it was clicked");
  refuse = false;

  const { featureNotices, slotsWaiting } = await import(join(mod, "features.js"));
  const state = v.fake.hubState;
  const [notice] = featureNotices(state).filter((n) => n.key.startsWith("runbook-ask:"));
  assert.deepEqual([notice.key, notice.title, notice.body], [`runbook-ask:${SLOT}:nod:${at}`, `${SLOT} asks you to say yes to ship`, "May I ship?"]);
  assert.deepEqual(notice.action.overlay.props, { dialog: "slot-task", slot: SLOT, address: "nod", after: null });
  assert.deepEqual(slotsWaiting(state)[SLOT], [{ what: "say yes to ship", overlay: notice.action.overlay }]);
  const p = v.popup(notice.action.overlay.props);
  find(p.render(v.cx), "slot-task-yes").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(v.calls.at(-1), ["feature", "runbook", SLOT, "--change", JSON.stringify({ close: "nod", result: "yes" }), "--json"]);

  await v.event({ type: "plugin.changed", feature: "nod", slot: SLOT, change: { yes: "ship" }, by: null });
  assert.ok(!find(draw(), "slot-step-nod-yes") && !find(p.render(v.cx), "slot-task-yes"), "over, its buttons go before the hub closes it");
  const { hubState } = await import(join(mod, "hub-state.js"));
  assert.ok(!featureNotices(hubState()).some((n) => n.key.startsWith("runbook-ask:")) && !slotsWaiting(hubState())[SLOT], "and its notice and dot");
});
