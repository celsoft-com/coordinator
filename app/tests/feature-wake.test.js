// Wake-up (shared/feature-wake.js, hub/feature-wake.js, feature-wake.js): an agent turns its own wake-up on and off
// through its bus; while it's on, the hub's server wakes it each time it has rested its minutes, through herdr-core,
// never while it works or is blocked; and its Slot view section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { hubHome, node, putTerminal } from "./helpers.js";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { UNTIL } from "./until.js";

test("an agent turns its own wake-up on, changes it and turns it off through its bus; bad values and another slot's agent are refused; the user's change is told to the agent", (t) => {
  const r = hubCalls(t, [
    ["bus", "wake", { note: "check the PR's checks" }],
    ["bus", "wake", { every: 30, note: "  check each follower  " }],
    ["bus", "wake", { every: 2 }],
    ["bus", "wake", { every: 1.5 }],
    ["bus", "wake", { note: "x".repeat(501) }],
    ["as", "web@t1", ["feature", "wake", SLOT, "--change", JSON.stringify({ off: true })]],
    ["bus", "wake", { off: true }],
    ["user", ["feature", "wake", SLOT, "--change", JSON.stringify({ every: 20 }), "--json"]],
  ]);
  const [first, second, short, part, long, theirs, off, user] = r.results;
  for (const x of [first, second, off]) assert.equal(x.code, 0, x.stderr);
  const on = (x) => { const { at: _at, ...rest } = JSON.parse(x.stdout); return rest; };
  assert.deepEqual(on(first), { on: true, every: 15, note: "check the PR's checks", by: SLOT }, "15 minutes by default");
  assert.deepEqual(on(second), { on: true, every: 30, note: "check each follower", by: SLOT }, "replaced, trimmed");
  assert.deepEqual([short.code, short.stderr.trim()], [2, "A wake-up's every is whole minutes, 5 to 1440."]);
  assert.equal(part.code, 2, "whole minutes");
  assert.deepEqual([long.code, long.stderr.trim()], [2, "A wake-up's note is at most 500 characters."]);
  assert.deepEqual([theirs.code, theirs.stderr.trim()], [2, "An agent can change a slot's wake only for its own slot."]);
  assert.deepEqual(on(off), { on: false, by: SLOT });
  assert.equal(user.code, 0, user.stderr);
  const { at: _at, ...kept } = r.plugins.wake;
  assert.deepEqual(kept, { on: true, every: 20, by: null }, "the user's, last");
  assert.deepEqual(r.sent.map((m) => [m.to, m.message]), [[SLOT, "The user turned on your wake-up: each time you've rested 20 minutes, you're woken. Send wake with off true to stop it."]], "only the user's change told");
});

test("a wake-up at or above the hub's rest_after is refused, saying it would never fire; with rest off any is taken", (t) => {
  const r = hubCalls(t, [
    ["bus", "wake", { every: 60 }],
    ["bus", "wake", { every: 55 }],
    ["bus", "wake", { every: 54 }],
    ["user", ["hub", "settings", "--set", JSON.stringify({ rest_after: 0 })]],
    ["bus", "wake", { every: 60 }],
  ]);
  const [over, at, under, off, free] = r.results;
  assert.deepEqual([over.code, over.stderr.trim()], [2, "A wake-up every 60 minutes would never fire: an agent that has rested 55 minutes (the hub's rest_after) is asked for its handoff and shut down, and a slot with no agent is never woken. Give an every under 55."]);
  assert.equal(at.code, 2);
  for (const x of [under, off, free]) assert.equal(x.code, 0, x.stderr);
  assert.equal(r.plugins.wake.every, 60);
});

test("the hub's server wakes a resting agent whose wake-up is on, each time it has rested its minutes, through herdr-core; never while it works or is blocked; and no more once it's off", (t) => {
  const home = hubHome(t);
  node(home, `(await import(mod + "/worker/hub-log.js")).hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    (await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t1"); console.log("{}");`);
  putTerminal(home, { address: "t1", labels: { "coord.slot": SLOT }, status: "idle", turn: 1 });
  const asAgent = (change) => node(home, `const { execFileSync } = await import("node:child_process");
    console.log(JSON.stringify(JSON.parse(execFileSync(process.execPath, [mod + "/hub/hub-run.js", "feature", "wake", ${JSON.stringify(SLOT)}, "--change", ${JSON.stringify(JSON.stringify(change))}], { encoding: "utf8" }))));`, { COORD_AS_SLOT: SLOT });
  // The server's own pieces: its agent keeper reading the stand-in herdr-core, its Features' watchers after each read,
  // its delivery; the clock the test's. Each step [minutes, status], then what the terminal has taken.
  const run = (steps) => node(home, `
    const { agentKeeper, agentWatchers, deliver } = await import(mod + "/hub/server.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { readFileSync, writeFileSync } = await import("node:fs");
    const file = process.env.HOME + "/.fake-hc.json";
    const listed = () => readFileSync(file, "utf8");
    const typed = () => JSON.parse(listed()).terminals[0].typed ?? [];
    let now = 0;
    // Its deliveries (hc send, never waited on by the server) still under way.
    let sending = 0;
    const send = (address, text, failed, more) => {
      sending++;
      deliver(address, text, () => { sending--; failed(); }, { ...more, sent: () => sending-- });
    };
    const { until } = await import(${JSON.stringify(UNTIL)});
    const watch = agentWatchers(undefined, send, () => now);
    const log = hubLog();
    const keeper = agentKeeper(log, (done) => done(listed()), [() => watch(log)]);
    const out = [];
    for (const [minutes, status] of ${JSON.stringify(steps)}) {
      const k = JSON.parse(listed()); k.terminals[0].status = status; writeFileSync(file, JSON.stringify(k));
      now = minutes * 60_000;
      const before = typed().length;
      keeper.read();
      await until(() => !sending, "what it sent landing");
      out.push(typed().length - before);
    }
    console.log(JSON.stringify({ out, typed: typed() }));`);
  assert.equal(asAgent({ every: 10, note: "check on demo#t2" }).on, true);
  const on = run([[0, "idle"], [9, "idle"], [10, "idle"], [15, "idle"], [19, "working"], [20, "blocked"], [25, "idle"], [29, "idle"], [30, "done"], [40, "working"]]);
  assert.deepEqual(on.out, [0, 0, 1, 0, 0, 0, 0, 0, 1, 0], "woken after resting 10 minutes, then counted afresh; counted again from the last read it worked or was blocked; done counts as resting");
  const text = "From coordinator: Wake-up (you've rested 10 minutes; send wake with off true to stop these): check on demo#t2";
  assert.deepEqual(on.typed, [text, text]);
  assert.equal(asAgent({ off: true }).on, false);
  const off = run([[0, "idle"], [10, "idle"], [100, "idle"], [200, "done"]]);
  assert.deepEqual(off.out, [0, 0, 0, 0], "off: never woken");
});

test("the Slot view's Wake-up, only while it's on: its minutes and note, and Turn off asking the hub to turn it off", async () => {
  const { view, cx, calls, theme } = await slotView({ wake: { on: true, every: 10, note: "check each follower", by: SLOT, at: "t" } });
  const text = textOf(view.render(theme));
  for (const want of ["Wake-up", "Every 10 min resting", "check each follower", "Turn off"]) assert.ok(text.includes(want), want);
  find(view.render(theme), "slot-wake-off").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(calls.filter((c) => c[0] === "feature"), [["feature", "wake", SLOT, "--change", JSON.stringify({ off: true }), "--json"]]);
  for (const data of [{ on: false, by: SLOT, at: "t" }, undefined]) {
    const none = await slotView(data ? { wake: data } : {});
    assert.ok(!textOf(none.view.render(none.theme)).includes("Wake-up"));
  }
});
