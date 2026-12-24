// Feedback (feature-feedback.js, hub/feature-feedback.js): the Slot view's popup filing what the user says, with the
// clipboard's image, as an issue Claude drafts in the slot's repo on the hub, the screenshot its document, and the Runbooks bound
// to an issue being created added to the slot for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, makeRepo, json, node, env, MOD, fakeClaude, placeOn } from "./helpers.js";
import { slotView, openedAsAnotherCloses } from "./feature-helpers.js";

const { NOTICES } = await import(join(MOD, "notices.js"));
// Coordinator's Runbooks put in the hub's State, as its server does as it starts.
const shipRunbooks = (home) => node(home, `const { SHIPPED } = await import(mod + "/shared/runbook-templates.js"); (await import(mod + "/worker/records.js")).changeFeature("hub", "templates", { ship: SHIPPED }, null); console.log("{}");`);
// The notices Coordinator posted, oldest first.
const notes = () => [...(fake.shared[NOTICES] ?? [])].reverse().map(({ at, ...n }) => n);

test("the user's feedback for a slot: Claude drafts an issue in its repo, the screenshot its document, and the Runbooks bound to an issue being created are added to the slot for it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  placeOn(home, "demo", "t1");
  shipRunbooks(home);
  const bin = fakeClaude(home, [
    { slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 },
    { slug: "tidy-header", title: "Tidy the header", body: "The header is cramped.\nTests: it isn't.", type: "task", priority: 3 },
    { slug: "menu-misplaced", title: "Menu misplaced", body: "The menu opens off screen.\nTests: it opens on screen.", type: "bug", priority: 2 },
  ]);
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const send = (body, slot = "demo@t1", as = null) => {
    try {
      return { out: JSON.parse(execFileSync("node", [MOD + "/hub/hub-run.js", "feature", "feedback", slot, "--action", "send"], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}`, ...(as ? { COORD_AS_SLOT: as } : {}) }, input: JSON.stringify(body), encoding: "utf8" })) };
    } catch (e) {
      return { err: e.stderr };
    }
  };
  const r = send({ text: "the save button does nothing", images: [{ type: "png", b64: png.toString("base64") }] });
  assert.ok(r.out, r.err);
  assert.deepEqual([r.out.id, r.out.title, r.out.type, r.out.priority], ["demo#save-button-dead", "Save button does nothing", "bug", 2]);
  assert.ok(readFileSync(`${home}/prompt-1`, "utf8").includes("The work:\nthe save button does nothing"), "drafted from what the user said");
  const issue = json(home, ["issue", "demo#save-button-dead"]);
  assert.match(issue.body, /^Clicking Save does nothing\.\nTests: Save saves\.\n\nThe user's screenshot is this issue's document `feedback`/);
  const files = json(home, ["doc", "files", "feedback", "--issue", "demo#save-button-dead"]);
  assert.deepEqual(files.files.sort(), ["index.html", "screenshot.png"]);
  assert.deepEqual(readFileSync(join(files.folder, "screenshot.png")), png, "the screenshot as sent");
  assert.match(readFileSync(join(files.folder, "index.html"), "utf8"), /the save button does nothing.*<img src="screenshot.png"/s);
  // An agent on another machine gets them kept there (its steps' writeTree, here this machine's own).
  const kept = node(home, `const docs = await import(mod + "/hub/docs.js"); const { here } = await import(mod + "/worker/steps.js");
    const got = await docs.filesOn(docs.files("demo#save-button-dead", "feedback"), here);
    let refused = null; try { here.writeTree({ rel: "../../escape", files: [] }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ folder: got.folder, refused }));`);
  assert.equal(kept.folder, join(home, ".local/state/coordinator/docs/demo/save-button-dead/feedback/1"));
  assert.deepEqual(readFileSync(join(kept.folder, "screenshot.png")), png);
  assert.match(kept.refused, /isn't a document's folder/);
  // None given: no document, and the next Goal.
  const plain = send({ text: "the header is cramped", images: [] });
  assert.equal(plain.out?.id, "demo#tidy-header", plain.err);
  assert.equal(json(home, ["doc", "ls", "--issue", "demo#tidy-header"]).length, 0);
  const goals = node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); console.log(JSON.stringify(log.state().slots["demo@t1"].plugins.runbook.sections[""].map((o) => [o.add.include, o.add.issue, o.add.goal, o.add.facts])));`);
  assert.deepEqual(goals, [[["created"], "save-button-dead", "Save button does nothing", { source: "feedback" }], [["created"], "tidy-header", "Tidy the header", { source: "feedback" }]], "Coordinator's created Runbook, a Goal for each issue, from feedback");
  // Several: each kept in the document under its own name, in order, all named in the issue's body and shown on its page.
  const jpg = Buffer.from("ffd8ffe000104a464946", "hex");
  const png3 = Buffer.from("89504e470d0a1a0a0003", "hex");
  const many = send({ text: "the menu opens off screen", images: [png, jpg, png3].map((b, i) => ({ type: i === 1 ? "jpeg" : "png", b64: b.toString("base64") })) });
  assert.equal(many.out?.id, "demo#menu-misplaced", many.err);
  assert.match(json(home, ["issue", "demo#menu-misplaced"]).body, /\n\nThe user's 3 screenshots are this issue's document `feedback`: `docs` on the bus, with its name, gives its files, screenshot\.png, screenshot-2\.jpg, screenshot-3\.png among them; read them all\.$/);
  const several = json(home, ["doc", "files", "feedback", "--issue", "demo#menu-misplaced"]);
  assert.deepEqual(several.files.sort(), ["index.html", "screenshot-2.jpg", "screenshot-3.png", "screenshot.png"]);
  assert.deepEqual([readFileSync(join(several.folder, "screenshot.png")), readFileSync(join(several.folder, "screenshot-2.jpg")), readFileSync(join(several.folder, "screenshot-3.png"))], [png, jpg, png3]);
  assert.match(readFileSync(join(several.folder, "index.html"), "utf8"), /<img src="screenshot.png".*<img src="screenshot-2.jpg".*<img src="screenshot-3.png"/s);
  assert.match(send({ text: "x", images: [{ type: "png", b64: "" }, { type: "gif", b64: "" }] }).err, /A screenshot is a PNG or a JPEG/, "every one checked");
  assert.match(send({ text: "x", images: [{ type: "gif", b64: "" }] }).err, /A screenshot is a PNG or a JPEG/);
  const calls = readFileSync(`${home}/calls`, "utf8");
  assert.match(send({ text: "x" }, "demo@nowhere").err, /demo@nowhere isn't a slot the hub has/);
  assert.match(send({ text: "x" }, "demo@t1", "demo@t1").err, /Only the user can run feedback's send\./, "the user's alone");
  assert.equal(readFileSync(`${home}/calls`, "utf8"), calls, "refused before Claude is asked, so no issue is left without its Runbooks");
});

test("the Runbook the user's feedback adds to a slot is handed to its agent as its current Step when it's between tasks, filled with the new issue's facts", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  placeOn(home, "demo", "t1");
  shipRunbooks(home);
  const bin = fakeClaude(home, [{ slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 }]);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const out = await runHere(["feature", "feedback", "demo@t1", "--action", "send"], { input: JSON.stringify({ text: "the save button does nothing", images: [] }), methods: { send: (m) => sent.push(m) } });
    console.log(JSON.stringify({ out, sent }));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.deepEqual(r.sent.map((m) => [m.to, m.message.split("\n").slice(0, 2).join("\n").slice(0, 90)]), [["demo@t1", "Your current Step, created/do:\nWork on demo#save-button-dead, Save button does nothing, cr"]]);
});

test("feedback filed while the slot's agent is on a Step queues behind it, and the agent is told once: what was added, its issue and that it waits", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  placeOn(home, "demo", "t1");
  shipRunbooks(home);
  const bin = fakeClaude(home, [{ slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 }]);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = []; const methods = { send: (m) => sent.push(m) };
    await runHere(["feature", "runbook", "demo@t1", "--change", JSON.stringify({ add: { kind: "work", text: "Coordinate the group." } })], { methods });
    const before = sent.length;
    const out = await runHere(["feature", "feedback", "demo@t1", "--action", "send"], { input: JSON.stringify({ text: "the save button does nothing", images: [] }), methods });
    console.log(JSON.stringify({ out, sent: sent.slice(before) }));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.deepEqual(r.sent.map((m) => [m.to, m.message]), [["demo@t1", "Added to your Runbook: created, Save button does nothing (demo#save-button-dead). It waits behind your current Step, s1."]]);
});

test("Feedback in the Slot view: a popup with what it's about and screenshots, the clipboard's image as it opens and each pasted after it, any taken out; Send files it on the hub for the slot", async () => {
  const calls = [];
  const sent = [];
  // What the clipboard holds now: a PNG of its size in pixels, carrying its name, or null for none. Wider than the
  // dialog, as the user's own screenshot was.
  let clipboard = "shot-1";
  const sizes = { "shot-1": [1600, 200], "shot-2": [400, 1600] };
  const png = (name) => {
    const [w, h] = sizes[name] ?? [784, 116];
    const head = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(head);
    head.write("IHDR", 12);
    head.writeUInt32BE(w, 16);
    head.writeUInt32BE(h, 20);
    return Buffer.concat([head, Buffer.from(name)]);
  };
  const exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    // The clipboard's script, on this computer (no machine): the image written where it was told, as the real one does.
    if (a.includes("osascript") && !opts?.on) {
      if (!clipboard) return { code: 0, stdout: "none\n", stderr: "" };
      const file = `${args.at(-1)}.png`;
      execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")"; cat > "$1"; base64 < "$1" | tr -d '\\n' > "$1.b64"`, "sh", file], { input: png(clipboard) });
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
  // Filed from the slot's Issues popup, its header's +.
  find(view.render(theme), "slot-repo-issues").handlers.on_click(null, cx);
  const RepoIssues = (await import(join(MOD, "features.js"))).featureDialogs()["repo-issues"];
  const issues = new RepoIssues(null, cx);
  fake.props = { ...fake.overlays.at(-1).props, overlay: "ov-ri" };
  find(issues.render(theme), "ri-new").handlers.on_click(null, cx);
  const opened = fake.overlays.at(-1);
  assert.deepEqual([opened.kind, opened.props.dialog, opened.props.slot, opened.props.repo], ["dialog", "feedback", "demo@t1", "demo"]);
  fake.props = { ...opened.props, overlay: "ov-fb" };
  const Feedback = (await import(join(MOD, "features.js"))).featureDialogs().feedback;
  const dialog = new Feedback(null, cx);
  await cx.settle();
  // The screenshots shown, each by the bytes of its file in the app's folder.
  const shown = () => {
    const tree = dialog.render(theme);
    const out = [];
    for (let i = 1; find(tree, `fb-shot-${i}`); i++) out.push(readFileSync(join(app, find(tree, `fb-shot-${i}`).kids[0].path)).subarray(24).toString());
    return out;
  };
  // Drawn once Herdr has laid out the row the screenshots go in, which says how wide it is (zoomed, as Herdr's sizes are).
  assert.ok(!find(dialog.render(theme), "fb-shot-1"), "not drawn before its room is known");
  const room = (width, zoom = 1) => {
    fake.zoom = zoom;
    find(dialog.render(theme), "fb-shots").handlers.on_size_change({ width: width * zoom, height: 160 * zoom }, cx);
  };
  room(524);
  const tree = dialog.render(theme);
  assert.ok(textOf(tree).includes("Feedback for demo@t1") && textOf(tree).includes("Filed as an issue of demo"));
  assert.match(find(tree, "fb-shot-1").kids[0].path, /^coordinator\/feedback\/clip-.*\.png$/, "drawn from the app's folder");
  // Each screenshot whole in its room, however wide or tall: scaled to its width or the greatest height, whichever is
  // smaller, its shape kept, never cropped (its image fills its box, drawn contained), its × on its top right corner.
  const box = (i) => {
    const shot = find(dialog.render(theme), `fb-shot-${i}`);
    const x = find(shot, `fb-shot-${i}-remove`);
    assert.ok(x && x.styles.absolute && x.styles.top === x.styles.right && x.handlers.on_click, "its × inside it, at its top right, clickable");
    assert.equal(shot.kids[0].styles.size_full, true, "its image fills it");
    assert.equal(shot.styles.overflow_hidden, true);
    return [shot.styles.w, shot.styles.h];
  };
  assert.deepEqual(box(1), [524, 65], "a wide one fits the dialog's width");
  assert.deepEqual(shown(), ["shot-1"], "the clipboard's image as it opened");
  assert.ok(textOf(tree).includes("Add from clipboard"));
  // Added from the clipboard: another, after the one there, each in a file of its own.
  clipboard = "shot-2";
  find(dialog.render(theme), "fb-paste").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(shown(), ["shot-1", "shot-2"]);
  // A paste in the text with no text (the image) adds one too.
  clipboard = "shot-3";
  dialog.text._on.paste_other(null, cx);
  await cx.settle();
  assert.deepEqual(shown(), ["shot-1", "shot-2", "shot-3"]);
  assert.deepEqual([box(1), box(2), box(3)], [[524, 65], [37, 150], [524, 77]], "a tall one fits the greatest height");
  // In a small window, each fits what's left, its × still on it; at another zoom, the same.
  room(260);
  assert.deepEqual([box(1), box(2), box(3)], [[260, 32], [37, 150], [260, 38]]);
  room(260, 1.5);
  assert.deepEqual([box(1), box(2), box(3)], [[260, 32], [37, 150], [260, 38]]);
  fake.zoom = 1;
  const paths = [1, 2, 3].map((i) => find(dialog.render(theme), `fb-shot-${i}`).kids[0].path);
  assert.equal(new Set(paths).size, 3, "one paste never overwrites another's file");
  // The same image again isn't added twice, its file taken out.
  dialog.text._on.paste_other(null, cx);
  await cx.settle();
  assert.deepEqual(shown(), ["shot-1", "shot-2", "shot-3"]);
  assert.ok(textOf(dialog.render(theme)).includes("That image is here already."));
  // One taken out with its ×, the others kept; its file gone.
  find(dialog.render(theme), "fb-shot-2-remove").handlers.on_click(null, cx);
  assert.deepEqual(shown(), ["shot-1", "shot-3"]);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!existsSync(join(app, paths[1])), "a removed image taken out of the app's folder");
  assert.ok(existsSync(join(app, paths[0])) && existsSync(join(app, paths[2])));
  // A paste with the clipboard holding none leaves them, saying so.
  clipboard = null;
  find(dialog.render(theme), "fb-paste").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(shown(), ["shot-1", "shot-3"]);
  assert.ok(textOf(dialog.render(theme)).includes("The clipboard holds no image now."));
  // All taken out: none, and Paste from clipboard.
  find(dialog.render(theme), "fb-shot-1-remove").handlers.on_click(null, cx);
  find(dialog.render(theme), "fb-shot-1-remove").handlers.on_click(null, cx);
  assert.ok(!find(dialog.render(theme), "fb-shot-1") && textOf(dialog.render(theme)).includes("Paste from clipboard"));
  // Send with nothing said: refused, nothing sent.
  find(dialog.render(theme), "fb-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(textOf(dialog.render(theme)).includes("Say what it's about first.") && !sent.length);
  // With two images again, and what it's about: sent for the slot, both in order, then closed with a notice.
  for (const c of ["shot-4", "shot-5"]) {
    clipboard = c;
    find(dialog.render(theme), "fb-paste").handlers.on_click(null, cx);
    await cx.settle();
  }
  dialog.text.set_value("  Save does nothing  ");
  find(dialog.render(theme), "fb-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(sent.length, 1);
  assert.match(sent[0].args, /feature feedback demo@t1 --action send/);
  const b64 = (s) => png(s).toString("base64");
  assert.deepEqual(sent[0].input, { text: "Save does nothing", images: [{ type: "png", b64: b64("shot-4") }, { type: "png", b64: b64("shot-5") }] });
  assert.equal(fake.closed.at(-1), "ov-fb", "closed once sent");
  assert.ok(!notes().some((n) => /Filed/.test(n.title)), "filed is routine: no notice");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(readdirSync(folder).filter((f) => !f.startsWith(".")), [], "nothing left in the app's folder once sent");
});

test("a Send that settles after Mod sync reloaded the mod still closes the dialog it was sent from, so the user never sends it twice", async () => {
  let answer;
  const exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("osascript")) return { code: 0, stdout: "none\n", stderr: "" };
    if (a.includes("feature feedback")) return new Promise((r) => { answer = () => r({ code: 0, stdout: JSON.stringify({ id: "coordinator#save-dead", task: 1 }), stderr: "" }); });
    return { code: 1, stdout: "", stderr: "not in this test" };
  };
  const { cx, theme } = await slotView({}, { exec });
  fake.props = { dialog: "feedback", slot: "demo@t1", repo: "demo", overlay: "ov-fb-reload" };
  const Feedback = (await import(join(MOD, "features.js"))).featureDialogs().feedback;
  const dialog = new Feedback(null, cx);
  await cx.settle();
  dialog.text.set_value("Save does nothing");
  find(dialog.render(theme), "fb-send").handlers.on_click(null, cx);
  while (!answer) await new Promise((r) => setTimeout(r, 5));
  // Herdr made the copy anew meanwhile: the one whose send settles now reads no overlay from props().
  fake.props = { ...fake.props, overlay: null };
  answer();
  await cx.settle();
  assert.equal(fake.closed.at(-1), "ov-fb-reload", "the dialog it was sent from closed");
  assert.equal(dialog.error, null, "nothing went wrong");
});

test("an issue sent on to another repo is opened there with its text, documents and screenshots, and the first closed naming it, its Goals taken out of the slots working on it, each told; the user's alone", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  placeOn(home, "demo", "t1");
  shipRunbooks(home);
  const bin = fakeClaude(home, [{ slug: "group-name", title: "Show the group name", body: "Show the group name.\nTests: it's shown.", type: "feature", priority: 2 }]);
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const filed = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(["feature", "feedback", "demo@t1", "--action", "send"], { input: ${JSON.stringify(JSON.stringify({ text: "show the group name", images: [{ type: "png", b64: png.toString("base64") }] }))}, methods: { send: () => {} } });
    console.log(JSON.stringify(out));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(filed.code, 0, filed.stderr);
  const forward = (body, as = null) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const out = await runHere(["feature", "feedback", "demo", "--action", "forward"], { input: ${JSON.stringify(JSON.stringify(body))}, as: ${JSON.stringify(as)}, methods: { send: (m) => sent.push(m) } });
    console.log(JSON.stringify({ out, sent }));`);
  assert.match(forward({ issue: "demo#group-name", to: "other" }, "demo@t1").out.stderr, /Only the user can run feedback's forward\./);
  assert.match(forward({ issue: "demo#group-name", to: "demo" }).out.stderr, /demo#group-name is demo's already\./);
  assert.match(forward({ issue: "demo#group-name", to: "nowhere" }).out.stderr, /nowhere isn't on the hub's list of repos/);
  const r = forward({ issue: "demo#group-name", to: "other" });
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.equal(JSON.parse(r.out.stdout).id, "other#group-name");
  const made = json(home, ["issue", "other#group-name"]);
  const was = json(home, ["issue", "demo#group-name"]);
  assert.deepEqual([made.title, made.type, made.priority, made.state], ["Show the group name", "feature", 2, "open"]);
  assert.equal(made.body, was.body, "its text as it was");
  const files = json(home, ["doc", "files", "feedback", "--issue", "other#group-name"]);
  assert.deepEqual(files.files.sort(), ["index.html", "screenshot.png"]);
  assert.deepEqual(readFileSync(join(files.folder, "screenshot.png")), png, "its screenshot as the user gave it");
  assert.equal(was.state, "closed");
  assert.equal(was.closed.note, "Sent on to other#group-name.");
  const goals = node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); const { treeOf } = await import(mod + "/shared/feature-runbook.js"); const s = log.state(); console.log(JSON.stringify(treeOf(s.slots["demo@t1"].plugins.runbook, s, "demo@t1").items.map((x) => x.issue)));`);
  assert.deepEqual(goals, [], "its Goal taken out of the slot that worked on it");
  assert.deepEqual(r.sent.map((m) => [m.to, m.message.split("\n")[0]]), [["demo@t1", "The user sent demo#group-name on to other#group-name, closing it: its Goal is out of your Runbook, and its work isn't yours."]]);
  assert.match(forward({ issue: "demo#group-name", to: "other" }).out.stderr, /demo#group-name is closed\./, "once");
});

test("Feedback opened from the Issues popup, which closes in the same moment, reads the clipboard's image, and a paste after adds another", async () => {
  // A 100 by 50 PNG carrying its name, as the clipboard holds it.
  const png = (name) => {
    const head = Buffer.alloc(24);
    head.writeUInt32BE(100, 16);
    head.writeUInt32BE(50, 20);
    return Buffer.concat([head, Buffer.from(name)]);
  };
  let clipboard = "shot-1";
  const exec = async (_cmd, args) => {
    if (args.join(" ").includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (!args.join(" ").includes("osascript")) return { code: 1, stdout: "", stderr: "not in this test" };
    const file = `${args.at(-1)}.png`;
    execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")"; cat > "$1"; base64 < "$1" | tr -d '\\n' > "$1.b64"`, "sh", file], { input: png(clipboard) });
    return { code: 0, stdout: `png ${file}\n`, stderr: "" };
  };
  await slotView({}, { exec });
  // The user's PATH asked before, as in an app open a while: the read's first wait is then on no host call.
  await (await import(join(MOD, "machine.js"))).userShell(null);
  const { popup, cx, settle, lost } = await openedAsAnotherCloses({ dialog: "feedback", slot: "demo@t1", repo: "demo" }, exec);
  const held = () => popup.shown.shots.map((s) => Buffer.from(s.data.b64, "base64").subarray(24).toString());
  assert.ok(!textOf(popup.render(cx)).includes("Reading"), "never left reading");
  assert.deepEqual(held(), ["shot-1"], "the clipboard's image as it opened");
  assert.deepEqual(lost, [], "nothing it asked for went with the popup closing");
  clipboard = "shot-2";
  popup.shown.text._on.paste_other(null, cx);
  await settle();
  assert.deepEqual(held(), ["shot-1", "shot-2"]);
  assert.ok(textOf(popup.render(cx)).includes("Add from clipboard"));
});
