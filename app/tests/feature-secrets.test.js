// Secrets (feature-secrets.js): the key in the panel's header opening a popup with the hub's secrets, one list for every
// repo: each name's state, a value set sent to the hub as input alone, and a name repos had different values for picked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { MOD } from "./helpers.js";
import { slotView } from "./feature-helpers.js";

// The popup as its key in the panel's header opens it, its commands answered by `exec`.
async function opened(exec) {
  const { view, cx, fake, theme, popup } = await slotView({}, { exec });
  assert.ok(!find(view.render(theme), "slot-secrets"), "no key of its own in the Slot view");
  find(popup({}).render(cx), "co-secrets").handlers.on_click(null, cx);
  const { kind, props } = fake.overlays.at(-1);
  assert.deepEqual([kind, props], ["dialog", { dialog: "secrets" }]);
  fake.props = { ...props, overlay: "ov-secrets" };
  const { featureDialogs } = await import(join(MOD, "features.js"));
  const dialog = new (featureDialogs().secrets)(null, cx);
  await cx.settle();
  const click = async (id) => {
    const el = find(dialog.render(theme), id);
    assert.ok(el, id);
    el.handlers.on_click(null, cx);
    await cx.settle();
  };
  return { dialog, cx, fake, theme, click };
}

// A stand-in for the hub's `secrets`: its list of `keys`, what it was sent (`sent`, a value's change; `kept`, a pick),
// every command's words (`calls`), and `refuse`, what it refuses a change with.
function hub(keys) {
  const h = { keys, sent: [], kept: [], calls: [], refuse: null };
  h.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    h.calls.push(a);
    const ok = () => ({ code: 0, stdout: JSON.stringify({ keys: h.keys }), stderr: "" });
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (h.refuse && / secrets (set|keep)/.test(a)) return { code: 1, stdout: "", stderr: h.refuse };
    if (/ secrets set( |$)/.test(a)) {
      const values = JSON.parse(opts.input);
      h.sent.push(values);
      h.keys = h.keys.flatMap((k) => (!(k.name in values) ? [k] : values[k.name] !== null ? [{ ...k, state: "filled" }] : k.declared.length ? [{ ...k, state: "missing" }] : []));
      return ok();
    }
    const keep = / secrets keep (\S+) (\S+)/.exec(a);
    if (keep) {
      h.kept.push([keep[1], keep[2]]);
      h.keys = h.keys.map((k) => (k.name === keep[1] ? { name: k.name, declared: k.declared, state: "filled" } : k));
      return ok();
    }
    if (/ secrets( |$)/.test(a)) return ok();
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  return h;
}

test("Secrets in the panel's header opens the one list, each name's state, and a value set there goes to the hub as input", async () => {
  const h = hub([{ name: "API_KEY", declared: ["demo"], state: "missing" }, { name: "OLD", declared: [], state: "filled" }]);
  const { dialog, cx, fake, theme, click } = await opened(h.exec);
  const text = textOf(dialog.render(theme));
  for (const want of ["Secrets", "One list for every repo.", "API_KEY", "Missing", "OLD", "Filled", "Values are kept by the hub, never shown."]) assert.ok(text.includes(want), want);

  dialog.secrets.inputs.API_KEY.set_value("s3cret");
  await click("secrets-save");
  assert.deepEqual(h.sent, [{ API_KEY: "s3cret" }], "the value as input");
  assert.ok(!h.calls.some((c) => c.includes("s3cret") || c.includes(Buffer.from('{"API_KEY":"s3cret"}').toString("base64"))), "never in any argument");
  assert.ok(textOf(dialog.render(theme)).includes("Saved API_KEY."));

  // A name added.
  dialog.secrets.newName.set_value("NEW_ONE");
  dialog.secrets.newValue.set_value("v2");
  await click("secrets-save");
  assert.deepEqual(h.sent.at(-1), { NEW_ONE: "v2" });

  // Esc closes it.
  dialog.render(theme).handlers.on_key_down({ key: "escape" }, { stop_propagation() {} });
  assert.deepEqual(fake.closed, ["ov-secrets"]);
});

test("a name repos had different values for is picked with a button per value, asked first since the others are deleted, never typed over or removed", async () => {
  const h = hub([{ name: "API_KEY", declared: [], state: "differs", from: [["web", "api"], ["billing"]] }, { name: "OTHER", declared: [], state: "filled" }]);
  const { dialog, theme, click } = await opened(h.exec);
  const drawn = () => dialog.render(theme);
  assert.match(textOf(drawn()), /Pick one/);
  assert.match(textOf(drawn()), /web, api and billing had different values\. Scripts run without it until you pick\./);
  assert.ok(!find(drawn(), "secrets-remove-API_KEY"));
  assert.match(textOf(find(drawn(), "secrets-keep-API_KEY-web")), /Keep web and api's/);
  dialog.secrets.inputs.OTHER.set_value("typed");

  await click("secrets-keep-API_KEY-billing");
  const asked = textOf(find(drawn(), "secrets-asked"));
  assert.ok(asked.includes("Keep billing's API_KEY, for every repo?") && asked.includes("Its other values are deleted"), asked);
  assert.deepEqual(h.kept, [], "nothing picked before it's confirmed");
  await click("secrets-asked-no");
  assert.ok(!find(drawn(), "secrets-asked"));

  h.refuse = "The hub's store is locked.";
  await click("secrets-keep-API_KEY-billing");
  await click("secrets-asked-yes");
  assert.ok(textOf(find(drawn(), "secrets-asked")).includes("The hub's store is locked."));
  h.refuse = null;
  await click("secrets-asked-yes");
  assert.deepEqual([h.kept, h.sent], [[["API_KEY", "billing"]], []]);
  assert.match(textOf(drawn()), /Kept billing's API_KEY\./);
  assert.ok(!find(drawn(), "secrets-keep-API_KEY-web") && find(drawn(), "secrets-remove-API_KEY"), "a secret like any other now");
  assert.equal(dialog.secrets.inputs.OTHER.value(), "typed", "what's typed elsewhere stays");
});

test("a secret's trash asks first, then removes it through the hub without Save, keeping what's typed in the other rows", async () => {
  const h = hub([{ name: "API_KEY", declared: ["demo"], state: "filled" }, { name: "OLD", declared: [], state: "filled" }, { name: "OTHER", declared: [], state: "filled" }]);
  const { dialog, theme, click } = await opened(h.exec);
  const drawn = () => dialog.render(theme);
  dialog.secrets.inputs.OTHER.set_value("typed");
  dialog.secrets.newName.set_value("NEW_ONE");
  dialog.secrets.newValue.set_value("v2");

  await click("secrets-remove-OLD");
  assert.ok(textOf(find(drawn(), "secrets-asked")).includes("Remove OLD, for every repo?"), "it asks first, naming the secret");
  await click("secrets-asked-no");
  assert.ok(!find(drawn(), "secrets-asked") && find(drawn(), "secrets-remove-OLD"), "cancelled, its row stays");
  assert.deepEqual(h.sent, [], "nothing sent before it's confirmed");

  h.refuse = "The hub's store is locked.";
  await click("secrets-remove-OLD");
  await click("secrets-asked-yes");
  assert.ok(textOf(find(drawn(), "secrets-asked")).includes("The hub's store is locked."), "a refusal shows where it was clicked");
  h.refuse = null;
  await click("secrets-asked-yes");
  assert.deepEqual(h.sent, [{ OLD: null }], "only that name, without Save, nothing typed elsewhere sent");
  assert.ok(!find(drawn(), "secrets-asked") && !find(drawn(), "secrets-remove-OLD"), "its row is gone");
  assert.ok(textOf(drawn()).includes("Removed OLD."));

  // A name a repo declares stays listed, as Missing.
  await click("secrets-remove-API_KEY");
  assert.ok(textOf(find(drawn(), "secrets-asked")).includes("demo declares this name, so it stays listed as Missing"));
  await click("secrets-asked-yes");
  assert.deepEqual(h.sent.at(-1), { API_KEY: null });
  assert.ok(textOf(drawn()).includes("Missing") && !find(drawn(), "secrets-remove-API_KEY"));

  // What was typed elsewhere is still there, for Save.
  await click("secrets-save");
  assert.deepEqual(h.sent.at(-1), { OTHER: "typed", NEW_ONE: "v2" });
});

test("a value is masked as it's typed; a paste of several lines is refused under its field, saying why, what was typed before kept and nothing joined saved", async () => {
  const sent = [];
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (/ secrets set( |$)/.test(a)) sent.push(JSON.parse(opts.input));
    if (/ secrets( set)?( |$)/.test(a)) return { code: 0, stdout: JSON.stringify({ keys: [{ name: "SSH_KEY", declared: ["demo"], state: "missing" }] }), stderr: "" };
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { dialog, cx, theme } = await opened(exec);
  const { secrets } = dialog;
  const save = async () => {
    find(dialog.render(theme), "secrets-save").handlers.on_click(null, cx);
    await cx.settle();
  };
  assert.deepEqual([secrets.inputs.SSH_KEY.masked, secrets.newValue.masked], [true, true], "every value masked");
  assert.ok(!secrets.newName.masked, "a name isn't");

  for (const [field, id] of [[secrets.inputs.SSH_KEY, "secrets-refused-SSH_KEY"], [secrets.newValue, "secrets-refused-+value"]]) {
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
  assert.ok(!find(dialog.render(theme), "secrets-refused-SSH_KEY"));
  await save();
  assert.deepEqual(sent, [{ SSH_KEY: "sk-1" }]);
});
