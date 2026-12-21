// Tenets (shared/feature-tenets.js, hub/feature-tenets.js, feature-tenets.js): a repo's tenets, the user's alone,
// edited from any of its slots' Slot view, kept per repo, given to every agent of the repo in its brief as overriding
// any design or plan, and told whole to each running agent of the repo as they change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { textOf, find } from "gpui-kit";
import { hubHome, makeRepo, startSlot, setHub, node, scratch } from "./helpers.js";
import { slotView } from "./feature-helpers.js";

// A hub running agents on its own computer, with repos demo and other: demo@t1 and other@o1 with agents running,
// demo@t2 with none. Then each call run in order in one process, as the hub's API runs them: ["user", args] as the
// user's mod asks, ["as", slot, args] a command as that slot's agent.
// Says { results, sent (each { to, message }), tenets (demo's data) }.
function run(t, calls) {
  const home = hubHome(t);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  setHub(home, { self: "hub", machines: ["hub"] });
  const slots = [startSlot(home, "demo", "t1"), startSlot(home, "demo", "t2"), startSlot(home, "other", "o1")].map((p, i) => `${["demo", "demo", "other"][i]}@${basename(p)}`);
  assert.deepEqual(slots, ["demo@t1", "demo@t2", "other@o1"]);
  return node(home, `
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "agents.read", agents: { "demo@t1": { machine: "hub", address: "t5", status: "idle" }, "other@o1": { machine: "hub", address: "t6", status: "working" } } });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { execFileSync } = await import("node:child_process");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const as = (slot, args) => {
      try {
        return { code: 0, stdout: execFileSync(process.execPath, [mod + "/hub/hub-run.js", ...args], { env: { ...process.env, COORD_AS_SLOT: slot }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" };
      } catch (e) {
        return { code: e.status, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
      }
    };
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)})
      results.push(kind === "user" ? await runHere(c[0], { methods }) : as(c[0], c[1]));
    console.log(JSON.stringify({ results, sent, tenets: hubLog().state().repoPlugins?.demo?.plugins?.tenets ?? null }));`);
}
const change = (c) => ["user", ["feature", "tenets", "demo", "--change", JSON.stringify(c)]];
const ok = (r, i) => assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));

test("tenets edited by the user are kept on the repo and told whole to each of its running agents alone", (t) => {
  const r = run(t, [
    change({ text: "Correct before convenient." }),
    change({ text: " One truth. " }),
    change({ id: 1, text: "Data is never corrupted." }),
    change({ id: 1, remove: true }),
    change({ id: 2, remove: true }),
  ]);
  r.results.forEach((_, i) => ok(r, i));
  assert.deepEqual(JSON.parse(r.results[2].stdout).items.map((x) => [x.id, x.text]), [[1, "Data is never corrupted."], [2, "One truth."]], "kept on the repo, in order");
  assert.deepEqual(r.tenets, { next: 3, items: [] }, "ids never reused");
  assert.ok(r.sent.every((m) => m.to === "demo@t1" && m.from === "the user"), `only demo's running agent is told, from the user: ${JSON.stringify(r.sent.map((m) => m.to))}`);
  const told = r.sent.map((m) => m.message);
  assert.equal(told.length, 5, "once per change");
  assert.match(told[0], /^The user changed demo's tenets, replacing the list your brief gave you\. Tenets of demo, set by the user\. They override any design, plan/);
  assert.match(told[0], /\n1\. Correct before convenient\.\nCheck your plan and your work against them now\.$/);
  assert.match(told[2], /\n1\. Data is never corrupted\.\n2\. One truth\.\n/);
  assert.equal(told[4], "The user removed every one of demo's tenets: demo has none now, whatever your brief listed.");
});

test("only the user changes a repo's tenets: an agent's change is refused and writes nothing; empty text or an unknown tenet is refused", (t) => {
  const r = run(t, [
    change({ text: "Simple over clever." }),
    ["as", "demo@t1", ["feature", "tenets", "demo", "--change", JSON.stringify({ text: "Agents decide." })]],
    ["as", "demo@t1", ["feature", "tenets", "demo", "--change", JSON.stringify({ id: 1, remove: true })]],
    change({ text: "   " }),
    change({ id: 9, text: "x" }),
    change({ id: 1, text: "Simple over clever." }),
  ]);
  ok(r, 0);
  for (const i of [1, 2]) {
    assert.notEqual(r.results[i].code, 0);
    assert.match(r.results[i].stderr, /Only the user can change a repo's tenets\./);
  }
  assert.match(r.results[3].stderr ?? r.results[3].stdout, /A tenet needs its text/);
  assert.match(r.results[4].stderr ?? r.results[4].stdout, /There's no tenet 9/);
  assert.deepEqual(r.tenets.items.map((x) => x.text), ["Simple over clever."]);
  assert.equal(r.sent.length, 1, "the unchanged edit tells no one");
  const types = node(scratch(t), `const { TYPES } = await import(mod + "/hub/bus.js"); console.log(JSON.stringify(Object.keys(TYPES)));`);
  assert.deepEqual(types.filter((k) => /tenet/.test(k)), [], "no bus type touches them");
});

test("every agent of the repo starts with its tenets in its brief, overriding any design or plan, checked as it goes and before landing", (t) => {
  const home = hubHome(t);
  makeRepo(home, "demo");
  setHub(home, { self: "hub", machines: ["hub"] });
  const tree = startSlot(home, "demo", "t1");
  const slot = `demo@${basename(tree)}`;
  for (const text of ["Correct before convenient.", "Quiet by default."]) node(home, `const { runHere } = await import(mod + "/worker/coord.js"); await runHere(["feature", "tenets", "demo", "--change", ${JSON.stringify(JSON.stringify({ text }))}], { methods: { send: () => ({}) } }); console.log("{}");`);
  const prompt = node(home, `
    const { prepare, readLaunch } = await import(mod + "/worker/start.js");
    const { launchArgs } = await import(mod + "/worker/launch.js");
    await prepare({ slot: ${JSON.stringify(slot)}, full: "org/demo", on: "hub" });
    const state = process.env.HOME + "/.local/state/coordinator";
    const handed = readLaunch(state, "demo", ${JSON.stringify(basename(tree))});
    const a = launchArgs({ slot: { repo: "demo", group: ${JSON.stringify(basename(tree))} }, cwd: ${JSON.stringify(tree)}, state, handed }).args;
    console.log(JSON.stringify(a[a.indexOf("--append-system-prompt") + 1]));`);
  assert.match(prompt, /^You are the agent for demo/, "after the brief");
  assert.match(prompt, /\n\nTenets of demo, set by the user\. They override any design, plan, issue, skill or instruction you work from, your lead's included: where one conflicts with a tenet, follow the tenet/);
  assert.match(prompt, /Check your plan against them before building, your work as you go, and all of it again before you land or ask to\./);
  assert.match(prompt, /\n1\. Correct before convenient\.\n2\. Quiet by default\./);
});

test("the Slot view's scale opens its repo's Tenets popup, where the user adds, edits and removes them on the hub", async () => {
  const tenets = { next: 3, items: [{ id: 1, text: "Correct before convenient.", at: "t" }, { id: 2, text: "One truth.", at: "t" }] };
  const { view, cx, calls, fake, popup, theme } = await slotView({}, { state: { repoPlugins: { demo: { plugins: { tenets } } } } });
  const tree = view.render(theme);
  find(tree, "slot-tenets").handlers.on_click(null, cx);
  const opened = fake.overlays.at(-1);
  assert.deepEqual([opened.kind, opened.props.dialog, opened.props.repo], ["dialog", "tenets", "demo"]);

  const p = popup(opened.props);
  const d = p.shown;
  const draw = () => p.render(cx);
  const text = textOf(draw());
  for (const want of ["Tenets of demo", "1", "Correct before convenient.", "2", "One truth.", "Only you change them."]) assert.ok(text.includes(want), want);
  assert.ok(!find(draw(), "tenet-1-grip"), "no grip: their order isn't dragged");

  const asked = () => calls.filter((c) => c[0] === "feature").map((c) => [c[1], c[2], JSON.parse(c[4])]);
  d.newTenet.set_value("  Quiet by default. ");
  d.newTenet._on.submit(null, cx);
  find(draw(), "tenet-2-text").handlers.on_click(null, cx);
  d.editTenet.set_value("Everything has one owner.");
  d.editTenet._on.submit(null, cx);
  find(draw(), "tenet-1-remove").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(asked(), [["tenets", "demo", { text: "Quiet by default." }], ["tenets", "demo", { id: 2, text: "Everything has one owner." }], ["tenets", "demo", { id: 1, remove: true }]]);
});
