// Each view and dialog drawn with realistic state: it renders without error, shows what it should, and its
// controls act. (How it looks is checked in the app.)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fake } from "herdr";
import { textOf, find, fakeCx } from "gpui-kit";
import { MOD } from "./helpers.js";

const theme = (await import("herdr")).theme();
const { default: Coordinator } = await import(join(MOD, "main.js"));
const { SlotView } = await import(join(MOD, "slot-view.js"));
const { IssuesView } = await import(join(MOD, "issues-view.js"));
const { SettingsDialog } = await import(join(MOD, "settings-dialog.js"));
const { CheckDialog } = await import(join(MOD, "check-view.js"));

const HUB = { machine: "mini", development: "~/Development", online: true };
const SPACE = { id: "sp1", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod", machine: "mini", name: "herdr-mod", status: "working" };
const AGENT = { address: "mini/t2", space: "sp1", pane: "p1", status: "working", program: null };
const LABELS = { "coord.stage": "building", "coord.stage_text": "adding the badge", "coord.msg": "← coordinator@testing: got it" };

beforeEach(() => {
  Object.assign(fake, {
    exec: async () => ({ code: 1, stdout: "", stderr: "not in this test" }),
    machines: [{ name: null, layout: "ready" }, { name: "mini", layout: "ready" }],
    shared: { "coordinator.settings": { hubs: [HUB] }, "coordinator.checks": { mini: { problems: [], github: "someone", at: 0 } } },
    spaces: [SPACE],
    agents: [AGENT],
    terminals: [{ address: "mini/t2", labels: LABELS }],
    focused: { space: "sp1" },
    props: {},
    runs: [],
    overlays: [],
  });
});

test("the panel lists each hub's tracks with their slots, stage and latest message", async () => {
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const text = textOf(view.render(cx));
  for (const want of ["Coordinator", "mini", "herdr-mod", "coordinator", "Building", "← coordinator@testing: got it", "Settings"]) assert.ok(text.includes(want), want);
  await cx.settle();
});

test("a hub that needs setup says so in the panel, and the note opens the setup guide", async () => {
  fake.shared["coordinator.checks"].mini = { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it", cmd: "brew install node" }], at: 0 };
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(textOf(tree).includes("Needs setup"));
  find(tree, "hub-check-mini").handlers.on_click();
  assert.equal(fake.overlays.at(-1).props.dialog, "check");
  await cx.settle();
});

test("the Slot view shows the focused space's slot", () => {
  const text = textOf(new SlotView().render(theme));
  for (const want of ["herdr-mod", "coordinator", "Working", "Building", "adding the badge", "got it"]) assert.ok(text.includes(want), want);
});

test("the Slot view says when the focused space isn't a slot", () => {
  fake.spaces = [{ ...SPACE, folder: "/Users/u/Development/repos/org/x" }];
  assert.match(textOf(new SlotView().render(theme)), /isn't a slot/);
});

test("Issues lists a hub's issues, held first, and opens one with its slots", async () => {
  const issues = [
    { slug: "t1", title: "Two repos", state: "held", repos: ["demo", "other"], slots: [{ repo: "demo", slot: "demo@t1", status: "landed", landed: { note: "abc123" } }, { repo: "other", slot: "other@t1", status: "not started" }], body: "Do it." },
    { slug: "t2", title: "Later", state: "open", repos: [], slots: [], body: "" },
  ];
  fake.exec = async (_cmd, args) => (args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: JSON.stringify(issues), stderr: "" });
  const cx = fakeCx();
  const view = new IssuesView(null, cx);
  await cx.settle();
  const list = textOf(view.render(theme));
  assert.ok(list.indexOf("Two repos") < list.indexOf("Later"));
  assert.ok(list.includes("Held"));
  view.open = { machine: "mini", slug: "t1" };
  const detail = textOf(view.render(theme));
  for (const want of ["Track t1", "demo@t1", "landed · abc123", "other@t1", "not started", "Start other", "Do it."]) assert.ok(detail.includes(want), want);
});

test("Settings opens on Hubs, with each machine, its switch, development folder and GitHub", () => {
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const tree = new SettingsDialog(null, cx).render(theme);
  const text = textOf(tree);
  for (const want of ["Coordinator", "Hubs", "Sidebar", "Mod sync", "this computer", "mini", "A hub · ready", "Development folder", "Signed in as someone"]) assert.ok(text.includes(want), want);
  assert.ok(find(tree, "st-h-hub-mini"));
});

test("the setup dialog lists what a hub lacks with its command and Copy", async () => {
  fake.props = { dialog: "check", hub: "mini" };
  fake.shared["coordinator.checks"].mini = { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it with Homebrew, in a shell there:", cmd: "brew install node" }], at: 0 };
  const cx = fakeCx();
  const dialog = new CheckDialog(null, cx);
  const tree = dialog.render(theme);
  const text = textOf(tree);
  for (const want of ["Setting up mini", "Node isn't installed.", "brew install node", "Copy", "Open a shell there", "Checking…"]) assert.ok(text.includes(want), want);
  find(tree, "ck-copy-mini-0").handlers.on_click(null, cx);
  assert.equal(cx.clipboard, "brew install node");
  await cx.settle();
});

test("New issue starts from what it's about, and Draft fills in its track, title and type", async () => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const cx = fakeCx();
  const dialog = new IssueDialog(null, cx);
  await cx.settle();
  let tree = dialog.render(theme);
  for (const want of ["New issue", "What's it about?", "Draft with Claude", "Track", "Title", "Type", "Bug", "Feature", "Task", "Chore", "Repos"]) assert.ok(textOf(tree).includes(want), want);
  find(tree, "is-draft").handlers.on_click(null, cx);
  await cx.settle();
  assert.match(dialog.error, /Say what it's about first/);
  dialog.body = { value: () => "Make hub headers stand out" };
  fake.exec = async (_cmd, args) => (args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: JSON.stringify({ track: "hub-headers", title: "Make hub headers stand out", type: "feature" }), stderr: "" });
  find(dialog.render(theme), "is-draft").handlers.on_click(null, cx);
  await cx.settle();
  tree = dialog.render(theme);
  assert.equal(dialog.slugInput.value(), "hub-headers");
  assert.equal(dialog.title.value(), "Make hub headers stand out");
  assert.equal(dialog.type, "feature");
  assert.ok(textOf(tree).includes("Draft again"));
  dialog.slugInput.set_value("Bad Name");
  assert.ok(textOf(dialog.render(theme)).includes("lowercase letters, digits and single dashes"));
});

test("Start with no repos picked says so and saves nothing; Save closes the dialog", async () => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const calls = [];
  const cx = fakeCx();
  const dialog = new IssueDialog(null, cx);
  await cx.settle();
  fake.exec = async (_cmd, args) => {
    calls.push(args.join(" "));
    return args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: JSON.stringify({ slug: "fix-login", title: "Fix login", state: "open", repos: [], slots: [] }), stderr: "" };
  };
  dialog.slugInput.set_value("fix-login");
  dialog.title.set_value("Fix login");
  find(dialog.render(theme), "is-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(dialog.error, "Pick the repos it touches.");
  assert.ok(!calls.some((c) => c.includes("issue")), "nothing saved");
  assert.equal(dialog.slug, null);
  find(dialog.render(theme), "is-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("issue")), "saved");
  assert.equal(dialog.slug, "fix-login");
});

test("Remove slot names the slot, what it means for its issue, and what would be lost", async () => {
  const { RemoveDialog } = await import(join(MOD, "remove-dialog.js"));
  fake.props = { dialog: "remove", space: "sp1" };
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("--porcelain")) return { code: 0, stdout: "dirty\t2\nunpushed\t1\nmain\t/Users/u/Development/repos/org/coordinator\n", stderr: "" };
    return { code: 0, stdout: JSON.stringify({ slug: "herdr-mod", title: "The rebuild", slots: [{ repo: "coordinator", status: "working" }] }), stderr: "" };
  };
  const cx = fakeCx();
  const dialog = new RemoveDialog(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["Remove coordinator@herdr-mod?", "~/.herdr/worktrees/coordinator/herdr-mod", "issue herdr-mod", "goes back to not started", "2 uncommitted changes", "1 commit on no remote", "Cancel", "Remove", "Esc"]) assert.ok(text.includes(want), want);
});

test("Remove slot with its PR still open says the PR stays and still lands the slot", async () => {
  const { RemoveDialog } = await import(join(MOD, "remove-dialog.js"));
  fake.props = { dialog: "remove", space: "sp1" };
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("--porcelain")) return { code: 0, stdout: "dirty\t0\nunpushed\t0\nmain\t/m\n", stderr: "" };
    if (args.includes("slot")) return { code: 0, stdout: JSON.stringify({ landing: { state: "pr", url: "https://github.com/o/r/pull/3" } }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ slug: "herdr-mod", title: "The rebuild", slots: [{ repo: "coordinator", status: "working" }] }), stderr: "" };
  };
  const cx = fakeCx();
  const dialog = new RemoveDialog(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  assert.ok(text.includes("pull request is still open (https://github.com/o/r/pull/3)"));
  assert.ok(!text.includes("goes back to not started"));
});
