// Managed scripts approved just in time (hub/feature-scripts.js): `script` on one the user hasn't approved is never
// refused for it: the slot's Run Request is kept, and the user's decision answers it, an approval running it exactly as
// `script` would and messaging the slot its masked output, a decline telling it it didn't run. And the Scripts icon in
// the panel's header (feature-scripts.js): the pool listed with each script's state, its review, and the bell's notices.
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
    writeFileSync(tree + "/show.mjs", ${JSON.stringify(CONTENT)}); writeFileSync(tree + "/v2.mjs", ${JSON.stringify(CHANGED)}); writeFileSync(tree + "/big.mjs", ${JSON.stringify(BIG)}); writeFileSync(tree + "/opt.sh", ${JSON.stringify(OPTIONAL)});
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

test("a run's output too long for a message is kept whole in a file on the slot's machine, which the message names; run directly, it's answered whole", (t) => {
  const r = run(t, [["bus", "script", { name: "big", path: "tools/big.mjs" }], change({ approve: { name: "big", hash: hash(BIG) } }), ["bus", "script", { name: "big" }]]);
  const [said] = to(r, SLOT);
  const m = /^The user approved the managed script demo\/big, and your run of it ran now\. It succeeded\. Its output: (\d+) characters, too long for a message, so it's kept whole in (\S+\.txt): read it there\.$/.exec(said);
  assert.ok(m, said);
  assert.ok(!said.includes("cut"), "nothing cut");
  const kept = readFileSync(m[2], "utf8").trimEnd().split("\n");
  assert.equal(kept.length, 3000, "every row");
  assert.equal(kept[0], "row 1 [API_KEY]");
  assert.equal(Number(m[1]), kept.join("\n").length);
  const direct = answer(r, 2).output.split("\n");
  assert.deepEqual(direct, kept, "the direct answer is the whole output too");
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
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

test("a variable a script reads only with a default isn't a secret it misses: nor kept out of its environment", (t) => {
  const r = run(t, [["bus", "script", { name: "opt", path: "tools/opt.sh" }], change({ approve: { name: "opt", hash: hash(OPTIONAL) } }), ["bus", "script", { name: "opt" }]]);
  const ran = answer(r, 2);
  assert.deepEqual(ran.missing, ["NEEDED_TOKEN"], "only the variable it reads plainly");
  assert.match(ran.output, /^root \S+ key \[API_KEY\]/);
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

const POOL = () => ({ repos: ["org/demo", "org/other"], repoPlugins: {
  demo: { plugins: { scripts: { next: 2, items: [
    { name: "check", approved: { path: "tools/check.mjs", hash: "d".repeat(64), content: "console.log(1);\n", description: "Checks it", args: null, at: "t" } },
    { name: "deploy", proposed: { path: "tools/deploy.mjs", hash: "c".repeat(64), content: "console.log(process.env.API_KEY);\n", description: "Deploys the site", args: "<env>", by: SLOT, at: "t" } },
  ], runs: [{ id: 1, name: "deploy", slot: SLOT, args: ["prod"], at: "t" }] } } },
  other: { plugins: { scripts: { items: [
    { name: "lint", approved: { path: "lint.sh", hash: "a".repeat(64), content: "#!/bin/sh\necho old\n", description: "Lints", args: "[files]", at: "t" }, proposed: { path: "lint.sh", hash: "b".repeat(64), content: "#!/bin/sh\necho new $TOKEN_X\n", description: "Lints", args: "[files]", by: "other@b1", at: "t" } },
  ] } } },
} });

// The last thing the popup asked of the hub.
const asked = (v) => v.calls.filter((c) => c[0] === "feature").at(-1).filter((a) => a !== "--json");

test("the Scripts icon shows how many wait and lists the pool by repo with states; a script's review approves exactly what it shows, declines and removes", async () => {
  const v = await slotView({}, { state: POOL() });
  const panel = v.popup({});
  const icon = find(panel.render(v.cx), "co-scripts");
  assert.equal(icon.tooltip, "Scripts");
  assert.equal(textOf(icon).trim(), "2", "deploy and lint wait for the user");
  icon.handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "scripts" });
  const list = v.popup({ dialog: "scripts" });
  let text = textOf(list.render(v.cx));
  for (const want of ["NEEDS REVIEW", "demo/deploy", "Needs review", "Uses API_KEY · takes <env>", "other/lint", "Changed since approval", "Uses TOKEN_X · takes [files]", "check", "Approved", "Uses no secrets · names no arguments"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(text.indexOf("other/lint") < text.indexOf("check"), "those waiting first, then each repo's approved");

  find(list.render(v.cx), "scripts-row-other/lint").handlers.on_click(null, v.cx);
  text = textOf(list.render(v.cx));
  for (const want of ["other/lint", "Lints", "Proposed by other@b1, a change to what you approved.", "Changes from approved: lint.sh", "echo new $TOKEN_X", "echo old"]) assert.ok(text.includes(want), `${want} in ${text}`);
  const diff = find(list.render(v.cx), "scripts-diff-other/lint");
  const line = (row) => ({ bg: typeof row.bg === "string" ? row.bg : null, numbers: [textOf(row.kids[0]), textOf(row.kids[1])], sign: { text: textOf(row.kids[2]), color: row.kids[2].color }, text: textOf(row.kids[3]) });
  assert.deepEqual(diff.kids.map(line), [
    { bg: null, numbers: ["1", "1"], sign: { text: "", color: "#dim" }, text: "#!/bin/sh" },
    { bg: "#ansi126", numbers: ["2", ""], sign: { text: "−", color: "#ansi1" }, text: "echo old" },
    { bg: "#ansi226", numbers: ["", "2"], sign: { text: "+", color: "#ansi2" }, text: "echo new $TOKEN_X" },
  ], "removed red, added green, unchanged plain");
  find(list.render(v.cx), "scripts-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "other", "--change", JSON.stringify({ decline: "lint" })]);
  find(list.render(v.cx), "scripts-remove").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "other", "--change", JSON.stringify({ remove: "lint" })]);

  const review = v.popup({ dialog: "scripts", script: "demo/deploy" });
  text = textOf(review.render(v.cx));
  for (const want of ["demo/deploy", "Deploys the site", "Waiting to run it", `${SLOT} with prod`, "console.log(process.env.API_KEY);"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(!find(review.render(v.cx), "scripts-remove"), "nothing approved to remove");
  const shown = find(review.render(v.cx), "scripts-content-demo/deploy").kids[0].state;
  assert.deepEqual([shown.options.language, shown.options.readonly, shown.value()], ["js", true, "console.log(process.env.API_KEY);\n"], "its content shown read-only, colored as its kind's language");
  assert.deepEqual(Object.keys(shown.options.syntax), ["keyword", "string", "comment", "function", "type", "number", "constant"], "in the theme's colors");
  assert.equal(find(review.render(v.cx), "scripts-content-demo/deploy").kids[0].state, shown, "kept while its content is the same");
  await v.event({ type: "plugin.changed", feature: "scripts", repo: "demo", change: { propose: { name: "deploy", path: "tools/deploy.mjs", hash: "d".repeat(64), content: "console.log('new');\n", by: SLOT } } });
  // Another view caught State up, and this one draws before its own tick remakes its code: its state still the old.
  review.shown.codes.keep([{ id: "scripts-content-demo/deploy", v: { path: "tools/deploy.mjs", hash: "c".repeat(64), content: "console.log(process.env.API_KEY);\n" } }]);
  let drawn = find(review.render(v.cx), "scripts-content-demo/deploy");
  assert.ok(!drawn.kids[0].state?.options && textOf(drawn).includes("console.log('new');") && !textOf(drawn).includes("API_KEY"), `State moved on before the view remade its code: the new content shown plain, never the old: ${textOf(drawn)}`);
  review.shown.keepCode();
  drawn = find(review.render(v.cx), "scripts-content-demo/deploy");
  assert.equal(drawn.kids[0].state.value(), "console.log('new');\n", "then colored again");
  find(review.render(v.cx), "scripts-approve").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "deploy", hash: "d".repeat(64) } })], "exactly what's shown approved");
  find(review.render(v.cx), "scripts-back").handlers.on_click(null, v.cx);
  assert.ok(find(review.render(v.cx), "scripts-row-demo/check"), "back to the list");
});

test("a Run Request or a proposal newly waiting is told once in the bell, its click opening that script's review; none for what was there when State came", async () => {
  const { NOTICES, follow } = await import("../mods/coordinator/notices.js");
  const v = await slotView({}, { state: POOL() });
  delete v.fake.shared[NOTICES];
  const panel = v.popup({});
  panel.shown.onState(v.cx);
  const notes = () => v.fake.shared[NOTICES] ?? [];
  assert.deepEqual(notes(), []);
  await v.event({ type: "plugin.changed", feature: "scripts", repo: "demo", change: { ask: { name: "deploy", slot: "demo@t2", args: [] } } });
  panel.shown.onState(v.cx);
  await v.event({ type: "plugin.changed", feature: "scripts", repo: "other", change: { propose: { name: "fmt", path: "fmt.sh", hash: "e".repeat(64), content: "#!/bin/sh\n", by: "other@b1" } } });
  panel.shown.onState(v.cx);
  assert.deepEqual(notes().map((n) => n.title), ["other/fmt waits for your review", "demo@t2 asks to run demo/deploy"]);
  follow(notes()[1]);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "slot-scripts", slot: "demo@t2" }, "a slot's Run Request opens that slot's own review");
});

test("a script its slot asked to run, or proposed, is reviewed in that slot's own popup, opened from a line in its Slot view: its content or diff, Approve exactly what it shows and Decline; gone once the user decides", async () => {
  const state = POOL();
  state.repoPlugins.other.plugins.scripts.runs = [{ id: 1, name: "lint", slot: SLOT, args: ["a.js"], at: "t" }];
  state.repoPlugins.other.plugins.scripts.next = 2;
  state.repoPlugins.demo.plugins.scripts.items.push({ name: "fmt", proposed: { path: "fmt.sh", hash: "e".repeat(64), content: "#!/bin/sh\necho fmt\n", description: "Formats", args: null, by: "demo@t2", at: "t" } });
  const v = await slotView({}, { state });
  const line = textOf(find(v.view.render(v.theme), "slot-scripts-ask"));
  assert.ok(line.includes("2 scripts wait for your review: demo/deploy, other/lint") && !textOf(v.view.render(v.theme)).includes("console.log"), `only a line in the Slot view: ${line}`);
  find(v.view.render(v.theme), "slot-scripts-open").handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "slot-scripts", slot: SLOT });
  const p = v.popup({ dialog: "slot-scripts", slot: SLOT });
  const draw = () => p.render(v.cx);
  let text = textOf(draw());
  assert.ok(text.includes(`${SLOT} asks you`), text);
  for (const want of [
    "It asks to run demo/deploy with prod. A new script: Deploys the site. Uses API_KEY · takes <env>.", "Proposed: tools/deploy.mjs", "console.log(process.env.API_KEY);",
    "It asks to run other/lint with a.js. A change to the script you approved: Lints. Uses TOKEN_X · takes [files].", "Changes from approved: lint.sh", "echo new $TOKEN_X",
  ]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(!text.includes("fmt"), "another slot's proposal isn't this slot's ask");
  assert.ok(find(draw(), "slot-script-other/lint-diff"), "a change shows as its diff");

  find(draw(), "slot-script-demo/deploy-approve").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "deploy", hash: "c".repeat(64) } })]);
  find(draw(), "slot-script-other/lint-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v), ["feature", "scripts", "other", "--change", JSON.stringify({ decline: "lint" })]);

  await v.event({ type: "plugin.changed", feature: "scripts", repo: "demo", change: { approve: { name: "deploy", hash: "c".repeat(64) } } });
  text = textOf(draw());
  assert.ok(!text.includes("demo/deploy"), `decided, its ask is gone: ${text}`);
  assert.ok(text.includes("other/lint"), "the other still waits");
});

test("a script a slot proposed with script_propose is its ask too, with no Run Request", async () => {
  const state = POOL();
  state.repoPlugins.demo.plugins.scripts.runs = [];
  const v = await slotView({}, { state });
  assert.ok(textOf(find(v.view.render(v.theme), "slot-scripts-ask")).includes("demo/deploy waits for your review."));
  const p = v.popup({ dialog: "slot-scripts", slot: SLOT });
  const text = textOf(p.render(v.cx));
  assert.ok(text.includes("It proposed demo/deploy. A new script: Deploys the site."), text);
  assert.ok(find(p.render(v.cx), "slot-script-demo/deploy-approve"));
});

test("the user writes a script in the Scripts popup, approved for use as it's saved: the hub hashes it, a kind's file name given, and a proposal waiting on it answered as an approval would", (t) => {
  const NEW = "#!/bin/sh\necho hi $API_KEY \"$1\"\n";
  const action = (input) => ["user", ["feature", "scripts", "demo", "--action", "write"], JSON.stringify(input)];
  const r = run(t, [
    action({ name: "hello", kind: "shell", content: NEW, description: "Says hi", args: "<who>" }),
    ["bus", "script", { name: "hello", args: ["you"] }],
    ["bus", "script", { name: "show", path: "tools/show.mjs", args: ["x"], description: "Shows it" }],
    action({ name: "show", path: "tools/show.mjs", kind: "node", content: "console.log('mine');\n", description: "Mine" }),
    action({ name: "bad", kind: "node", content: "import x from 'left-pad';\n" }),
  ]);
  const hello = answer(r, 0).items.find((x) => x.name === "hello");
  assert.deepEqual([hello.approved.path, hello.approved.hash, hello.approved.description, hello.approved.args, hello.proposed], ["hello.sh", hash(NEW), "Says hi", "<who>", undefined]);
  assert.match(answer(r, 1).output, /^hi \[API_KEY\] you/, "any slot runs it at once");
  const show = answer(r, 3).items.find((x) => x.name === "show");
  assert.deepEqual([show.approved.content, show.proposed], ["console.log('mine');\n", undefined], "the user's version over the proposal");
  assert.deepEqual(r.repos.demo.scripts.runs, [], "the run waiting on it answered");
  assert.ok(to(r, SLOT).some((m) => m.startsWith("The user approved the managed script demo/show, and your run of it with x ran now. It succeeded. Its output:\nmine")), JSON.stringify(r.sent));
  assert.match(r.results[4].stderr, /It imports left-pad/);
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
