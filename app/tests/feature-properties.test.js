// Properties (shared/feature-properties.js, feature-properties.js): names and values shown on a slot, set by its agent
// through its bus or by the user, moved once from where the core kept them before, and its Slot view section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, node } from "./helpers.js";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";

const user = (change) => ["user", ["feature", "properties", SLOT, "--change", JSON.stringify(change), "--json"]];
const shown = (items) => items.map((p) => [p.name, p.value, p.link ?? null, p.by]);

test("a slot's properties: set by name, replaced in place, cleared with no value; its agent sets its own through the bus; a name, an https link and its own slot are required", (t) => {
  const r = hubCalls(t, [
    ["bus", "property", { name: "Preview", value: "x.example.com", link: "https://x.example.com" }],
    ["bus", "property", { name: "Version", value: "0.1" }],
    user({ name: " Preview ", value: " y.example.com " }),
    ["bus", "property", { name: "Version" }],
    ["bus", "property", { name: "  ", value: "x" }],
    ["bus", "property", { name: "Docs", value: "x", link: "http://x.example.com" }],
    ["as", "web@t1", ["feature", "properties", SLOT, "--change", JSON.stringify({ name: "Theirs", value: "x" })]],
  ]);
  for (const x of r.results.slice(0, 4)) assert.equal(x.code, 0, x.stderr);
  assert.deepEqual(shown(JSON.parse(r.results[1].stdout).items), [["Preview", "x.example.com", "https://x.example.com", SLOT], ["Version", "0.1", null, SLOT]], "set by its agent");
  assert.deepEqual(shown(r.plugins.properties.items), [["Preview", "y.example.com", null, null]], "replaced in place by the user, trimmed; Version cleared");
  assert.deepEqual([r.results[4].code, r.results[4].stderr.trim()], [2, "A property needs a name."]);
  assert.deepEqual([r.results[5].code, r.results[5].stderr.trim()], [2, "A property's link is an https URL."]);
  assert.deepEqual([r.results[6].code, r.results[6].stderr.trim()], [2, "An agent can change a slot's properties only for its own slot."]);
  assert.deepEqual(r.sent, [], "nothing told to its agent");
});

test("a hub whose log kept properties where the core kept them before has them moved under plugins once as it opens; opened again, nothing moves twice", (t) => {
  const home = scratch(t);
  makeHub(home);
  const dir = join(home, ".local/state/coordinator/log");
  // A log as the hub wrote it before Properties was a Feature: its slot.property Events, State saved, then one more.
  node(home, `const log = (await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)});
    const { IMPORTS } = await import(mod + "/worker/imports.js");
    for (const area of Object.keys(IMPORTS)) log.append({ type: "area.imported", area, data: {} });
    for (const type of ["groups.made", "groups.defaulted", "issues.split"]) log.append({ type });
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "group.saved", name: "t1", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    console.log("{}");`);
  const base = node(home, `console.log((await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)}).state().seq);`);
  let seq = base;
  const old = (e) => appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ type: "slot.property", slot: SLOT, link: null, by: "demo@t1", ...e, seq: ++seq, at: `t${seq}`, schema: 3 })}\n`);
  old({ name: "Preview", value: "x.example.com", link: "https://x.example.com" });
  old({ name: "Version", value: "0.1" });
  old({ name: "Version", value: null });
  node(home, `const log = (await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)}); log.save(); console.log("{}");`);
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).slots[SLOT].properties.length, 1, "saved where the core kept them");
  old({ name: "Build", value: "green", by: "the user" });
  const read = `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); const s = log.state();
    console.log(JSON.stringify({ record: s.slots[${JSON.stringify(SLOT)}], imported: s.imported }));`;
  const first = node(home, read);
  assert.deepEqual(first.record.plugins.properties, { items: [
    { name: "Preview", value: "x.example.com", link: "https://x.example.com", by: "demo@t1", at: `t${base + 1}` },
    { name: "Build", value: "green", by: "the user", at: `t${base + 4}` },
  ] }, "each kept as it was, in order");
  assert.ok(!("properties" in first.record), "nothing left where it was");
  assert.ok(first.imported.includes("feature:properties"));
  assert.deepEqual(node(home, read), first, "opened again: the same State");
  const moves = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "plugin.moved" && e.feature === "properties");
  assert.equal(moves.length, 1, "moved once, by one Event");
});

test("the Slot view's Properties: after its landing, each name and value, a property with a link opening it; none, no section", async () => {
  const items = [{ name: "Preview", value: "pr-7.example.com", link: "https://pr-7.example.com", by: SLOT, at: "t" }, { name: "Version", value: "0.1", by: null, at: "t" }];
  const ran = [];
  const exec = async (cmd, argv) => (ran.push([cmd, ...argv]), { code: 0, stdout: "{}", stderr: "" });
  const { view, cx, theme } = await slotView({ properties: { items } }, { record: { landing: { method: "pr", state: "pr", url: "https://github.com/org/demo/pull/7", at: "t" } }, exec });
  const text = textOf(view.render(theme));
  for (const want of ["Properties", "Preview", "pr-7.example.com", "Version", "0.1"]) assert.ok(text.includes(want), want);
  assert.ok(text.indexOf("Landing") < text.indexOf("Properties") && text.indexOf("Properties") < text.indexOf("Secrets"), "after its landing, before its secrets");
  find(view.render(theme), "slot-prop-Preview").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(ran.some((r) => r.at(-1) === "https://pr-7.example.com"), JSON.stringify(ran));
  const none = await slotView({});
  assert.ok(!textOf(none.view.render(none.theme)).includes("Properties"));
});
