// Secrets (feature-secrets.js): the Slot view's key opening a popup with its repo's Repo Secrets, each name's state, a
// value set sent to the hub as input alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { MOD } from "./helpers.js";
import { slotView } from "./feature-helpers.js";

test("the Slot view's Secrets opens a popup with its repo's names and states, and a value set there goes to the hub as input", async () => {
  const calls = [];
  const inputs = [];
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push(a);
    if (opts?.input !== undefined) inputs.push({ a, input: opts.input });
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets set demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "API_KEY", declared: true, state: "filled" }, { name: "OLD", declared: false, state: "filled" }] }), stderr: "" };
    if (/ secrets demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "API_KEY", declared: true, state: "missing" }, { name: "OLD", declared: false, state: "filled" }] }), stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { view, cx, fake, theme } = await slotView({}, { exec });
  const tree = view.render(theme);
  assert.ok(find(tree, "slot-secrets"), "the key among the Slot view's buttons");
  assert.ok(!textOf(tree).includes("API_KEY") && !find(tree, "slot-secrets-toggle"), "no Secrets section in the view");
  assert.ok(!calls.some((c) => / secrets demo( |$)/.test(c)), "nothing read until it's opened");

  find(tree, "slot-secrets").handlers.on_click(null, cx);
  const opened = fake.overlays.at(-1);
  assert.deepEqual([opened.kind, opened.props.dialog, opened.props.repo], ["dialog", "secrets", "demo"]);
  fake.props = { ...opened.props, overlay: "ov-secrets" };
  const Secrets = (await import(join(MOD, "features.js"))).featureDialogs().secrets;
  const dialog = new Secrets(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["Secrets of demo", "API_KEY", "Missing", "OLD", "Filled", "Values are kept by the hub, never shown."]) assert.ok(text.includes(want), want);
  assert.ok(calls.some((c) => / secrets demo( |$)/.test(c)), "the repo's names read from the hub");

  dialog.secrets.inputs.API_KEY.set_value("s3cret");
  find(dialog.render(theme), "slot-secrets-save").handlers.on_click(null, cx);
  await cx.settle();
  const set = inputs.find((x) => / secrets set demo( |$)/.test(x.a));
  assert.deepEqual(JSON.parse(set.input), { API_KEY: "s3cret" }, "the value as input, to the slot's repo");
  assert.ok(!calls.some((c) => c.includes("s3cret") || c.includes(Buffer.from('{"API_KEY":"s3cret"}').toString("base64"))), "never in any argument");
  assert.ok(textOf(dialog.render(theme)).includes("Saved API_KEY."));

  // A name removed and one added, in one Save.
  find(dialog.render(theme), "slot-secrets-remove-OLD").handlers.on_click(null, cx);
  assert.ok(textOf(dialog.render(theme)).includes("Removing"));
  dialog.secrets.newName.set_value("NEW_ONE");
  dialog.secrets.newValue.set_value("v2");
  find(dialog.render(theme), "slot-secrets-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(JSON.parse(inputs.filter((x) => / secrets set demo( |$)/.test(x.a)).at(-1).input), { NEW_ONE: "v2", OLD: null });

  // Esc closes it.
  dialog.render(theme).handlers.on_key_down({ key: "escape" }, { stop_propagation() {} });
  assert.deepEqual(fake.closed, ["ov-secrets"]);
});

test("the Secrets popup says how many managed scripts its repo has and how many wait, linking to their review in Scripts", async () => {
  const exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "API_KEY", declared: true, state: "filled" }] }), stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const repoPlugins = { demo: { plugins: { scripts: { items: [
    { name: "deploy", proposed: { path: "tools/deploy.mjs", hash: "c".repeat(64), content: "x", by: "demo@t1", at: "t" } },
    { name: "check", approved: { path: "tools/check.mjs", hash: "d".repeat(64), content: "x", at: "t" } },
  ] } } } };
  const { cx, fake, theme } = await slotView({}, { exec, state: { repoPlugins } });
  fake.props = { dialog: "secrets", repo: "demo", overlay: "ov-secrets" };
  const Secrets = (await import(join(MOD, "features.js"))).featureDialogs().secrets;
  const dialog = new Secrets(null, cx);
  await cx.settle();
  const tree = dialog.render(theme);
  assert.ok(textOf(tree).includes("2 managed scripts, 1 waiting for your review."), textOf(tree));
  find(tree, "slot-secrets-scripts").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "scripts" });
});
