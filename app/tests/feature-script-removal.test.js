// Script removal (shared/feature-script-removal.js, hub/feature-script-removal.js, feature-script-removal.js): an agent
// proposes taking one of its repo's managed scripts away, saying why, as a Wait of its own kind in its slot's Runbook;
// the user reads what still uses it, and removes exactly the version shown or declines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { SLOT, slotView } from "./feature-helpers.js";
import { CONTENT, CHANGED, hash, run, change, answer, to, taskOf } from "./scripts-helpers.js";

const approve = (name, content, path) => [change({ propose: { name, path, content, hash: hash(content), description: "Shows it" } }), change({ approve: { name, hash: hash(content) } })];
const SHOW = approve("show", CONTENT, "tools/show.mjs");
const REASON = "demo/instance does the same.";
const ask = (name, reason = REASON) => ["bus", "script_remove", { name, reason }];
const version = "return hubLog().state().repoPlugins.demo.plugins.scripts.items[0].approved.at;";
// The hub's look at what's over, each change it asks for made as its process would.
const look = ["js", `const { waitsOver } = await import(mod + "/hub/feature-runbook.js");
  for (const [slot, address, how, said] of waitsOver(hubLog().state())) if (how === "close") await go(["feature", "runbook", slot, "--change", JSON.stringify({ close: address, ...said })], null);`];
const names = (r) => (r.repos.demo?.scripts.items ?? []).map((x) => x.name);

test("a proposal waits in the Runbook with its reason, naming each Runbook, task and landing script that uses the script; the user's Remove takes it away and the task finishes", (t) => {
  const saves = (name, step) => ["bus", "runbooks", { save: name, template: { items: [step] } }];
  const r = run(t, [
    ...SHOW,
    saves("nightly", { id: "check", kind: "script", text: "Check.", with: { script: "show" } }),
    saves("told", { id: "tell", kind: "work", text: "Run demo/show with `script`, then stop." }),
    saves("other", { id: "x", kind: "work", text: "Shows nothing." }),
    ["user", ["feature", "templates", "hub", "--change", JSON.stringify({ save: "release", template: { items: [{ id: "publish", kind: "script", text: "Publish.", with: { script: "demo/show" } }] } })]],
    ["user", ["repo", "set", "demo", "--post-land", "tools/show.mjs"]],
    ask("show"),
    ["js", `return (await import(mod + "/shared/feature-script-removal.js")).usedBy(hubLog().state(), "demo", "show");`],
    ["user", ["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show" })]],
    look,
  ]);
  const asked = answer(r, 7);
  assert.equal(asked.task, "script-removal");
  const add = r.slots[SLOT].sections[""][0].add;
  assert.deepEqual([add.text, add.with.for, add.with.script], [`Remove demo/show: ${REASON}`, "script-removal", "demo/show"]);
  const uses = r.results[8].map((u) => `${u.what} ${u.where}`);
  assert.equal(uses.length, 4, JSON.stringify(uses));
  for (const want of [/nightly.*check/, /told.*tell/, /release.*publish/, /After landing/]) assert.ok(uses.some((u) => want.test(u)), `${want} in ${JSON.stringify(uses)}`);
  assert.deepEqual(asked.used_by.length, 4, "its agent is told too");
  assert.deepEqual(names(r), []);
  assert.equal(taskOf(r, "script-removal").state, "done");
  assert.match(to(r, SLOT).at(-1), /The user removed demo\/show/);
});

test("declined, the script stays; changed since it was asked, nothing is removed and the agent asks again", (t) => {
  const r = run(t, [
    ...SHOW,
    ask("demo/show"),
    ["user", ["feature", "script-removal", SLOT, "--action", "decline"], JSON.stringify({ address: "script-removal" })],
    ask("show"),
    ["js", version],
    ["js", "await new Promise((r) => setTimeout(r, 5));"],
    ...approve("show", CHANGED, "tools/show.mjs"),
    ["js", `const at = hubLog().state().slots["demo@t1"].plugins.runbook.sections[""][1].add.with.version; return go(["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show", version: at })], null);`],
    look,
  ]);
  answer(r, 3);
  assert.match(taskOf(r, "script-removal").note, /declined.*stays/);
  assert.match(r.results[9].stderr, /changed since it was shown/);
  assert.deepEqual(names(r), ["show"]);
  assert.match(taskOf(r, "script-removal-2").note, /changed since you asked.*nothing was removed/i);
});

test("another repo's script, one there isn't, and one never approved are refused, as is a proposal with no reason; only the user removes or declines", (t) => {
  const r = run(t, [
    ["js", `hubLog().append({ type: "repos.set", repos: ["org/demo", "org/other"] });`],
    ["user", ["feature", "scripts", "other", "--change", JSON.stringify({ propose: { name: "lint", path: "lint.mjs", content: CHANGED, hash: hash(CHANGED) } })]],
    ["user", ["feature", "scripts", "other", "--change", JSON.stringify({ approve: { name: "lint", hash: hash(CHANGED) } })]],
    ...SHOW,
    ask("other/lint"),
    ask("nothing"),
    ask("show", "  "),
    ["bus", "script", { name: "big", path: "tools/big.mjs" }],
    ask("big"),
    ask("show"),
    ["js", `return go(["feature", "script-removal", "demo@t1", "--action", "decline"], "demo@t1", JSON.stringify({ address: "script-removal" }));`],
    ["js", `return go(["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show" })], "demo@t1");`],
  ]);
  assert.match(r.results[5].stderr, /other's script/);
  assert.match(r.results[6].stderr, /no managed script nothing/);
  assert.match(r.results[7].stderr, /why/);
  assert.match(r.results[9].stderr, /never approved|isn't approved/);
  answer(r, 10);
  for (const i of [11, 12]) assert.match(r.results[i].stderr, /Only the user can/);
  assert.equal(taskOf(r, "script-removal").state, "running");
  assert.ok(r.repos.other.scripts.items.length === 1 && names(r).includes("show"));
});

const AT = "2026-12-27T10:00:00.000Z";
test("Review shows why, what still uses it and its content; Remove sends exactly the version shown, and Decline", async () => {
  const wait = { id: "script-removal", kind: "wait", text: `Remove demo/show: ${REASON}`, with: { for: "script-removal", script: "demo/show", version: AT, reason: REASON }, beside: true };
  const state = { repos: ["org/demo"], imported: ["script-asks"], repoPlugins: { demo: { plugins: {
    scripts: { items: [{ name: "show", approved: { path: "tools/show.mjs", hash: hash(CONTENT), content: CONTENT, description: "Shows it", args: null, at: AT } }] },
    "repo-runbooks": { runbooks: { nightly: { items: [{ id: "check", kind: "script", text: "Check.", with: { script: "show" } }] } } },
  } } } };
  const v = await slotView({ runbook: { template: null, held: false, next: 2, copies: {}, sections: { "": [{ add: wait, after: null, by: SLOT, at: AT }] }, states: { "script-removal": { state: "running", at: AT } } } }, { state });
  find(v.view.render(v.theme), "slot-step-script-removal-review").handlers.on_click(null, v.cx);
  const p = v.popup(v.fake.overlays.at(-1).props);
  const text = textOf(p.render(v.cx));
  for (const want of ["Remove demo/show", `${SLOT} asks to remove it: ${REASON}`, "Still used by", "nightly", "check", "can't be undone", "Approved: tools/show.mjs"]) assert.ok(text.includes(want), `${want} in ${text}`);
  find(p.render(v.cx), "script-removal-remove").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(v.calls.at(-1).filter((a) => a !== "--json"), ["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show", version: AT })]);
  const again = v.popup({ dialog: "script-removal", slot: SLOT, address: "script-removal" });
  find(again.render(v.cx), "script-removal-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(v.calls.at(-1).filter((a) => a !== "--json"), ["feature", "script-removal", SLOT, "--action", "decline"]);
});
