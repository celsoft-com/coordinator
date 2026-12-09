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

test("a managed script waiting for review is shown whole in the Secrets popup with the secrets it names, and the user's Approve sends exactly that content's hash", async () => {
  const content = 'console.log(process.env.API_KEY);\n';
  const hash = "c".repeat(64);
  const calls = [];
  const exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets demo( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "API_KEY", declared: true, state: "filled" }, { name: "OTHER", declared: false, state: "filled" }] }), stderr: "" };
    if (/ feature scripts demo --change /.test(a)) return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const repoPlugins = { demo: { plugins: { scripts: { items: [
    { name: "deploy", proposed: { path: "tools/deploy.mjs", hash, content, description: "Deploys the site", args: "<env>", by: "demo@t1", at: "t" } },
    { name: "check", approved: { path: "tools/check.mjs", hash: "d".repeat(64), content: "x", at: "t" } },
  ] } } } };
  const { cx, fake, theme } = await slotView({}, { exec, state: { repoPlugins } });
  fake.props = { dialog: "secrets", repo: "demo", overlay: "ov-secrets" };
  const Secrets = (await import(join(MOD, "features.js"))).featureDialogs().secrets;
  const dialog = new Secrets(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["MANAGED SCRIPTS", "deploy", "Waits for you", "tools/deploy.mjs", "Proposed by demo@t1", "Deploys the site", "It uses API_KEY.", "It takes <env>.", "any repo's slot run it with that repo's secrets", content.trim(), "check", "Approved", "tools/check.mjs"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(!text.includes("It uses API_KEY, OTHER"), "only the names its content uses");
  find(dialog.render(theme), "slot-secrets-script-approve-deploy").handlers.on_click(null, cx);
  await cx.settle();
  const sent = calls.find((c) => / feature scripts demo --change /.test(c));
  assert.deepEqual(JSON.parse(sent.slice(sent.indexOf("--change ") + 9).split(" --")[0]), { approve: { name: "deploy", hash } });
});
