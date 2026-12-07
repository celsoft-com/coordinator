// Feedback (feature-feedback.js, hub/feature-feedback.js): the Slot view's popup filing what the user says, with the
// clipboard's image, as an issue Claude drafts in the slot's repo on the hub, the screenshot its document and a task for
// it on the slot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, makeRepo, json, node, env, MOD, fakeClaude, placeOn } from "./helpers.js";
import { slotView } from "./feature-helpers.js";

const { NOTICES } = await import(join(MOD, "notices.js"));
// The notices Coordinator posted, oldest first.
const notes = () => [...(fake.shared[NOTICES] ?? [])].reverse().map(({ at, ...n }) => n);

test("the user's feedback for a slot: Claude drafts an issue in its repo, the screenshot its document, and the slot gets a task for it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  placeOn(home, "demo", "t1");
  const bin = fakeClaude(home, [
    { slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 },
    { slug: "tidy-header", title: "Tidy the header", body: "The header is cramped.\nTests: it isn't.", type: "task", priority: 3 },
  ]);
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const send = (body, slot = "demo@t1", as = null) => {
    try {
      return { out: JSON.parse(execFileSync("node", [MOD + "/hub/hub-run.js", "feature", "feedback", slot, "--action", "send"], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}`, ...(as ? { COORD_AS_SLOT: as } : {}) }, input: JSON.stringify(body), encoding: "utf8" })) };
    } catch (e) {
      return { err: e.stderr };
    }
  };
  const r = send({ text: "the save button does nothing", image: { type: "png", b64: png.toString("base64") } });
  assert.ok(r.out, r.err);
  assert.deepEqual([r.out.id, r.out.title, r.out.type, r.out.priority, r.out.task], ["demo#save-button-dead", "Save button does nothing", "bug", 2, 1]);
  assert.ok(readFileSync(`${home}/prompt-1`, "utf8").includes("The work:\nthe save button does nothing"), "drafted from what the user said");
  const issue = json(home, ["issue", "demo#save-button-dead"]);
  assert.match(issue.body, /^Clicking Save does nothing\.\nTests: Save saves\.\n\nThe user's screenshot is this issue's document `feedback`/);
  const files = json(home, ["doc", "files", "feedback", "--issue", "demo#save-button-dead"]);
  assert.deepEqual(files.files.sort(), ["index.html", "screenshot.png"]);
  assert.deepEqual(readFileSync(join(files.folder, "screenshot.png")), png, "the screenshot as sent");
  assert.match(readFileSync(join(files.folder, "index.html"), "utf8"), /the save button does nothing.*<img src="screenshot.png"/s);
  // An agent on another machine gets them kept there (its steps' writeTree, here this machine's own).
  const kept = node(home, `const docs = await import(mod + "/hub/docs.js"); const { here } = await import(mod + "/worker/steps.js");
    const got = docs.filesOn(docs.files("demo#save-button-dead", "feedback"), here);
    let refused = null; try { here.writeTree({ rel: "../../escape", files: [] }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ folder: got.folder, refused }));`);
  assert.equal(kept.folder, join(home, ".local/state/coordinator/docs/demo/save-button-dead/feedback/1"));
  assert.deepEqual(readFileSync(join(kept.folder, "screenshot.png")), png);
  assert.match(kept.refused, /isn't a document's folder/);
  // None given: no document, and the next task.
  const plain = send({ text: "the header is cramped", image: null });
  assert.deepEqual([plain.out?.id, plain.out?.task], ["demo#tidy-header", 2], plain.err);
  assert.equal(json(home, ["doc", "ls", "--issue", "demo#tidy-header"]).length, 0);
  const tasks = node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); console.log(JSON.stringify(log.state().slots["demo@t1"].plugins.tasks.items.map((x) => x.text)));`);
  assert.deepEqual(tasks, ["Save button does: save-button-dead", "Tidy the header: tidy-header"]);
  assert.match(send({ text: "x", image: { type: "gif", b64: "" } }).err, /A screenshot is a PNG or a JPEG/);
  const calls = readFileSync(`${home}/calls`, "utf8");
  assert.match(send({ text: "x" }, "demo@nowhere").err, /demo@nowhere isn't a slot the hub has/);
  assert.match(send({ text: "x" }, "demo@t1", "demo@t1").err, /Only the user can run feedback's send\./, "the user's alone");
  assert.equal(readFileSync(`${home}/calls`, "utf8"), calls, "refused before Claude is asked, so no issue is left without its task");
});

test("the task the user's feedback adds to a slot is told to its agent, by its id, as Tasks tells one the user adds", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  placeOn(home, "demo", "t1");
  const bin = fakeClaude(home, [{ slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 }]);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const out = await runHere(["feature", "feedback", "demo@t1", "--action", "send"], { input: JSON.stringify({ text: "the save button does nothing", image: null }), methods: { send: (m) => sent.push(m) } });
    console.log(JSON.stringify({ out, sent }));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.equal(JSON.parse(r.out.stdout).task, 1);
  assert.deepEqual(r.sent, [{ from: { name: "coordinator" }, to: "demo@t1", message: "Task T1 was added to your task list." }]);
});

test("Feedback in the Slot view: a popup with what it's about and the clipboard's image, replaced or taken out; Send files it on the hub for the slot", async () => {
  const calls = [];
  const sent = [];
  let shots = 0;
  let clipboard = "png";
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    // The clipboard's script, on this computer (no machine): the image written where it was told, as the real one does.
    if (a.includes("osascript") && !opts?.on) {
      if (!clipboard) return { code: 0, stdout: "none\n", stderr: "" };
      const file = `${args.at(-1)}.png`;
      execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")"; printf 'shot-%s' "$2" > "$1"; printf c2hvdA== > "$1.b64"`, "sh", file, String(++shots)]);
      return { code: 0, stdout: `png ${file}\n`, stderr: "" };
    }
    if (a.includes("feature feedback")) {
      sent.push({ args: a, input: JSON.parse(opts.input) });
      return { code: 0, stdout: JSON.stringify({ id: "coordinator#save-dead", slug: "save-dead", title: "Save does nothing", task: 4 }), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { view, cx, app, theme } = await slotView({}, { exec });
  const folder = join(app, "coordinator/feedback");
  find(view.render(theme), "slot-feedback").handlers.on_click(null, cx);
  const opened = fake.overlays.at(-1);
  assert.deepEqual([opened.kind, opened.props.dialog, opened.props.slot, opened.props.repo], ["dialog", "feedback", "demo@t1", "demo"]);
  fake.props = { ...opened.props, overlay: "ov-fb" };
  const Feedback = (await import(join(MOD, "features.js"))).featureDialogs().feedback;
  const dialog = new Feedback(null, cx);
  await cx.settle();
  let tree = dialog.render(theme);
  assert.ok(textOf(tree).includes("Feedback for demo@t1") && textOf(tree).includes("Filed as an issue of demo"));
  const first = find(tree, "fb-shot");
  assert.ok(first, "the clipboard's image as it opened");
  assert.match(first.kids[0].path, /^coordinator\/feedback\/clip-.*\.png$/, "drawn from the app's folder");
  const firstFile = join(app, first.kids[0].path);
  assert.equal(readFileSync(firstFile, "utf8"), "shot-1");
  // Replaced: the clipboard's image now, the one before gone.
  find(tree, "fb-paste").handlers.on_click(null, cx);
  await cx.settle();
  tree = dialog.render(theme);
  const second = find(tree, "fb-shot").kids[0].path;
  assert.notEqual(second, first.kids[0].path);
  assert.equal(readFileSync(join(app, second), "utf8"), "shot-2");
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!existsSync(firstFile), "the replaced image taken out of the app's folder");
  // A paste in the text with no text (the image) does the same.
  dialog.text._on.paste_other(null, cx);
  await cx.settle();
  assert.equal(readFileSync(join(app, find(dialog.render(theme), "fb-shot").kids[0].path), "utf8"), "shot-3");
  // Taken out with its ×; a paste with the clipboard holding none leaves none.
  find(dialog.render(theme), "fb-shot-remove").handlers.on_click(null, cx);
  assert.ok(!find(dialog.render(theme), "fb-shot") && textOf(dialog.render(theme)).includes("Paste from clipboard"));
  clipboard = null;
  find(dialog.render(theme), "fb-paste").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(!find(dialog.render(theme), "fb-shot"));
  // Send with nothing said: refused, nothing sent.
  find(dialog.render(theme), "fb-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(textOf(dialog.render(theme)).includes("Say what it's about first.") && !sent.length);
  // With an image again, and what it's about: sent for the slot, then closed with a notice.
  clipboard = "png";
  find(dialog.render(theme), "fb-paste").handlers.on_click(null, cx);
  await cx.settle();
  dialog.text.set_value("  Save does nothing  ");
  find(dialog.render(theme), "fb-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].args, /feature feedback demo@t1 --action send/);
  assert.deepEqual(sent[0].input, { text: "Save does nothing", image: { type: "png", b64: "c2hvdA==" } });
  assert.equal(fake.closed.at(-1), "ov-fb", "closed once sent");
  assert.deepEqual(notes().at(-1), { title: "Filed save-dead", body: "Save does nothing: T4 on demo@t1.", level: "info" });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(readdirSync(folder).filter((f) => !f.startsWith(".")), [], "nothing left in the app's folder once sent");
});
