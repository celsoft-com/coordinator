// Repo Runbooks (shared/feature-repo-runbooks.js): a repo's own Runbooks kept in State, made and changed by its own
// agents on the bus and by the user in the Runbooks popup, used by its slots over every other scope, and replacing the
// default Runbooks of an event it binds its own to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";
import { libraryOf } from "../mods/coordinator/shared/feature-templates.js";
import { bound, templateOf } from "../mods/coordinator/shared/runbook.js";
import { apply } from "../mods/coordinator/shared/state.js";

const work = (text, on) => ({ ...(on ? { on } : {}), items: [{ id: "go", kind: "work", text }] });
const stateWith = ({ kept = {}, files = {}, yours = {} } = {}) => ({
  repos: ["org/demo", "org/other"],
  hubPlugins: { hub: { plugins: { templates: { shipped: SHIPPED, yours } } } },
  repoOwn: { "org/demo": { runbooks: files } },
  repoPlugins: { demo: { plugins: { "repo-runbooks": { runbooks: kept } } } },
});

test("a repo's kept Runbooks come first for its slots, then its files, the user's and Coordinator's; one it binds to an event replaces the default there, in its slots alone", () => {
  const s = stateWith({ kept: { deploy: work("Kept deploy."), review: work("Demo's review.", ["start"]) }, files: { deploy: work("Files deploy.") }, yours: { deploy: work("Your deploy.") } });
  assert.equal(templateOf(libraryOf(s, "demo@t1"), "deploy").items[0].text, "Kept deploy.");
  assert.equal(templateOf(libraryOf(s, "other@t1"), "deploy").items[0].text, "Your deploy.");
  assert.deepEqual(bound(libraryOf(s, "demo@t1"), "start"), ["review"], "the repo's choice for start replaces the default");
  assert.deepEqual(bound(libraryOf(s, "other@t1"), "start"), bound(libraryOf(stateWith(), "other@t1"), "start"), "other repos keep the default");
  const copy = stateWith({ kept: { change: { from: "change" } } });
  assert.deepEqual(bound(libraryOf(copy, "demo@t1"), "start"), bound(libraryOf(copy, "other@t1"), "start"), "a copy that sets no events keeps the default's");
});

test("a repo's agent makes, changes and binds Runbooks for its repo on the bus, no landing, answered with every Runbook its slots can use; another repo's agent is refused", (t) => {
  const change = (c) => ["as", "other@t1", ["feature", "repo-runbooks", "demo", "--change", JSON.stringify(c)]];
  const r = hubCalls(t, [
    ["bus", "runbooks", { save: "deploy", template: work("Ship it.") }],
    ["bus", "runbooks", { apply: "deploy", op: { add: { id: "check", kind: "work", text: "Check it." }, after: "go" } }],
    ["bus", "runbooks", { bind: "deploy", on: ["start"] }],
    ["bus", "runbooks", {}],
    change({ remove: "deploy" }),
    ["bus", "runbooks", { bind: "nope", on: ["start"] }],
  ]);
  for (const i of [0, 1, 2, 3]) assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  const read = JSON.parse(r.results[3].stdout);
  assert.equal(read.repo, "demo");
  assert.deepEqual(read.runbooks.deploy.on, ["start"]);
  assert.deepEqual(read.runbooks.deploy.items.map((x) => x.id), ["go", "check"]);
  assert.equal(read.available.deploy, "kept");
  assert.notEqual(r.results[4].code, 0);
  assert.match(r.results[4].stderr, /only for its own repo/);
  assert.match(r.results[5].stderr ?? r.results[5].stdout, /There's no Runbook nope/);
});

test("runbooks with a name answers that Runbook's Steps from whichever scope holds it, Coordinator's land Runbook included, with what a copy inherits applied", (t) => {
  const r = hubCalls(t, [
    ["bus", "runbooks", { name: "land" }],
    ["bus", "runbooks", { apply: "land", op: { remove: "approve" } }],
    ["bus", "runbooks", { name: "land" }],
    ["bus", "runbooks", { name: "nope" }],
  ]);
  for (const i of [0, 1, 2, 3]) assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  const shipped = JSON.parse(r.results[0].stdout).runbook;
  assert.equal(shipped.scope, "shipped");
  assert.deepEqual(shipped.items.map((x) => x.id), SHIPPED.land.items.map((x) => x.id));
  assert.deepEqual(shipped.items.find((x) => x.id === "approve").with, { for: "user", label: "Land" }, "an agent sees the shipped land Runbook's own Wait");
  const kept = JSON.parse(r.results[2].stdout).runbook;
  assert.deepEqual([kept.scope, kept.from], ["kept", "land"]);
  assert.deepEqual(kept.items.map((x) => x.id), ["summary", "go", "landed"], "its Override applied to what it inherits");
  assert.match(JSON.parse(r.results[3].stdout).error, /There's no Runbook nope/);
});

test("the Runbooks popup lists a repo's kept Runbooks under it, edited there like the user's; Copy for a repo makes a repo's own copy inheriting the one shown", async () => {
  const state = stateWith({ kept: { deploy: work("Ship it.", ["start"]) } });
  const v = await slotView({}, { state });
  const p = v.popup({ dialog: "runbooks", template: "org/demo:deploy" });
  const text = textOf(p.render(v.cx));
  assert.ok(text.includes("In demo") && text.includes("Ship it.") && text.includes("demo's own, kept by the hub"), text);
  find(p.render(v.cx), "tpl-on-agent").handlers.on_click(null, v.cx);
  find(p.render(v.cx), "tpl-step-go-remove").handlers.on_click(null, v.cx);
  find(p.render(v.cx), "tpl-confirm-yes").handlers.on_click(null, v.cx);
  await v.cx.settle();
  const q = v.popup({ dialog: "runbooks", template: "change" });
  find(q.render(v.cx), "tpl-for-repo").handlers.on_click(null, v.cx);
  find(q.render(v.cx), "tpl-for-repo-pick-org-other").handlers.on_click(null, v.cx);
  await v.cx.settle();
  const sent = v.calls.map((c) => c.join(" "));
  for (const c of [{ bind: "deploy", on: ["start", "agent"] }, { apply: "deploy", op: { remove: "go" } }]) assert.ok(sent.some((x) => x.includes(`feature repo-runbooks demo --change ${JSON.stringify(c)}`)), `${JSON.stringify(c)} in ${sent.join("\n")}`);
  assert.ok(sent.some((x) => x.includes(`feature repo-runbooks other --change ${JSON.stringify({ save: "change", template: { from: "change" } })}`)), sent.join("\n"));
});

test("an agent saving a Step with the wrong with is refused with the right form, on runbooks and on step; catalog says each kind's with; a save from before replays as it was", (t) => {
  const script = (w) => ({ items: [{ id: "publish", kind: "script", text: "Publish.", with: w }] });
  const r = hubCalls(t, [
    ["bus", "runbooks", { save: "model-change", template: script({ name: "publish" }) }],
    ["bus", "runbooks", { save: "model-change", template: script({ script: "publish", args: [] }) }],
    ["bus", "step", { change: { add: { kind: "script", text: "Publish.", with: { name: "publish" } } } }],
    ["bus", "catalog", { type: "runbooks" }],
    ["bus", "catalog", { type: "step" }],
  ]);
  const said = (x) => `${x.stdout ?? ""}${x.stderr ?? ""}${x.error ?? ""}`;
  assert.notEqual(r.results[0].code ?? 0, 0, JSON.stringify(r.results[0]));
  assert.match(said(r.results[0]), /Script Step's with is \{ script: "repo\/name"/);
  assert.equal(r.results[1].code ?? 0, 0, JSON.stringify(r.results[1]));
  assert.notEqual(r.results[2].code ?? 0, 0, JSON.stringify(r.results[2]));
  assert.match(said(r.results[2]), /Script Step's with is/);
  for (const i of [3, 4]) assert.match(said(r.results[i]), /script: "repo\/name".*args\?/, `catalog ${i}`);

  const event = { seq: 1, type: "plugin.changed", feature: "repo-runbooks", repo: "demo", change: { save: "old", template: script({ name: "publish" }) }, at: "2026-12-01T00:00:00.000Z", by: SLOT };
  const s = { seq: 0, repos: ["org/demo"], repoPlugins: {} };
  assert.deepEqual(apply(s, event).repoPlugins.demo.plugins["repo-runbooks"].runbooks.old.items[0].with, { name: "publish" }, "replayed as it was");
  assert.throws(() => apply(s, event, { strict: true }), /Script Step's with is/);
});
