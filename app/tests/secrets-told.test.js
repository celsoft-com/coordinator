// Slots are told when the user acts on their repo's secrets or a managed script they'd use: from the user, with their
// profiles' handlers of the event, kept for a slot's next agent when none runs, and never a value.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hubCalls, SLOT } from "./feature-helpers.js";

const HANDLERS = { script_approved: ["H-approved."], script_declined: ["H-declined."], script_removed: ["H-removed."], secret_given: ["H-given."], secret_removed: ["H-gone."] };

// demo@t1, demo@t2 and demo@t3, other@b1 and third@c1, none with an agent running; every repo's agents given HANDLERS.
const SETUP = `
  const { mkdirSync } = await import("node:fs"); const { homedir } = await import("node:os");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  hubLog().append({ type: "repos.set", repos: ["org/demo", "org/other", "org/third"] });
  for (const [r, b] of [["demo", "t2"], ["demo", "t3"], ["other", "b1"], ["third", "c1"]]) placeSlot(r, "default", b);
  for (const r of ["demo", "other", "third"]) mkdirSync(homedir() + "/Development/repos/org/" + r + "/.git", { recursive: true });
  hubLog().append({ type: "profile.saved", name: "team", profile: { on_for: ["*"], handlers: ${JSON.stringify(HANDLERS)} } });`;
const run = (t, calls) => hubCalls(t, calls, { setup: SETUP, mail: true });

const CONTENT = 'console.log(process.env.API_KEY, process.env.DB_URL);\n';
const proposal = (content = CONTENT) => ({ propose: { name: "show", path: "tools/show.mjs", content, hash: createHash("sha256").update(content).digest("hex"), description: "Shows it", args: "[words...]", by: SLOT } });
const hash = (content = CONTENT) => createHash("sha256").update(content).digest("hex");
// The user's change, run as the API's process of its own runs it (here, so what it sends is seen).
const change = (repo, c) => ["here", ["feature", "scripts", repo, "--change", JSON.stringify(c)]];
const secrets = (values) => ["user", ["secrets", "set", "demo"], JSON.stringify(values)];
const to = (r, slot) => r.sent.filter((m) => m.to === slot).map((m) => m.message);
const ok = (r) => r.results.forEach((x, i) => assert.equal(x.code ?? 0, 0, `call ${i}: ${x.stderr ?? JSON.stringify(x)}`));

const ask = (slot, args = []) => change("demo", { ask: { name: "show", slot, args } });

test("approving a script tells only its proposer and the slots that asked to run it; other slots of its repo, and of repos that list it, hear nothing", (t) => {
  const r = run(t, [change("demo", proposal()), change("other", { show: { repo: "demo", name: "show" } }), ask("demo@t2"), change("demo", { approve: { name: "show", hash: hash() } })]);
  ok(r);
  assert.deepEqual([...new Set(r.sent.map((m) => m.to))].sort(), ["demo@t1", "demo@t2"], JSON.stringify(r.sent.map((m) => [m.to, m.message])));
  assert.ok(r.sent.every((m) => m.from.name === "the user"));
  const [mine] = to(r, SLOT);
  assert.match(mine, /^The user approved the managed script you proposed, demo\/show: run it with `script` \(name demo\/show\)\. Its arguments: \[words\.\.\.\]\. The secrets it uses: API_KEY, DB_URL\./);
  assert.match(mine, /demo has no value for API_KEY, DB_URL: add each with `secret`/);
  assert.match(mine, /H-approved\.$/, "its profiles' handlers follow");
  assert.deepEqual(to(r, "demo@t2").length, 1, "its run's result alone");
  assert.match(to(r, "demo@t2")[0], /^The user approved the managed script demo\/show, and your run of it /);
  assert.match(r.kept["demo@t2"], /From the user: The user approved the managed script demo\/show/, "kept for the next agent of a slot with none running");
  for (const slot of ["demo@t3", "other@b1", "third@c1"]) assert.ok(!r.kept[slot], `nothing kept for ${slot}`);
});

test("approving a new version tells only the slot that proposed it, never one that ran the earlier version", (t) => {
  const r = run(t, [change("demo", proposal()), ask("demo@t2"), change("demo", { approve: { name: "show", hash: hash() } }), change("demo", proposal("console.log(2);\n")), change("demo", { approve: { name: "show", hash: hash("console.log(2);\n") } })]);
  ok(r);
  assert.equal(to(r, "demo@t2").length, 1, "only its earlier run's result");
  assert.match(to(r, SLOT).at(-1), /^The user approved the managed script you proposed, demo\/show \(a new version\)/);
  assert.deepEqual([...new Set(r.sent.map((m) => m.to))].sort(), ["demo@t1", "demo@t2"]);
});

test("declining or removing tells only the slot whose proposal waits; removing an approved script with nothing waiting tells no one", (t) => {
  const r = run(t, [
    change("demo", proposal()),
    change("demo", { decline: "show" }),
    change("demo", proposal()),
    change("demo", { approve: { name: "show", hash: hash() } }),
    change("other", { show: { repo: "demo", name: "show" } }),
    change("demo", proposal("console.log(2);\n")),
    change("demo", { decline: "show" }),
    change("demo", { remove: "show" }),
    change("demo", proposal()),
    change("demo", { remove: "show" }),
  ]);
  ok(r);
  const said = (slot) => to(r, slot).map((m) => m.replace(/\n[\s\S]*/, ""));
  assert.deepEqual(said(SLOT).filter((m) => /declined/.test(m)), [
    "The user declined what you proposed for the managed script demo/show: it can't run, since none of it is approved.",
    "The user declined what you proposed for the managed script demo/show: what they approved before still runs, unchanged.",
  ]);
  assert.ok(!r.sent.some((m) => m.to !== SLOT && /declined/.test(m.message)), "a decline changes nothing for anyone else");
  const removed = r.sent.filter((m) => /removed/.test(m.message));
  assert.deepEqual(removed.map((m) => m.to), [SLOT], "only the second removal, of a proposal waiting, tells anyone");
  assert.match(removed[0].message, /^The user removed the managed script demo\/show: it can't run now[\s\S]*H-removed\.$/);
  assert.ok(!r.sent.some((m) => m.to !== SLOT), JSON.stringify(r.sent.map((m) => [m.to, m.message])));
});

test("a secret given a value it lacked, or losing it, tells every slot of its repo by name alone; changing a filled value tells no one", (t) => {
  const r = run(t, [secrets({ API_KEY: "s3cret-1", DB_URL: "" }), secrets({ API_KEY: "s3cret-2" }), secrets({ DB_URL: "pg://x" }), secrets({ API_KEY: null })]);
  ok(r);
  assert.ok(!r.sent.some((m) => m.to.startsWith("other") || m.to.startsWith("third")));
  for (const slot of [SLOT, "demo@t2"]) {
    assert.deepEqual(to(r, slot).map((m) => m.replace(/\n[\s\S]*/, "")), [
      "The user gave the secret API_KEY of demo a value: a managed script that uses it runs with it now (`script`).",
      "The user gave the secret DB_URL of demo a value: a managed script that uses it runs with it now (`script`).",
      "The user removed the value of the secret API_KEY of demo: a managed script that uses it runs without it now.",
    ], `${slot}: the empty name and the changed value told nothing`);
    assert.match(to(r, slot)[0], /H-given\.$/);
    assert.match(to(r, slot)[2], /H-gone\.$/);
  }
  assert.ok(!JSON.stringify(r).match(/s3cret|pg:\/\//), "no value in any message");
});

test("an agent that asked for a secret with `secret` is told once the user fills it", (t) => {
  const r = run(t, [["bus", "secret", { name: "STRIPE_KEY" }], secrets({ STRIPE_KEY: "sk_live" })]);
  ok(r);
  assert.match(r.results[0].said ?? JSON.stringify(r.results[0]), /every slot of demo is told once it has one/);
  assert.match(to(r, SLOT).at(-1), /^The user gave the secret STRIPE_KEY of demo a value/);
  assert.match(r.kept[SLOT], /STRIPE_KEY of demo a value/);
});
