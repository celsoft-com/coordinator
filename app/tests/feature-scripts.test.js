// Managed scripts reviewed in the Runbook of the slot that asks (hub/feature-scripts.js, feature-scripts.js): `script` on
// one the user hasn't approved is never refused for it, nor is `script_propose` a thing apart: each puts a task in the
// asking slot's Runbook, beside its agent's own, whose Review opens that script alone. The user's one decision answers
// every slot waiting on it: approving runs each ask exactly as `script` would, its masked output the task's result, a
// decline finishes it as declined, and a proposal lives only as long as a task waits on it. And the Scripts popup: the
// library of approved scripts, where nothing is approved or declined.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, node } from "./helpers.js";
import { SLOT, slotView } from "./feature-helpers.js";

const CONTENT = 'console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","));\n';
const CHANGED = 'console.log("v2", process.env.API_KEY);\n';
const OPTIONAL = '#!/bin/sh\necho "root ${MISE_PROJECT_ROOT:-none} key $API_KEY" ${NEEDED_TOKEN}\n';
const BIG = 'for (let i = 1; i <= 3000; i++) console.log("row", i, process.env.API_KEY);\n';
const hash = (c) => createHash("sha256").update(c).digest("hex");

// A hub with repo demo and its slot demo@t1, whose worktree holds tools/show.mjs (CONTENT) and tools/v2.mjs (CHANGED),
// and demo's API_KEY filled; then each call run in order in one process, as the hub's API runs them: ["bus", type,
// body] as demo@t1's agent sends, ["user", args] as the user's mod asks. ["js", code] code run
// there (hubLog and mod given). Says { results, sent (the messages sent), repos (each repo's Features' data), slots
// (each slot's Runbook) }.
function run(t, calls) {
  const home = scratch(t);
  makeHub(home);
  return node(home, `
    const { mkdirSync, writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    (await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t1");
    const tree = homedir() + "/.herdr/worktrees/demo/t1/tools"; mkdirSync(tree, { recursive: true });
    writeFileSync(tree + "/show.mjs", ${JSON.stringify(CONTENT)}); writeFileSync(tree + "/v2.mjs", ${JSON.stringify(CHANGED)}); writeFileSync(tree + "/big.mjs", ${JSON.stringify(BIG)}); writeFileSync(tree + "/opt.sh", ${JSON.stringify(OPTIONAL)});
    (await import(mod + "/worker/secrets-store.js")).change("demo", { API_KEY: "s3cret-value" });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as, input) => runHere(args, { as, input, methods });
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)})
      results.push(kind === "js" ? await new (Object.getPrototypeOf(async () => {}).constructor)("hubLog", "mod", "go", c[0])(hubLog, mod, go) : kind === "bus" ? await handle(${JSON.stringify(SLOT)}, c[0], c[1], (args, env, input) => go(args, env.COORD_AS_SLOT, input)) : await go(c[0], null, c[1]));
    const repos = Object.fromEntries(Object.entries(hubLog().state().repoPlugins ?? {}).map(([id, r]) => [id, r.plugins ?? {}]));
    const slots = Object.fromEntries(Object.entries(hubLog().state().slots ?? {}).map(([k, x]) => [k, x.plugins?.runbook ?? null]));
    console.log(JSON.stringify({ results, sent, repos, slots }));`);
}
const change = (c) => ["user", ["feature", "scripts", "demo", "--change", JSON.stringify(c)]];
const answer = (r, i) => {
  assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  return JSON.parse(r.results[i].stdout);
};
const to = (r, slot) => r.sent.filter((m) => m.to === slot).map((m) => m.message);
const taskOf = (r, address = "script", slot = SLOT) => r.slots[slot]?.states[address] ?? {};
const asks = (r, slot = SLOT) => (r.slots[slot]?.sections[""] ?? []).filter((o) => o.add?.with?.for === "script").map((o) => [o.add.id, o.add.text, o.add.with]);
// Another slot of demo's, and its own ask to run the script show.
const T2 = ["js", `(await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t2");`];
const askAs = (slot, body) => ["js", `return (await import(mod + "/hub/bus.js")).handle(${JSON.stringify(slot)}, "script", ${JSON.stringify(body)}, (args, env, input) => go(args, env.COORD_AS_SLOT, input));`];

test("a script given by path from a worktree is proposed, and its run a task in the slot's Runbook; approving it runs it, its masked output the task's result, told to the agent", (t) => {
  const r = run(t, [["bus", "script", { name: "show", path: "tools/show.mjs", args: ["a", "b"], description: "Shows it" }], ["js", "return hubLog().state();"], change({ approve: { name: "show", hash: hash(CONTENT) } })]);
  const asked = answer(r, 0);
  assert.equal(asked.asked, true);
  assert.match(asked.said, /demo\/show waits for the user's review, as the task script of your Runbook\. Once they decide, its result \(or their decline\) is that task's, and you're told/);
  const before = r.results[1];
  assert.equal(before.slots[SLOT].plugins.runbook.states.script.state, "running");
  assert.equal(before.repoPlugins.demo.plugins.scripts.runs, undefined, "nothing of its run kept with the scripts");
  assert.deepEqual(asks(r), [["script", "Run demo/show with a b", { for: "script", script: "demo/show", args: ["a", "b"] }]]);
  assert.equal(answer(r, 2).items[0].approved.hash, hash(CONTENT));
  assert.deepEqual([taskOf(r).state, taskOf(r).note, taskOf(r).result], ["done", "It succeeded.", "key [API_KEY] args a,b"]);
  const said = to(r, SLOT);
  assert.equal(said.length, 1, "told once");
  assert.match(said[0], /^Finished since your last Step:\n- script \(Run demo\/show with a b\) finished: It succeeded\.\nkey \[API_KEY\] args a,b\nYour Runbook is done\./);
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
});

test("a run's output too long for a message is kept whole in a file on the slot's machine, which the task names; run directly, it's answered whole", (t) => {
  const r = run(t, [["bus", "script", { name: "big", path: "tools/big.mjs" }], change({ approve: { name: "big", hash: hash(BIG) } }), ["bus", "script", { name: "big" }]]);
  const m = /^It succeeded\. Its output: (\d+) characters, too long for a message, so it's kept whole in (\S+\.txt): read it there\.$/.exec(taskOf(r).note);
  assert.ok(m, JSON.stringify(taskOf(r)));
  assert.ok(to(r, SLOT)[0].includes(m[2]), "the agent is told where");
  const kept = readFileSync(m[2], "utf8").trimEnd().split("\n");
  assert.equal(kept.length, 3000, "every row");
  assert.equal(kept[0], "row 1 [API_KEY]");
  assert.equal(Number(m[1]), kept.join("\n").length);
  assert.deepEqual(answer(r, 2).output.split("\n"), kept, "the direct answer is the whole output too");
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
});

test("a script proposed for later use is a task too: approving finishes it and runs nothing, saying how to run it; the same ask isn't put in twice", (t) => {
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it", args: "[words...]" }],
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it", args: "[words...]" }],
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
  ]);
  assert.match(answer(r, 0).said, /as the task script of your Runbook/);
  assert.deepEqual(asks(r), [["script", "Approve demo/show for later use", { for: "script", script: "demo/show" }]]);
  assert.deepEqual([taskOf(r).state, taskOf(r).result], ["done", undefined]);
  assert.match(taskOf(r).note, /^Approved: run it with `script` \(name demo\/show\)\. Its arguments: \[words\.\.\.\]\. The secrets it uses: API_KEY\.$/);
});

test("one decision answers every slot waiting on a script, each run with its own arguments; a decline finishes each as declined, and its Runbook goes on", (t) => {
  const r = run(t, [
    T2,
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: { id: "work", kind: "work", text: "Work." } })]],
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    ["bus", "script", { name: "show", args: ["x"] }],
    askAs("demo@t2", { name: "show", args: ["y"] }),
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
    ["bus", "script", { name: "show", path: "tools/v2.mjs", args: ["z"] }],
    askAs("demo@t2", { name: "show", args: ["now"] }),
    change({ decline: "show" }),
  ]);
  assert.match(taskOf(r).note, /^Approved/);
  assert.equal(taskOf(r, "script-2").result, "key [API_KEY] args x");
  assert.equal(taskOf(r, "script", "demo@t2").result, "key [API_KEY] args y");
  assert.match(answer(r, 7).output, /args now$/, "a change waiting: what they approved still runs at once");
  assert.deepEqual([taskOf(r, "script-3").state, taskOf(r, "script-3").note], ["done", "The user declined it, so it didn't run. What they approved before still runs, unchanged."]);
  assert.equal(taskOf(r, "work").state, "running", "its agent's own task was never held up");
  assert.deepEqual(r.repos.demo.scripts.items.map((x) => [x.name, x.approved.hash, x.proposed]), [["show", hash(CONTENT), undefined]]);
  assert.match(to(r, SLOT).at(-1), /script-3 \(Run demo\/show with z\) finished: The user declined it[\s\S]*Your current Step, work:/);
});

test("a proposal lives as long as a task waits on it: taken back, its Runbook's task removed or its slot gone, it goes; what was approved stays", (t) => {
  // Two looks of what watches it, each change it asks for made as its process would.
  const look = ["js", `const made = []; const w = (await import(mod + "/hub/feature-scripts.js")).watcher((repo, input) => made.push([repo, input]));
    for (const now of [0, 10000]) w({ state: hubLog().state(), now });
    for (const [repo, input] of made) await go(["feature", "scripts", repo, "--action", "settle"], null, JSON.stringify(input));
    return { made, items: hubLog().state().repoPlugins.demo.plugins.scripts.items.map((x) => [x.name, Boolean(x.approved), Boolean(x.proposed)]) };`];
  const r = run(t, [
    T2,
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    askAs("demo@t2", { name: "show", args: [] }),
    look,
    ["bus", "step", { change: { skip: "script", why: "not needed" } }],
    look,
    ["js", `(await import(mod + "/worker/groups.js")).dropSlot("demo@t2");`],
    look,
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
    ["bus", "script", { name: "show", path: "tools/v2.mjs" }],
    ["bus", "step", { change: { skip: "script-3", why: "not needed" } }],
    look,
  ]);
  assert.deepEqual(r.results[3], { made: [], items: [["show", false, true]] });
  assert.equal(r.results[4].code, 0, r.results[4].stderr);
  assert.deepEqual(r.results[5], { made: [], items: [["show", false, true]] }, "another slot waits on it still");
  assert.deepEqual(r.results[7], { made: [["demo", { drop: "show" }]], items: [] });
  assert.deepEqual(r.results[12], { made: [["demo", { drop: "show" }]], items: [["show", true, false]] });
});

test("a script Wait written into a Runbook holds what follows until the user decides, and is answered when it's reached with the script approved already", (t) => {
  const add = (item) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: item })]];
  const settle = ["js", `const made = []; const w = (await import(mod + "/hub/feature-scripts.js")).watcher((repo, input) => made.push([repo, input]));
    for (const now of [0, 10000]) w({ state: hubLog().state(), now });
    for (const [repo, input] of made) await go(["feature", "scripts", repo, "--action", "settle"], null, JSON.stringify(input));
    return made;`];
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
    add({ id: "ok", kind: "wait", text: "Run it.", with: { for: "script", script: "show", args: ["w"] } }),
    add({ id: "after", kind: "work", text: "After." }),
    settle,
    settle,
  ]);
  assert.deepEqual(r.results[4], [["demo", { slot: SLOT, address: "ok" }]]);
  assert.equal(taskOf(r, "ok").result, "key [API_KEY] args w");
  assert.equal(taskOf(r, "after").state, "running");
  assert.deepEqual(r.results[5], [], "answered once");
});

test("the user's own edit leaves an agent's waiting change waiting, and removing a script leaves it as a new one", (t) => {
  const MINE = "console.log('mine');\n";
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    change({ approve: { name: "show", hash: hash(CONTENT) } }),
    ["bus", "script", { name: "show", path: "tools/v2.mjs", args: ["y"] }],
    ["user", ["feature", "scripts", "demo", "--action", "write"], JSON.stringify({ name: "show", path: "tools/show.mjs", kind: "node", content: MINE, description: "Mine" })],
    ["js", "return hubLog().state().repoPlugins.demo.plugins.scripts.items;"],
    change({ remove: "show" }),
  ]);
  assert.deepEqual(r.results[4].map((x) => [x.approved.hash, x.proposed.hash]), [[hash(MINE), hash(CHANGED)]]);
  assert.deepEqual(r.repos.demo.scripts.items.map((x) => [x.approved, x.proposed.hash]), [[undefined, hash(CHANGED)]]);
  assert.equal(taskOf(r, "script-2").state, "running", "its task still waits for the user");
});

test("a script Wait's form is checked, a decision is the user's alone, and none closes one but it", (t) => {
  const r = run(t, [
    ["bus", "script_propose", { name: "show", path: "tools/show.mjs", description: "Shows it" }],
    ["bus", "step", { change: { add: { kind: "wait", text: "x", with: { for: "script" } }, now: true } }],
    ["js", `return go(["feature", "scripts", "demo", "--change", ${JSON.stringify(JSON.stringify({ approve: { name: "show", hash: hash(CONTENT) } }))}], ${JSON.stringify(SLOT)});`],
    ["js", `return go(["feature", "scripts", "demo", "--action", "settle"], ${JSON.stringify(SLOT)}, JSON.stringify({ drop: "show" }));`],
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ close: "script" })]],
    ["user", ["feature", "scripts", "demo", "--change", JSON.stringify({ drop: "show" })]],
  ]);
  assert.match(r.results[1].stderr, /this Wait's with is \{ for: "script", script: "repo\/name"/);
  assert.match(r.results[2].stderr, /Only the user can/);
  assert.match(r.results[3].stderr, /Only the user can/);
  assert.match(r.results[4].stderr, /demo\/show waits for the user's review: they approve or decline it from this task's Review/);
  assert.match(r.results[5].stderr, /a task waits for the user's review of show/, "a proposal waited on is never dropped");
  assert.equal(taskOf(r).state, "running");
});

test("asks from before their tasks (Run Requests, proposals) are put in their slots' Runbooks once, on a hub's log as it was", (t) => {
  const old = (repo) => ({ seq: 9, imported: ["groups", "default-group", "issues-per-repo", "tasks-retired", "runbooks-copied"], slots: { "demo@t1": {}, "demo@t2": { plugins: { runbook: { template: null, held: false, next: 1, sections: {}, states: {}, copies: {} } } } },
    repoPlugins: { [repo]: { plugins: { scripts: { next: 4, items: [
      { name: "a", approved: { path: "a.sh", hash: "1".repeat(64), content: "#!/bin/sh\n", description: null, args: null, at: "t" } },
      { name: "b", proposed: { path: "b.sh", hash: "2".repeat(64), content: "#!/bin/sh\n", description: null, args: null, by: "demo@t1", at: "t" } },
      { name: "c", proposed: { path: "c.sh", hash: "3".repeat(64), content: "#!/bin/sh\n", description: null, args: null, by: "demo@gone", at: "t" } },
      { name: "d", proposed: { path: "d.sh", hash: "4".repeat(64), content: "#!/bin/sh\n", description: null, args: null, by: "demo@t2", at: "t" } },
    ], runs: [{ id: 3, name: "d", slot: "demo@t2", args: ["x"], at: "t" }] } } } } });
  const home = scratch(t);
  const out = node(home, `const { apply } = await import(mod + "/shared/state.js");
    const old = ${JSON.stringify(old("demo"))};
    const once = apply(old, { seq: 10, at: "2026-12-23T10:00:00.000Z", type: "scripts.asked" });
    const twice = apply(once, { seq: 11, at: "2026-12-23T11:00:00.000Z", type: "scripts.asked" });
    console.log(JSON.stringify({ once, same: JSON.stringify(twice.slots) === JSON.stringify(once.slots) }));`);
  const { slots, repoPlugins, imported } = out.once;
  const of = (slot) => slots[slot].plugins.runbook.sections[""].map((o) => [o.add.id, o.add.text, o.add.with, o.by, o.add.beside]);
  assert.deepEqual(of("demo@t1"), [["script", "Approve demo/b for later use", { for: "script", script: "demo/b" }, "demo@t1", true]]);
  assert.deepEqual(of("demo@t2"), [["script", "Run demo/d with x", { for: "script", script: "demo/d", args: ["x"] }, "demo@t2", true]], "its run alone, not its proposal too");
  assert.equal(slots["demo@t1"].plugins.runbook.states.script.state, "running");
  const scripts = repoPlugins.demo.plugins.scripts;
  assert.deepEqual([Object.keys(scripts), scripts.items.map((x) => x.name)], [["items"], ["a", "b", "d"]], "one no slot asks for any more goes");
  assert.ok(imported.includes("script-asks") && out.same, "once");
});

test("a variable a script reads only with a default isn't a secret it misses: nor kept out of its environment", (t) => {
  const r = run(t, [["bus", "script", { name: "opt", path: "tools/opt.sh" }], change({ approve: { name: "opt", hash: hash(OPTIONAL) } }), ["bus", "script", { name: "opt" }]]);
  const ran = answer(r, 2);
  assert.deepEqual(ran.missing, ["NEEDED_TOKEN"], "only the variable it reads plainly");
  assert.match(ran.output, /^root \S+ key \[API_KEY\]/);
});

test("the user's decision on a script runs what waits for it on machines, so the API runs it in a process of its own", async () => {
  const { quick } = await import("../mods/coordinator/hub/api.js");
  assert.equal(quick(["feature", "scripts", "demo", "--change", "{}"]), false);
  assert.equal(quick(["feature", "tasks", SLOT, "--change", "{}"]), true, "another Feature's change stays in the server");
});

const WAIT = (script, args, more = {}) => ({ kind: "wait", text: args ? `Run ${script}${args.length ? ` with ${args.join(" ")}` : ""}` : `Approve ${script} for later use`, with: { for: "script", script, ...(args ? { args } : {}) }, beside: true, ...more });
const AT = "2026-12-23T10:00:00.000Z";
// A slot's Runbook with `items` added by hand by `by`, each running unless its `state` says otherwise.
const runbookOf = (items, by = SLOT) => ({ template: null, held: false, next: 9, copies: {}, sections: { "": items.map(({ state: _s, ...x }) => ({ add: x, after: null, by, at: AT })).reverse() }, states: Object.fromEntries(items.filter((x) => x.state !== null).map((x) => [x.id, x.state ?? { state: "running", at: AT }])) });
// demo's check approved; deploy proposed by demo@t1, which asks to run it with prod, as demo@t2 does with test; other's
// lint, approved, with a change demo@t1 asks to run.
const POOL = () => ({ imported: ["script-asks"], repos: ["org/demo", "org/other"], slots: { "demo@t2": { machine: "mini", properties: [], badges: [], plugins: { runbook: runbookOf([{ id: "script", ...WAIT("demo/deploy", ["test"]) }], "demo@t2") } } }, repoPlugins: {
  demo: { plugins: { scripts: { items: [
    { name: "check", approved: { path: "tools/check.mjs", hash: "d".repeat(64), content: "console.log(1);\n", description: "Checks it", args: null, at: "t" } },
    { name: "deploy", proposed: { path: "tools/deploy.mjs", hash: "c".repeat(64), content: "console.log(process.env.API_KEY);\n", description: "Deploys the site", args: "<env>", by: SLOT, at: "t" } },
  ] } } },
  other: { plugins: { scripts: { items: [
    { name: "lint", approved: { path: "lint.sh", hash: "a".repeat(64), content: "#!/bin/sh\necho old\n", description: "Lints", args: "[files]", at: "t" }, proposed: { path: "lint.sh", hash: "b".repeat(64), content: "#!/bin/sh\necho new $TOKEN_X\n", description: "Lints", args: "[files]", by: "other@b1", at: "t" } },
  ] } } },
} });
const MINE = () => ({ runbook: runbookOf([{ id: "script", ...WAIT("demo/deploy", ["prod"]) }, { id: "script-2", ...WAIT("other/lint", ["a.js"]) }]) });

// The last thing the popup asked of the hub.
const asked = (v) => v.calls.filter((c) => c[0] === "feature").at(-1).filter((a) => a !== "--json");

test("a slot's ask is a task of its Runbook with Review and no Done, and no line above; Review opens that script alone: what's asked, its content, and Approve, exactly what it shows, or Decline", async () => {
  const v = await slotView(MINE(), { state: POOL() });
  const draw = () => v.view.render(v.theme);
  assert.ok(!textOf(draw()).includes("wait for your review"), "nothing of scripts above the Runbooks");
  const row = textOf(find(draw(), "slot-step-script"));
  assert.ok(row.includes("Run demo/deploy with prod") && row.includes("Wait for you to review the script demo/deploy"), row);
  assert.ok(!find(draw(), "slot-step-script-done"));
  find(draw(), "slot-step-script-review").handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "script-review", slot: SLOT, address: "script" });

  const p = v.popup(v.fake.overlays.at(-1).props);
  const text = textOf(p.render(v.cx));
  for (const want of ["demo/deploy", `${SLOT} asks to run it with prod.`, "A new script: Deploys the site. Uses API_KEY · takes <env>.", "demo@t2 waits for it too, to run it with test: your decision answers it as well.", "Proposed: tools/deploy.mjs", "console.log(process.env.API_KEY);"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(!text.includes("lint"), "that script alone");
  const shown = find(p.render(v.cx), "script-review-content").kids[0].state;
  assert.deepEqual([shown.options.language, shown.options.readonly, shown.value()], ["js", true, "console.log(process.env.API_KEY);\n"], "its content shown read-only, colored as its kind's language");
  assert.deepEqual(Object.keys(shown.options.syntax), ["keyword", "string", "comment", "function", "type", "number", "constant"], "in the theme's colors");

  // Proposed anew while it's open: what's drawn, and approved, is what State holds now.
  await v.event({ type: "plugin.changed", feature: "scripts", repo: "demo", change: { propose: { name: "deploy", path: "tools/deploy.mjs", hash: "e".repeat(64), content: "console.log('new');\n", by: SLOT } } });
  p.shown.codes.keep([{ id: "script-review-content", v: { path: "tools/deploy.mjs", hash: "c".repeat(64), content: "console.log(process.env.API_KEY);\n" } }]);
  let drawn = find(p.render(v.cx), "script-review-content");
  assert.ok(!drawn.kids[0].state?.options && textOf(drawn).includes("console.log('new');") && !textOf(drawn).includes("API_KEY"), `State moved on before the view remade its code: the new content shown plain, never the old: ${textOf(drawn)}`);
  p.shown.keepCode();
  drawn = find(p.render(v.cx), "script-review-content");
  assert.equal(drawn.kids[0].state.value(), "console.log('new');\n", "then colored again");
  find(p.render(v.cx), "script-review-approve").handlers.on_click(null, v.cx);
  assert.equal(textOf(find(p.render(v.cx), "script-review-approve")), "Approving…");
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "deploy", hash: "e".repeat(64) } })], "exactly what's shown approved");
  assert.equal(v.fake.closed.length, 1, "decided, it closes");

  await v.event({ type: "plugin.changed", feature: "scripts", repo: "demo", change: { approve: { name: "deploy", hash: "e".repeat(64) } } });
  assert.ok(!find(draw(), "slot-step-script-review"), "decided: no Review while the hub runs it");
  assert.ok(find(draw(), "slot-step-script-2-review"), "the other still waits");
  const late = textOf(v.popup({ dialog: "script-review", slot: SLOT, address: "script" }).render(v.cx));
  assert.ok(late.includes("demo/deploy isn't waiting for your review now."), late);
});

test("a change to an approved script is reviewed as its diff; declining sends exactly that, and a refusal stays in the popup", async () => {
  let refuse = true;
  const calls = [];
  const v = await slotView(MINE(), { state: POOL(), exec: async (_sh, argv) => {
    calls.push(argv.slice(3));
    return refuse ? { code: 2, stdout: "", stderr: "The hub said no." } : { code: 0, stdout: "{}", stderr: "" };
  } });
  const p = v.popup({ dialog: "script-review", slot: SLOT, address: "script-2" });
  const text = textOf(p.render(v.cx));
  for (const want of ["asks to run it with a.js.", "A change to the script you approved: Lints. Uses TOKEN_X · takes [files].", "Changes from approved: lint.sh", "echo new $TOKEN_X", "echo old"]) assert.ok(text.includes(want), `${want} in ${text}`);
  const line = (row) => ({ bg: typeof row.bg === "string" ? row.bg : null, numbers: [textOf(row.kids[0]), textOf(row.kids[1])], sign: { text: textOf(row.kids[2]), color: row.kids[2].color }, text: textOf(row.kids[3]) });
  assert.deepEqual(find(p.render(v.cx), "script-review-diff").kids.map(line), [
    { bg: null, numbers: ["1", "1"], sign: { text: "", color: "#dim" }, text: "#!/bin/sh" },
    { bg: "#ansi126", numbers: ["2", ""], sign: { text: "−", color: "#ansi1" }, text: "echo old" },
    { bg: "#ansi226", numbers: ["", "2"], sign: { text: "+", color: "#ansi2" }, text: "echo new $TOKEN_X" },
  ], "removed red, added green, unchanged plain");
  find(p.render(v.cx), "script-review-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(textOf(p.render(v.cx)).includes("The hub said no."), textOf(p.render(v.cx)));
  assert.equal(v.fake.closed.length, 0, "still open");
  refuse = false;
  find(p.render(v.cx), "script-review-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked({ calls }), ["feature", "scripts", "other", "--change", JSON.stringify({ decline: "lint" })]);
});

test("a Script Step whose script waits shows Review itself, in its row and its popup, never for a script it runs", async () => {
  const step = (id, script, state) => ({ id, kind: "script", text: `Step ${id}.`, with: { script, args: ["prod"] }, state });
  const v = await slotView({ runbook: runbookOf([step("ship", "deploy", { state: "running", at: AT, waiting: "review" }), step("check", "check", { state: "running", at: AT })]) }, { state: POOL() });
  const draw = () => v.view.render(v.theme);
  assert.ok(!find(draw(), "slot-step-check-review"), "one that runs asks nothing");
  assert.ok(!find(draw(), "slot-step-ship-done"), "decided by its Review alone");
  find(draw(), "slot-step-ship-review").handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "script-review", slot: SLOT, address: "ship" });
  const task = v.popup({ dialog: "slot-task", slot: SLOT, address: "ship" });
  find(task.render(v.cx), "slot-task-review").handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "script-review", slot: SLOT, address: "ship" });
  const text = textOf(v.popup({ dialog: "script-review", slot: SLOT, address: "ship" }).render(v.cx));
  assert.ok(text.includes(`${SLOT}'s Runbook runs it with prod.`), text);
});

test("each ask newly waiting is told once in the bell and lights its slot's dot, both opening that script's review; none for what was there when State came", async () => {
  const { NOTICES, follow } = await import("../mods/coordinator/notices.js");
  const { slotsWaiting } = await import("../mods/coordinator/features.js");
  const { hubState } = await import("../mods/coordinator/hub-state.js");
  const v = await slotView(MINE(), { state: POOL() });
  delete v.fake.shared[NOTICES];
  const panel = v.popup({});
  panel.shown.onState(v.cx);
  const notes = () => v.fake.shared[NOTICES] ?? [];
  assert.deepEqual(notes(), []);
  await v.event({ type: "plugin.changed", feature: "runbook", slot: "demo@t2", change: { add: { kind: "wait", text: "Run other/lint", with: { for: "script", script: "other/lint", args: [] } }, now: true }, by: "demo@t2" });
  panel.shown.onState(v.cx);
  assert.deepEqual(notes().map((n) => n.title), ["demo@t2 asks you to review the script other/lint"]);
  follow(notes()[0]);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "script-review", slot: "demo@t2", address: "script-2" });
  const [first] = slotsWaiting(hubState())[SLOT];
  assert.deepEqual([first.what, first.overlay.props], ["review the script demo/deploy", { dialog: "script-review", slot: SLOT, address: "script" }]);
});

test("the Scripts popup is the library of approved scripts: no count, nothing to approve or decline, a waiting change only said, with where it's decided", async () => {
  const v = await slotView(MINE(), { state: POOL() });
  const panel = v.popup({});
  const icon = find(panel.render(v.cx), "co-scripts");
  assert.equal(icon.tooltip, "Scripts");
  assert.equal(textOf(icon).trim(), "", "no count");
  icon.handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "scripts" });
  const list = v.popup({ dialog: "scripts" });
  let text = textOf(list.render(v.cx));
  for (const want of ["check", "Uses no secrets · names no arguments", "lint", "takes [files]"]) assert.ok(text.includes(want), `${want} in ${text}`);
  for (const not of ["deploy", "Needs review", "NEEDS REVIEW", "TOKEN_X"]) assert.ok(!text.includes(not), `${not} not in ${text}`);

  find(list.render(v.cx), "scripts-row-other/lint").handlers.on_click(null, v.cx);
  text = textOf(list.render(v.cx));
  for (const want of ["other/lint", "Lints", "Approved: lint.sh", `A change to it waits for your review in ${SLOT}'s Runbook.`]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.equal(find(list.render(v.cx), "scripts-content-other/lint").kids[0].state.value(), "#!/bin/sh\necho old\n", "the approved content");
  for (const id of ["scripts-approve", "scripts-decline"]) assert.ok(!find(list.render(v.cx), id), id);
  find(list.render(v.cx), "scripts-remove").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "other", "--change", JSON.stringify({ remove: "lint" })]);
  find(list.render(v.cx), "scripts-back").handlers.on_click(null, v.cx);
  assert.ok(find(list.render(v.cx), "scripts-row-demo/check"), "back to the list");
  assert.ok(textOf(v.popup({ dialog: "scripts", script: "demo/deploy" }).render(v.cx)).includes("demo/deploy isn't an approved script."), "one never approved isn't in it");
});

test("the user writes a script in the Scripts popup, approved for use as it's saved: the hub hashes it, a kind's file name given", (t) => {
  const NEW = "#!/bin/sh\necho hi $API_KEY \"$1\"\n";
  const action = (input) => ["user", ["feature", "scripts", "demo", "--action", "write"], JSON.stringify(input)];
  const r = run(t, [
    action({ name: "hello", kind: "shell", content: NEW, description: "Says hi", args: "<who>" }),
    ["bus", "script", { name: "hello", args: ["you"] }],
    action({ name: "bad", kind: "node", content: "import x from 'left-pad';\n" }),
  ]);
  const hello = answer(r, 0).items.find((x) => x.name === "hello");
  assert.deepEqual([hello.approved.path, hello.approved.hash, hello.approved.description, hello.approved.args, hello.proposed], ["hello.sh", hash(NEW), "Says hi", "<who>", undefined]);
  assert.match(answer(r, 1).output, /^hi \[API_KEY\] you/, "any slot runs it at once");
  assert.match(r.results[2].stderr, /It imports left-pad/);
});

test("New script and Edit in the Scripts popup: the repo, name, kind, what it does, its arguments and its content, saved through the hub's write", async () => {
  const v = await slotView({}, { state: POOL() });
  const list = v.popup({ dialog: "scripts" });
  find(list.render(v.cx), "scripts-new").handlers.on_click(null, v.cx);
  let text = textOf(list.render(v.cx));
  for (const want of ["New script", "Repo", "Name", "Kind", "Shell", "Node", "Python", "What it does", "Arguments", "Saving approves it for use"]) assert.ok(text.includes(want), `${want} in ${text}`);
  find(list.render(v.cx), "scripts-write-repo-org-other").handlers.on_click(null, v.cx);
  assert.equal(list.shown.write.content.options.language, "sh", "a shell script is colored as one");
  const shell = list.shown.write.content;
  find(list.render(v.cx), "scripts-write-kind-node").handlers.on_click(null, v.cx);
  assert.deepEqual([shell.released, list.shown.write.content.options.language, list.shown.write.content.value()], [true, "js", "// Node's own modules only (node:...).\n\n"], "another kind colors it as that kind's language");
  list.shown.write.name.set_value("tidy");
  list.shown.write.description.set_value("Tidies up");
  list.shown.write.content.set_value("console.log(1);\n");
  find(list.render(v.cx), "scripts-write-save").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v).slice(0, 5), ["feature", "scripts", "other", "--action", "write"]);
  assert.deepEqual(JSON.parse(v.calls.at(-1).input), { name: "tidy", kind: "node", content: "console.log(1);\n", description: "Tidies up", args: null });

  const review = v.popup({ dialog: "scripts", script: "demo/check" });
  find(review.render(v.cx), "scripts-edit").handlers.on_click(null, v.cx);
  assert.equal(review.shown.write.name.value(), "check");
  assert.ok(!find(review.render(v.cx), "scripts-write-repo-org-other"), "an edit keeps its repo and name");
  find(review.render(v.cx), "scripts-write-save").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v).slice(0, 5), ["feature", "scripts", "demo", "--action", "write"]);
});
