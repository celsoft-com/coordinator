// Runbook Steps Coordinator runs itself (hub/feature-runbook.js): Script Steps (an approved managed script run for the
// slot), Action Steps (any of the slot's bus types, as the slot) and Lanes handed to a new slot of the same repo on the
// same issue, each run by the Feature's `run` action in a process of its own, launched as its Step is begun. On a real
// hub with a real repo; each launch is recorded, and the test runs it as that process would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { scratch, makeHub, makeRepo, startSlot, json, node } from "./helpers.js";

const SLOT = "demo@t1";
const SHOW = 'console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","));\n';
const BAD = 'console.log("one"); console.log("boom", process.env.API_KEY); process.exit(3);\n';
const LATER = "console.log('later');\n";
const hash = (c) => createHash("sha256").update(c).digest("hex");

// A hub with repo demo, its issue t1 worked on by demo@t1, whose worktree holds tools/show.mjs, tools/bad.mjs and
// tools/later.mjs, each proposed by demo@t1 as demo's managed script, show and bad approved; `templates` shipped. Then
// each call in order, in one process as the hub's API runs them: ["user", args] as the user, ["run", slot, address] as
// the process a Step's launch starts, ["watch"] one look of the hub side's watcher (2 minutes after the last), each
// change it asks for then made as its process would. Says { results, sent, launched (each [slot, address]), slots
// (each slot's issue and Runbook), pushed (origin's branches) }.
function drive(t, templates, calls) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  startSlot(home, "demo", "t1");
  const out = node(home, `
    const { mkdirSync, writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const tree = homedir() + "/.herdr/worktrees/demo/t1/tools"; mkdirSync(tree, { recursive: true });
    const files = { show: ${JSON.stringify(SHOW)}, bad: ${JSON.stringify(BAD)}, later: ${JSON.stringify(LATER)} };
    for (const [name, content] of Object.entries(files)) writeFileSync(tree + "/" + name + ".mjs", content);
    (await import(mod + "/worker/secrets-store.js")).change("demo", { API_KEY: "s3cret-value" });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const runbook = await import(mod + "/hub/feature-runbook.js");
    const launched = [];
    runbook.setLaunch((slot, address) => launched.push([slot, address]));
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as, input) => runHere(args, { as, input, methods });
    for (const name of Object.keys(files))
      await handle(${JSON.stringify(SLOT)}, "script_propose", { name, path: "tools/" + name + ".mjs", description: name }, (args, env, input) => go(args, env.COORD_AS_SLOT, input));
    for (const [name, hash] of ${JSON.stringify([["show", hash(SHOW)], ["bad", hash(BAD)]])})
      await go(["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name, hash } })], null);
    await go(["feature", "templates", "hub", "--change", JSON.stringify({ ship: ${JSON.stringify(templates)} })], null);
    sent.length = 0;
    const asked = [];
    const watch = runbook.watcher((slot, change) => asked.push([slot, change]));
    let now = 0;
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)}) {
      if (kind === "watch") {
        watch({ state: hubLog().state(), now: (now += 120000) });
        const these = asked.splice(0);
        for (const [slot, change] of these) await go(["feature", "runbook", slot, "--change", JSON.stringify(change)], null);
        results.push(these);
      } else results.push(kind === "run" ? await go(["feature", "runbook", c[0], "--action", "run"], null, JSON.stringify({ address: c[1] })) : await go(c[0], null));
    }
    const s = hubLog().state();
    const slots = Object.fromEntries(Object.entries(s.slots ?? {}).map(([k, r]) => [k, { issue: r.issue ?? null, runbook: r.plugins?.runbook ?? null, properties: r.plugins?.properties ?? null }]));
    console.log(JSON.stringify({ results, sent, launched, slots }));`);
  const pushed = execFileSync("git", ["--git-dir", `${home}/remotes/demo.git`, "branch", "--format=%(refname:short)"], { encoding: "utf8" }).split("\n").filter(Boolean);
  return { ...out, pushed };
}

const use = (template) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: template })]];
const scripts = (change) => ["user", ["feature", "scripts", "demo", "--change", JSON.stringify(change)]];
const toSlot = (r, slot = SLOT) => r.sent.filter((m) => m.to === slot).map((m) => m.message);
const stateOf = (r, address, slot = SLOT) => r.slots[slot].runbook.states[address] ?? {};
const ran = (r, i) => assert.equal(r.results[i].code, 0, JSON.stringify(r.results[i]));

test("a Script Step runs its approved script for the slot, launched once as it's begun: success closes it, failure puts a fix Step before it with its output's end, never a secret", (t) => {
  const r = drive(t, {
    scripted: { items: [
      { id: "show", kind: "script", text: "Show it.", with: { script: "demo/show", args: ["a", "{who}"] }, options: { who: { choices: ["b", "c"] } } },
      { id: "bad", kind: "script", text: "Fail.", with: { script: "bad" } },
      { id: "after", kind: "work", text: "After." },
    ] },
  }, [use("scripted"), ["run", SLOT, "show"], ["run", SLOT, "bad"]]);
  ran(r, 1);
  ran(r, 2);
  assert.deepEqual(r.launched, [[SLOT, "show"], [SLOT, "bad"]], "each launched once, as it was begun");
  assert.equal(stateOf(r, "show").state, "done");
  assert.equal(stateOf(r, "show").note, "It succeeded: key [API_KEY] args a,b");
  assert.deepEqual(stateOf(r, "bad").failed.map((f) => f.why.split("\n")[0]), ["the script demo/bad failed (exit status 3); the end of its output:"]);
  const [told] = toSlot(r);
  assert.match(told, /^Your current Step, fix-1:\nbad failed: the script demo\/bad failed \(exit status 3\); the end of its output:\none\nboom \[API_KEY\]/);
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
});

test("a Script Step whose script waits for review waits too, never failing for it: it runs once the user approves, and fails once they decline", (t) => {
  const later = { items: [{ id: "later", kind: "script", text: "Later.", with: { script: "later" } }, { id: "after", kind: "work", text: "After." }] };
  const approved = drive(t, { later }, [use("later"), ["run", SLOT, "later"], ["watch"], scripts({ approve: { name: "later", hash: hash(LATER) } }), ["watch"], ["run", SLOT, "later"], ["watch"]]);
  ran(approved, 1);
  assert.equal(JSON.parse(approved.results[1].stdout).waiting, "review");
  assert.deepEqual(approved.launched, [[SLOT, "later"], [SLOT, "later"]], "launched again once, after the approval");
  assert.equal(stateOf(approved, "later").state, "done");
  assert.match(toSlot(approved).at(-1), /^Your current Step, after:/);
  const declined = drive(t, { later }, [use("later"), ["run", SLOT, "later"], scripts({ decline: "later" }), ["watch"], ["run", SLOT, "later"]]);
  assert.deepEqual(declined.launched, [[SLOT, "later"], [SLOT, "later"]]);
  assert.match(toSlot(declined).at(-1), /^Your current Step, fix-1:\nlater failed: There's no managed script later of demo/, "after the Scripts Feature's own word of the decline");
});

test("an Action Step runs one of the slot's bus types as the slot, closing with its answer: a message, a property, a push", (t) => {
  const r = drive(t, {
    acts: { items: [
      { id: "tell", kind: "action", text: "Tell the user.", with: { action: "message", to: "user", text: "Checks started." } },
      { id: "show", kind: "action", text: "Show it.", with: { action: "property", name: "checks", value: "running" } },
      { id: "push", kind: "action", text: "Push.", with: { action: "push" } },
      { id: "bad", kind: "action", text: "Nothing.", with: { action: "nope" } },
      { id: "end", kind: "work", text: "End." },
    ] },
  }, [use("acts"), ["run", SLOT, "tell"], ["run", SLOT, "show"], ["run", SLOT, "push"], ["run", SLOT, "bad"]]);
  assert.deepEqual(["tell", "show", "push"].map((a) => stateOf(r, a).state), ["done", "done", "done"]);
  assert.deepEqual(r.sent.filter((m) => m.to === "user").map((m) => [m.from, m.message]), [[SLOT, "Checks started."]], "sent as the slot");
  assert.deepEqual(r.slots[SLOT].properties.items.map((p) => [p.name, p.value]), [["checks", "running"]]);
  assert.ok(r.pushed.includes("t1"), "its branch is on origin");
  assert.match(stateOf(r, "push").note, /^Pushed t1 at /);
  assert.match(toSlot(r).at(-1), /^Your current Step, fix-1:\nbad failed: There's no type nope/);
});

test("a Lane marked to a slot runs in a new slot of the same repo on the same issue, given a Runbook from the Lane's Template; the Lane is done once that Runbook is", (t) => {
  const templates = {
    lead: { items: [{ id: "split", lanes: [{ id: "part", include: ["part"], to: "slot" }] }, { id: "wrap", kind: "work", text: "Wrap up." }] },
    part: { items: [{ id: "do", kind: "work", text: "Do the part." }] },
  };
  const other = "demo@t1-part";
  const r = drive(t, templates, [use("lead"), ["run", SLOT, "split/part"], ["watch"], ["user", ["feature", "runbook", other, "--change", JSON.stringify({ close: "do" })]], ["watch"]]);
  ran(r, 1);
  assert.deepEqual(r.launched, [[SLOT, "split/part"]]);
  assert.equal(r.slots[other].issue, "demo#t1", "a new slot of demo, on the same issue");
  assert.equal(r.slots[other].runbook.template, "part");
  assert.match(toSlot(r, other)[0], /^Your current Step, do:\nDo the part\./, "told its first Step, which starts its agent");
  assert.deepEqual(r.results[2], [], "nothing while that slot works");
  assert.deepEqual(r.results[4], [[SLOT, { close: "split/part" }]], "closed once its Runbook is done");
  assert.deepEqual([stateOf(r, "split/part").state, stateOf(r, "split/part").waiting], ["done", undefined]);
  assert.match(toSlot(r).at(-1), /^Your current Step, wrap:/);
});
