// What the user typed survives Mod sync's reload of the mod (drafts.js): Mod sync keeps every field's typed text just
// before it copies the coordinator mod in, and Herdr's reload makes each copy anew from the new files, with the same
// props, each field holding that text again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fake } from "herdr";
import { fakeCx } from "gpui-kit";
import { MOD, appMods, API, fakeHubApi, scratch } from "./helpers.js";

const KEPT = "coordinator.drafts";
const HUB = { machine: "mini", development: "~/Development", online: true };

fakeHubApi(fake);
const APP = scratch();
execFileSync("ln", ["-s", appMods(), join(APP, "mods")]);

// One build of the mod, as Herdr loads it: its main.js and hub-state.js from `mod`, following the hub's State.
async function build(mod) {
  const { default: Coordinator } = await import(join(mod, "main.js"));
  const { followHub } = await import(join(mod, "hub-state.js"));
  await followHub(() => {});
  // A copy of it shown with these props, as Herdr makes one.
  return (props) => {
    fake.props = props;
    const view = new Coordinator();
    const cx = fakeCx();
    view.init({}, cx);
    view.render(cx);
    return { view, shown: view.shown, cx, props };
  };
}

test("text typed into open dialogs and the Slot view is back in their fields after Mod sync reloads the mod, over what State fills in; a secret's value is never kept", async (t) => {
  Object.assign(fake, {
    appHome: APP,
    coordCurrent: ["mini"],
    exec: async () => ({ code: 1, stdout: "", stderr: "not in this test" }),
    machines: [{ name: null, layout: "ready" }, { name: "mini", layout: "ready" }],
    shared: { "coordinator.settings": { hub: "mini", seen: HUB, github: { home: "x" }, api: { mini: API("mini") } } },
    spaces: [],
    agents: [],
    terminals: [],
    props: {},
    overlays: [],
  });
  fake.hubState = { seq: 1, imported: [], messages: [], pending: {}, seen: {}, slots: {}, agents: {}, issues: { t9: { title: "Old title", repos: ["coordinator"], body: "Old body" } }, docs: {}, changes: {}, hub: {} };
  const show = await build(MOD);

  const feedback = show({ dialog: "feedback", slot: "coordinator@t9", repo: "coordinator", overlay: "o1" });
  feedback.shown.text.set_value("the save button does nothing");
  const issue = show({ dialog: "issue", slug: "t9", overlay: "o2" });
  assert.deepEqual([issue.shown.title.value(), issue.shown.body.value()], ["Old title", "Old body"], "an issue being edited, filled from State");
  issue.shown.title.set_value("A better title");
  issue.shown.body.set_value("What it's really about");
  const secrets = show({ dialog: "secrets", repo: "coordinator", overlay: "o3" });
  secrets.shown.secrets.show({ keys: [{ name: "API_KEY", state: "empty" }] });
  secrets.shown.secrets.inputs.API_KEY.set_value("sk-not-for-keeping");
  secrets.shown.secrets.newName.set_value("TOKEN");
  secrets.shown.secrets.newValue.set_value("also-not-for-keeping");
  const slot = show({ view: "slot" });
  slot.shown.draft.set_value("please rebase");

  // Mod sync of the coordinator mod: the text kept before rsync copies the new files in.
  let kept = null;
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "dev", target: "u@dev" }] }), stderr: "" });
  t.after(() => (fake.hc = null));
  fake.exec = async (cmd, args, opts) => {
    if (cmd === "rsync") return ((kept = structuredClone(fake.shared[KEPT])), { code: 0, stdout: ">f.st...... main.js\n", stderr: "" });
    if (opts?.on === "dev" && String(args?.[1]).includes("version.json")) return { code: 0, stdout: 'coordinator\t{"version":999999}\n', stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { Syncer } = await import(join(MOD, "sync.js"));
  assert.equal((await new Syncer().tick({ machine: "dev", folder: "~/m" })).error, null);
  assert.ok(kept, "kept before rsync changed the mod");
  const all = JSON.stringify(kept);
  for (const secret of ["sk-not-for-keeping", "also-not-for-keeping"]) assert.ok(!all.includes(secret), "a secret's value is never kept");
  assert.ok(all.includes("TOKEN"), "a new secret's name is");

  // The reload: the mod's new files, a new build of every module, each copy made again with its props.
  const reloaded = join(scratch(t), "coordinator");
  cpSync(MOD, reloaded, { recursive: true });
  const again = await build(reloaded);
  assert.equal(again(feedback.props).shown.text.value(), "the save button does nothing");
  const issue2 = again(issue.props).shown;
  assert.deepEqual([issue2.title.value(), issue2.body.value()], ["A better title", "What it's really about"], "what was typed, over the issue State fills in");
  assert.equal(issue2.loaded, true, "State had been filled in");
  const secrets2 = again(secrets.props).shown.secrets;
  secrets2.show({ keys: [{ name: "API_KEY", state: "empty" }] });
  assert.deepEqual([secrets2.inputs.API_KEY.value(), secrets2.newName.value(), secrets2.newValue.value()], ["", "TOKEN", ""]);
  const slot2 = again(slot.props);
  assert.equal(slot2.shown.draft.value(), "please rebase");

  // A field made again in the same load (its section remade, another slot shown) isn't given the text twice.
  slot2.shown.draft.set_value("");
  const { fieldState } = await import(join(reloaded, "drafts.js"));
  const { InputState } = await import("gpui-base");
  fake.props = slot.props;
  assert.equal(fieldState("message", InputState).value(), "");

  // A copy closing takes what was kept for it out; the rest stays for a reload that comes again.
  again(feedback.props).view.close();
  assert.equal(fake.shared[KEPT][JSON.stringify(feedback.props)], undefined);
  assert.ok(fake.shared[KEPT][JSON.stringify(issue.props)]);
});

test("every text field in the mod is made through drafts.js, so a new dialog can't lose its text to a reload", () => {
  const files = readdirSync(MOD, { recursive: true }).filter((f) => f.endsWith(".js"));
  const made = files.filter((f) => /\b(InputState|TextareaState|EditorState)\.new\(/.test(readFileSync(join(MOD, f), "utf8")));
  assert.deepEqual(made, [], "made with fieldState (drafts.js) instead");
});
