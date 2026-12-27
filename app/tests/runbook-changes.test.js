// A Runbook changed after a slot copied it (hub/runbook-changes.js): the slot's agent is told once, by whichever way the
// Runbook changed, unless what changed is finished there or it made the change itself; nothing in the slot changes until
// its agent re-applies it, which keeps what has started and what the user made there (shared/runbook.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as model from "../mods/coordinator/shared/runbook.js";
import { apply } from "../mods/coordinator/shared/state.js";
import { scratch, makeHub, makeRepo, startSlot, json, node } from "./helpers.js";

const { library, resolve, stepsIn, due, change, adding, outdated, itemAt } = model;
const AT = "2026-12-27T00:00:00.000Z";
const SLOT = "demo@t1";
const w = (id, text = `Do ${id}.`) => ({ id, kind: "work", text });
const inc = (name) => ({ id: name, include: [name] });
const base = () => ({
  change: { items: [w("read"), w("build"), w("check"), inc("land")] },
  land: { items: [w("summary"), { id: "approve", kind: "wait", text: "Land?", with: { for: "user" } }, w("go")] },
});
// The Runbooks above, changed by `f`.
const with_ = (f) => {
  const m = base();
  f(m);
  return m;
};
const LANDED = with_((m) => {
  m.landed = { items: [w("settle")] };
  m.land.items.push(inc("landed"));
});

// Changes made in order to a slot's Runbook, each [change, by] or one of the user's.
const run = (r, l, ...changes) => changes.reduce((r, c) => (Array.isArray(c) ? change(r, c[0], { at: AT, by: c[1], lib: l }) : change(r, c, { at: AT, lib: l })), r);
const steps = (r, l) => stepsIn(resolve(r, l).items).map((x) => `${x.address}${x.state ? `:${x.state}` : ""}`);
// change given to a slot, its read done and its build running.
const started = (l) => run(adding(null, "change", { at: AT, lib: l }), l, { begin: "change/read" }, [{ close: "change/read" }, SLOT], { begin: "change/build" });

test("an agent's Re-apply part way through keeps what has started, the running Step the new version lacks included, and brings in the rest as it is now", () => {
  const l = library(base());
  const now = library(with_((m) => {
    m.change.items.splice(0, 2, w("greet"));
    m.landed = LANDED.landed;
    m.land.items.push(inc("landed"));
  }));
  const r = run(started(l), now, [{ reapply: "change" }, SLOT]);
  assert.deepEqual(steps(r, now), ["change/read:done", "change/build:running", "change/greet", "change/check", "change/land/summary", "change/land/approve", "change/land/go", "change/land/landed/settle"]);
  assert.deepEqual(due(resolve(r, now)), [], "nothing else starts while it runs");
  const closed = run(r, now, [{ close: "change/build" }, SLOT]);
  assert.equal(closed.states["change/build"].state, "done", "its agent can close it");
  assert.deepEqual(due(resolve(closed, now)).map((x) => x.address), ["change/greet"]);
  assert.deepEqual(steps(run(closed, now, [{ reapply: "change" }, SLOT]), now), steps(closed, now), "again changes nothing");
});

test("a Runbook part way through that the new version no longer includes stays, with its progress and the edits made there", () => {
  const l = library(base());
  let r = run(started(l), l, [{ close: "change/build" }, SLOT], { skip: "change/check" }, { edit: "change/land/go", step: { text: "Go gently." } }, { begin: "change/land/summary" });
  const now = library(with_((m) => m.change.items.pop()));
  r = run(r, now, [{ reapply: "change" }, SLOT]);
  assert.deepEqual(steps(r, now), ["change/read:done", "change/build:done", "change/check:skipped", "change/land/summary:running", "change/land/approve", "change/land/go"]);
  assert.equal(itemAt(resolve(r, now), "change/land/go").text, "Go gently.");
});

test("an agent's Re-apply keeps every task and edit the user made, with what they stand on, and drops only its own; the user's own drops both", () => {
  const l = library(base());
  const r = run(started(l), l,
    { edit: "change/check", step: { text: "The user's check." } },
    { add: w("extra"), after: "change/land/summary" },
    { remove: "change/land/go" },
    [{ add: w("mine"), after: "change/check" }, SLOT],
    [{ edit: "change/land/summary", step: { text: "The agent's summary." } }, SLOT],
    [{ add: w("base"), after: "change/build" }, SLOT],
    { add: w("onto"), after: "change/base" });
  const by = (who) => {
    const out = run(r, l, [{ reapply: "change" }, who]);
    return { steps: steps(out, l), text: (a) => itemAt(resolve(out, l), a)?.text };
  };
  const agent = by(SLOT);
  assert.deepEqual(agent.steps, ["change/read:done", "change/build:running", "change/base", "change/onto", "change/check", "change/land/summary", "change/land/extra", "change/land/approve"]);
  assert.equal(agent.text("change/check"), "The user's check.");
  assert.equal(agent.text("change/land/summary"), "Do summary.");
  const user = by(null);
  assert.deepEqual(user.steps, ["change/read:done", "change/build:running", "change/check", "change/land/summary", "change/land/approve", "change/land/go"], "as it was");
  assert.equal(user.text("change/check"), "Do check.");
});

test("the user's edit whose Step, or whose whole Runbook, is gone is set aside, never lost", () => {
  const l = library(base());
  const r = run(started(l), l, { edit: "change/check", step: { text: "The user's check." } }, { add: w("extra"), after: "change/land/summary" });
  const now = library(with_((m) => m.change.items.splice(2, 2)));
  const out = run(r, now, [{ reapply: "change" }, SLOT]);
  assert.deepEqual(steps(out, now), ["change/read:done", "change/build:running"]);
  assert.deepEqual(resolve(out, now).orphans.map((o) => [o.section, o.op.edit ?? o.op.add.id]), [["change", "check"], ["change/land", "extra"]]);
  assert.deepEqual(resolve(run(r, l, [{ remove: "change/land" }, SLOT]), l).orphans, [], "a Runbook taken out of the slot takes its edits with it");
});

test("what changed in a slot's Runbooks since it copied them: each unfinished one with its tasks added, changed and removed, never what's finished there", () => {
  const l = library(base());
  const says = (r, l) => outdated(r, l).map(({ now: _now, ...o }) => o);
  const r = started(l);
  assert.deepEqual(says(r, l), []);
  const now = library(with_((m) => {
    m.change.items[0].text = "Read it twice.";
    m.change.items[2].text = "Check it twice.";
    m.landed = LANDED.landed;
    m.land.items.splice(0, 1);
    m.land.items.push(inc("landed"));
  }));
  assert.deepEqual(says(r, now), [
    { address: "change", name: "change", added: [], changed: ["check"], removed: [], moved: false },
    { address: "change/land", name: "land", added: ["landed"], changed: [], removed: ["summary"], moved: false },
  ]);
  assert.deepEqual(says(run(r, now, [{ reapply: "change" }, SLOT]), now), [], "none once re-applied");
  assert.deepEqual(says(r, library(with_((m) => (m.change.items[0].text = "Read it twice.")))), [], "only what's done changed");
  assert.deepEqual(says(r, library(with_((m) => m.land.items.reverse()))).map((o) => [o.address, o.moved]), [["change/land", true]]);
  assert.deepEqual(says(r, library({})), [], "a Runbook removed leaves the slot its copy");
});

test("a Re-apply from before replays as the hub applied it then", () => {
  const templates = (m) => ({ hubPlugins: { hub: { plugins: { templates: { shipped: m, yours: {} } } } } });
  const l = library(base());
  const runbook = run(started(l), l, { edit: "change/check", step: { text: "The user's check." } });
  const state = { seq: 0, imported: ["runbooks-copied"], slots: { [SLOT]: { plugins: { runbook } } }, ...templates(with_((m) => m.change.items.splice(1, 1))) };
  const event = { type: "plugin.changed", feature: "runbook", slot: SLOT, change: { reapply: "change" }, by: SLOT, at: AT };
  const at = (s, a) => itemAt(resolve(s.slots[SLOT].plugins.runbook, library(base())), a);
  const before = apply(state, { ...event, seq: 1 });
  assert.equal(at(before, "change/build"), null);
  assert.equal(at(before, "change/check").text, "Do check.");
  const after = apply(apply(state, { type: "reapply.keeps", seq: 1, at: AT }), { ...event, seq: 2 });
  assert.equal(at(after, "change/build").state, "running");
  assert.equal(at(after, "change/check").text, "The user's check.");
});

// A hub whose slot demo@t1 is given Coordinator's Runbook `change` (base) with its read done and its build running, and
// `code` run there: `ship(m)` Coordinator's Runbooks as a new version ships them, `yours(c)` the user's changed,
// `repos(c, as)` the repo's kept ones, by the user or a slot's agent, `agent(c)` demo@t1's own change to its Runbook, its
// answer given; `look(agents)` the hub's watch looking for as long as an edit takes to settle, with those agents (by
// slot, their status), each slot it asks for told by the real action, giving what each was sent; `book()` its Runbook.
function hub(t, code) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  startSlot(home, "demo", "t1");
  startSlot(home, "demo", "t2");
  return node(home, `
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const { changesWatcher } = await import(mod + "/hub/runbook-changes.js");
    const base = ${JSON.stringify(base())}; const LANDED = ${JSON.stringify(LANDED)}; const SLOT = ${JSON.stringify(SLOT)};
    const w = (id, text = "Do " + id + ".") => ({ id, kind: "work", text });
    let sent = [];
    const methods = { send: (m) => (sent.push(m), hubLog().append({ type: "message.sent", message: { at: new Date().toISOString(), from: m.from, to: m.to, message: m.message, state: "delivered" }, ...(m.seen ? { seen: m.seen } : {}) }), { state: "delivered" }) };
    const go = async (args, as = null, input) => { const r = await runHere(args, { as, input, methods }); if (r.code) throw new Error(r.stderr); return r.stdout; };
    const feature = (name, key, c, as) => go(["feature", name, key, "--change", JSON.stringify(c)], as);
    const ship = (m) => feature("templates", "hub", { ship: m });
    const yours = (c) => feature("templates", "hub", c);
    const repos = (c, as = null) => feature("repo-runbooks", "demo", c, as);
    const agent = (c, slot = SLOT) => handle(slot, "step", { change: c }, (args, env, input) => runHere(args, { as: env.COORD_AS_SLOT, input, methods })).then((r) => r.stdout || r.stderr);
    const user = (c, slot = SLOT) => feature("runbook", slot, c);
    const book = (slot = SLOT) => hubLog().state().slots[slot].plugins.runbook;
    let now = 0;
    const asked = [];
    let watch = changesWatcher((slot) => asked.push(slot));
    const RUNNING = { [SLOT]: "working" };
    const look = async (agents = RUNNING) => {
      sent = [];
      for (let i = 0; i < 3; i++) {
        const as = Object.fromEntries(Object.entries(agents).map(([k, status]) => [k, { machine: "mini", address: "t1", status }]));
        watch({ state: { ...hubLog().state(), agents: as }, now: (now += 45000) });
        for (const slot of asked.splice(0)) await go(["feature", "runbook", slot, "--action", "changes"], null, "{}");
      }
      return sent.map((m) => [m.to, m.message]);
    };
    await ship(base);
    await user({ use: "change" });
    await agent({ });
    await feature("runbook", SLOT, { close: true }, SLOT);
    ${code}`);
}

test("Coordinator's Runbook gaining an Include is told once to the slot that copied it before, by name, and is there once its agent re-applies it", (t) => {
  const r = hub(t, `
    const none = await look();
    await ship(LANDED);
    const told = await look();
    const again = await look();
    const before = Boolean(book().copies["change/land/landed"]);
    const answer = await agent({ reapply: "change/land" });
    console.log(JSON.stringify({ none, told, again, before, after: Boolean(book().copies["change/land/landed"]), rest: await look() }));`);
  assert.deepEqual(r.none, []);
  assert.equal(r.told.length, 1);
  assert.equal(r.told[0][0], SLOT);
  assert.match(r.told[0][1], /land \(change\/land\): added landed/);
  assert.match(r.told[0][1], /\{ reapply: "change\/land" \}/);
  assert.deepEqual(r.again, [], "told once");
  assert.equal(r.before, false, "nothing in the slot changed by itself");
  assert.equal(r.after, true);
  assert.deepEqual(r.rest, []);
});

test("the user's Runbook and a repo's are told the same way; a slot not using it, and one whose changed part is finished, aren't", (t) => {
  const r = hub(t, `
    await ship({ ...base, other: { items: [w("x")] } });
    await user({ use: "other" }, "demo@t2");
    const both = { [SLOT]: "working", "demo@t2": "idle" };
    await yours({ apply: "land", op: { add: w("tag"), after: "go" } });
    const mine = await look(both);
    await repos({ apply: "change", op: { edit: "check", step: { text: "Check twice." } } });
    const repo = await look(both);
    await repos({ apply: "change", op: { edit: "read", step: { text: "Read twice." } } });
    console.log(JSON.stringify({ mine, repo, done: await look(both) }));`);
  assert.deepEqual(r.mine.map(([to]) => to), [SLOT]);
  assert.match(r.mine[0][1], /land \(change\/land\): added tag/);
  assert.deepEqual(r.repo.map(([to]) => to), [SLOT]);
  assert.match(r.repo[0][1], /change \(change\): changed check/);
  assert.deepEqual(r.done, [], "its read is done");
});

test("the agent that changed its repo's Runbook isn't told of it, another slot's is; one it hadn't been told of before still is", (t) => {
  const r = hub(t, `
    await user({ use: "change" }, "demo@t2");
    const both = { [SLOT]: "working", "demo@t2": "idle" };
    await repos({ apply: "land", op: { add: w("tag"), after: "go" } }, SLOT);
    const first = await look(both);
    await repos({ apply: "land", op: { add: w("theirs"), after: "go" } });
    await repos({ apply: "land", op: { add: w("own"), after: "go" } }, SLOT);
    console.log(JSON.stringify({ first, second: await look({ [SLOT]: "working" }) }));`);
  assert.deepEqual(r.first.map(([to]) => to), ["demo@t2"]);
  assert.deepEqual(r.second.map(([to]) => to), [SLOT]);
  assert.match(r.second[0][1], /land \(change\/land\): added theirs\n/, "never its own");
});

test("a slot with no agent, or one blocked on a prompt, is told nothing until its agent can read it, then once for every change since; edits made close together are one message", (t) => {
  const r = hub(t, `
    await yours({ apply: "land", op: { add: w("tag"), after: "go" } });
    const none = await look({});
    await yours({ apply: "land", op: { add: w("note"), after: "tag" } });
    const blocked = await look({ [SLOT]: "blocked" });
    const told = await look();
    await yours({ apply: "land", op: { remove: "note" } });
    watch({ state: { ...hubLog().state(), agents: { [SLOT]: { machine: "mini", address: "t1", status: "idle" } } }, now: (now += 10000) });
    const early = asked.splice(0);
    await yours({ apply: "land", op: { remove: "tag" } });
    await yours({ apply: "change", op: { remove: "check" } });
    console.log(JSON.stringify({ none, blocked, told, early, last: await look() }));`);
  assert.deepEqual(r.none, []);
  assert.deepEqual(r.blocked, []);
  assert.equal(r.told.length, 1);
  assert.match(r.told[0][1], /added tag, note/);
  assert.deepEqual(r.early, [], "not while it's still being edited");
  assert.equal(r.last.length, 1);
  assert.match(r.last[0][1], /change \(change\): removed check/);
  assert.doesNotMatch(r.last[0][1], /tag/, "land is as the slot has it again");
});

test("an agent's Re-apply is answered with each edit of its own it dropped, and each of the user's set aside, to tell them", (t) => {
  const r = hub(t, `
    await agent({ add: { kind: "work", text: "Tell the docs." }, after: "change/check" });
    await agent({ edit: "change/land/go", step: { text: "Go gently." } });
    await user({ edit: "change/check", step: { text: "The user's check." } });
    await ship({ ...base, change: { items: base.change.items.filter((x) => x.id !== "check") } });
    const answer = await agent({ reapply: "change" });
    console.log(JSON.stringify({ answer, plain: await agent({ reapply: "change" }) }));`);
  assert.match(r.answer, /dropped[^\n]*:\n- change: added s\d+ \(Tell the docs\.\)\n- change\/land: edited go/);
  assert.match(r.answer, /set aside[^\n]*tell the user[^\n]*:\n- change: edited check \(The user's check\.\)/);
  assert.match(r.answer, /Your current Step, change\/build/, "then where it stands");
  assert.doesNotMatch(r.plain, /dropped|set aside/);
});
