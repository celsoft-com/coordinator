// Managed scripts approved just in time (hub/feature-scripts.js): `script` on one the user hasn't approved is never
// refused for it: the slot's Run Request is kept, and the user's decision answers it, an approval running it exactly as
// `script` would and messaging the slot its masked output, a decline telling it it didn't run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { scratch, makeHub, node } from "./helpers.js";
import { SLOT } from "./feature-helpers.js";

const CONTENT = 'console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","));\n';
const CHANGED = 'console.log("v2", process.env.API_KEY);\n';
const hash = (c) => createHash("sha256").update(c).digest("hex");

// A hub with repo demo and its slot demo@t1, whose worktree holds tools/show.mjs (CONTENT) and tools/v2.mjs (CHANGED),
// and demo's API_KEY filled; then each call run in order in one process, as the hub's API runs them: ["bus", type,
// body] as demo@t1's agent sends, ["user", args] as the user's mod asks. Says { results, sent (the messages sent),
// repos (each repo's Features' data) }.
function run(t, calls) {
  const home = scratch(t);
  makeHub(home);
  return node(home, `
    const { mkdirSync, writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    (await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t1");
    const tree = homedir() + "/.herdr/worktrees/demo/t1/tools"; mkdirSync(tree, { recursive: true });
    writeFileSync(tree + "/show.mjs", ${JSON.stringify(CONTENT)}); writeFileSync(tree + "/v2.mjs", ${JSON.stringify(CHANGED)});
    (await import(mod + "/worker/secrets-store.js")).change("demo", { API_KEY: "s3cret-value" });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as, input) => runHere(args, { as, input, methods });
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)})
      results.push(kind === "bus" ? await handle(${JSON.stringify(SLOT)}, c[0], c[1], (args, env, input) => go(args, env.COORD_AS_SLOT, input)) : await go(c[0], null, c[1]));
    const repos = Object.fromEntries(Object.entries(hubLog().state().repoPlugins ?? {}).map(([id, r]) => [id, r.plugins ?? {}]));
    console.log(JSON.stringify({ results, sent, repos }));`);
}
const change = (c) => ["user", ["feature", "scripts", "demo", "--change", JSON.stringify(c)]];
const answer = (r, i) => {
  assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  return JSON.parse(r.results[i].stdout);
};
const to = (r, slot) => r.sent.filter((m) => m.to === slot).map((m) => m.message);

test("a script given by path from a worktree becomes a proposal and its run waits; approving runs it and messages the slot its masked output", (t) => {
  const r = run(t, [["bus", "script", { name: "show", path: "tools/show.mjs", args: ["a", "b"], description: "Shows it" }], change({ approve: { name: "show", hash: hash(CONTENT) } })]);
  const asked = answer(r, 0);
  assert.equal(asked.asked, true);
  assert.match(asked.said, /demo\/show waits for the user's review: they're asked now\. Once they decide, its result \(or their decline\) comes to you as a message/);
  assert.equal(answer(r, 1).items[0].approved.hash, hash(CONTENT));
  const data = r.repos.demo.scripts;
  assert.deepEqual(data.runs, [], "the Run Request is answered and gone");
  const [said] = to(r, SLOT);
  assert.match(said, /^The user approved the managed script demo\/show, and your run of it with a b ran now\. It succeeded\. Its output:\nkey \[API_KEY\] args a,b/);
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
  assert.equal(to(r, SLOT).length, 1, "the result alone, not the approval's message too");
});

test("`script` on a proposed script keeps its Run Request until the user decides; declining tells the slot it didn't run", (t) => {
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    ["bus", "script", { name: "show", args: ["x"] }],
    change({ decline: "show" }),
  ]);
  assert.equal(answer(r, 1).asked, true);
  assert.equal(r.results[2].code ?? 0, 0, JSON.stringify(r.results[2]));
  assert.deepEqual(r.repos.demo.scripts.items, [], "declined, nothing of it is left");
  assert.deepEqual(r.repos.demo.scripts.runs, []);
  assert.ok(to(r, SLOT).some((m) => /^Your run of the managed script demo\/show with x didn't run: the user declined it\./.test(m)), JSON.stringify(to(r, SLOT)));
});

test("the Run Request is kept in State with its slot and arguments while the user hasn't decided, and a changed script asks the same way", (t) => {
  const r = run(t, [
    ["bus", "script", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
    ["bus", "script", { name: "show", args: ["now"] }],
    ["bus", "script", { name: "show", path: "tools/v2.mjs", args: ["y"] }],
  ]);
  assert.match(answer(r, 2).output, /^key \[API_KEY\] args now$/, "approved, it runs at once");
  assert.equal(answer(r, 3).asked, true, "its file changed: asked again");
  const s = r.repos.demo.scripts;
  assert.equal(s.items[0].approved.hash, hash(CONTENT), "what ran before stays approved");
  assert.deepEqual([s.items[0].proposed.hash, s.items[0].proposed.description, s.items[0].proposed.by], [hash(CHANGED), "Shows it", SLOT]);
  assert.deepEqual(s.runs.map(({ name, slot, args }) => ({ name, slot, args })), [{ name: "show", slot: SLOT, args: ["y"] }]);
});

test("a Run Request names a slot that's there and a script waiting for review, else it's refused", (t) => {
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    change({ ask: { name: "show", slot: "demo@nowhere", args: [] } }),
    change({ ask: { name: "nope", slot: SLOT, args: [] } }),
  ]);
  assert.match(r.results[1].stderr, /demo@nowhere/);
  assert.match(r.results[2].stderr, /nothing waiting for review/);
});

test("the user's decision on a script runs waiting requests on machines, so the API runs it in a process of its own", async () => {
  const { quick } = await import("../mods/coordinator/hub/api.js");
  assert.equal(quick(["feature", "scripts", "demo", "--change", "{}"]), false);
  assert.equal(quick(["feature", "tasks", SLOT, "--change", "{}"]), true, "another Feature's change stays in the server");
});
