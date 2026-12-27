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

  // A name added.
  dialog.secrets.newName.set_value("NEW_ONE");
  dialog.secrets.newValue.set_value("v2");
  find(dialog.render(theme), "slot-secrets-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(JSON.parse(inputs.filter((x) => / secrets set demo( |$)/.test(x.a)).at(-1).input), { NEW_ONE: "v2" });

  // Esc closes it.
  dialog.render(theme).handlers.on_key_down({ key: "escape" }, { stop_propagation() {} });
  assert.deepEqual(fake.closed, ["ov-secrets"]);
});

test("a secret's trash asks first, then removes it through the hub without Save, keeping what's typed in the other rows", async () => {
  const sent = [];
  let keys = [{ name: "API_KEY", declared: true, state: "filled" }, { name: "OLD", declared: false, state: "filled" }, { name: "OTHER", declared: false, state: "filled" }];
  let refuse = null;
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets set demo( |$)/.test(a)) {
      const values = JSON.parse(opts.input);
      sent.push(values);
      if (refuse) return { code: 1, stdout: "", stderr: refuse };
      keys = keys.flatMap((k) => (values[k.name] !== null ? [k] : k.declared ? [{ ...k, state: "missing" }] : []));
      return { code: 0, stdout: JSON.stringify({ repo: "demo", keys }), stderr: "" };
    }
    if (/ secrets demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys }), stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { cx, fake, theme } = await slotView({}, { exec });
  fake.props = { dialog: "secrets", repo: "demo", overlay: "ov-secrets" };
  const Secrets = (await import(join(MOD, "features.js"))).featureDialogs().secrets;
  const dialog = new Secrets(null, cx);
  await cx.settle();
  const click = async (id) => {
    const el = find(dialog.render(theme), id);
    assert.ok(el, id);
    el.handlers.on_click(null, cx);
    await cx.settle();
  };
  dialog.secrets.inputs.OTHER.set_value("typed");
  dialog.secrets.newName.set_value("NEW_ONE");
  dialog.secrets.newValue.set_value("v2");

  await click("slot-secrets-remove-OLD");
  assert.ok(textOf(find(dialog.render(theme), "slot-secrets-removal")).includes("Remove OLD from demo?"), "it asks first, naming the secret");
  assert.deepEqual(sent, [], "nothing sent before it's confirmed");
  await click("slot-secrets-removal-no");
  assert.ok(!find(dialog.render(theme), "slot-secrets-removal") && find(dialog.render(theme), "slot-secrets-remove-OLD"), "cancelled, its row stays");
  assert.deepEqual(sent, [], "cancelling sends nothing");

  refuse = "The hub's store is locked.";
  await click("slot-secrets-remove-OLD");
  await click("slot-secrets-removal-yes");
  assert.ok(textOf(find(dialog.render(theme), "slot-secrets-removal")).includes("The hub's store is locked."), "a refusal shows where it was clicked");
  assert.ok(find(dialog.render(theme), "slot-secrets-remove-OLD"), "its row still there");

  refuse = null;
  sent.length = 0;
  await click("slot-secrets-removal-yes");
  assert.deepEqual(sent, [{ OLD: null }], "only that name, without Save, nothing typed elsewhere sent");
  const tree = dialog.render(theme);
  assert.ok(!find(tree, "slot-secrets-removal") && !find(tree, "slot-secrets-remove-OLD"), "its row is gone");
  assert.ok(textOf(tree).includes("Removed OLD."), textOf(tree));

  // A name the repo declares stays listed, as Missing.
  await click("slot-secrets-remove-API_KEY");
  assert.ok(textOf(find(dialog.render(theme), "slot-secrets-removal")).includes("stays listed as Missing"));
  await click("slot-secrets-removal-yes");
  assert.deepEqual(sent.at(-1), { API_KEY: null });
  assert.ok(textOf(dialog.render(theme)).includes("Missing") && !find(dialog.render(theme), "slot-secrets-remove-API_KEY"));

  // What was typed elsewhere is still there, for Save.
  assert.equal(dialog.secrets.inputs.OTHER.value(), "typed");
  await click("slot-secrets-save");
  assert.deepEqual(sent.at(-1), { OTHER: "typed", NEW_ONE: "v2" });
});

test("the Secrets popup says how many managed scripts its repo has, never one only waiting for review, linking to Scripts", async () => {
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
  assert.ok(textOf(tree).includes("1 managed script."), textOf(tree));
  find(tree, "slot-secrets-scripts").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "scripts" });
});

test("a value is masked as it's typed; a paste of several lines is refused under its field, saying why, what was typed before kept and nothing joined saved", async () => {
  const sent = [];
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets set demo( |$)/.test(a)) sent.push(JSON.parse(opts.input));
    if (/ secrets (set )?demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "SSH_KEY", declared: true, state: "missing" }] }), stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { cx, fake, theme } = await slotView({}, { exec });
  fake.props = { dialog: "secrets", repo: "demo", overlay: "ov-secrets" };
  const Secrets = (await import(join(MOD, "features.js"))).featureDialogs().secrets;
  const dialog = new Secrets(null, cx);
  await cx.settle();
  const { secrets } = dialog;
  const save = async () => {
    find(dialog.render(theme), "slot-secrets-save").handlers.on_click(null, cx);
    await cx.settle();
  };
  assert.deepEqual([secrets.inputs.SSH_KEY.masked, secrets.newValue.masked], [true, true], "every value masked");
  assert.ok(!secrets.newName.masked, "a name isn't");

  for (const [field, id] of [[secrets.inputs.SSH_KEY, "slot-secrets-refused-SSH_KEY"], [secrets.newValue, "slot-secrets-refused-+value"]]) {
    cx.write_to_clipboard("first\nsecond\n");
    field.set_value("typed");
    field._on.change({}, cx);
    field.paste(cx);
    assert.equal(field.value(), "typed", "what was there before the paste");
    const said = textOf(find(dialog.render(theme), id));
    assert.match(said, /2 lines/);
    assert.match(said, /line breaks would be lost/);
    assert.ok(!said.includes("first"), "never what was pasted");
    field.set_value("");
    field._on.change({}, cx);
    assert.ok(!find(dialog.render(theme), id), "gone once the field changes");
    field.paste(cx);
  }
  await save();
  assert.deepEqual(sent, [], "nothing saved with its lines joined");

  // One line, even copied with the break after it, is pasted as it is.
  cx.write_to_clipboard("sk-1\n");
  secrets.inputs.SSH_KEY.paste(cx);
  assert.ok(!find(dialog.render(theme), "slot-secrets-refused-SSH_KEY"));
  await save();
  assert.deepEqual(sent, [{ SSH_KEY: "sk-1" }]);
});
