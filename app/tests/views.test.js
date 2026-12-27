// Each view and dialog drawn with realistic state: it renders without error, shows what it should, and its
// controls act. (How it looks is checked in the app.)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fake } from "herdr";
import { textOf, find, fakeCx } from "gpui-kit";
import { MOD, appMods, API, fakeHubApi, scratch } from "./helpers.js";
import { readFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { until } from "./until.js";
import { execFileSync } from "node:child_process";

const theme = (await import("herdr")).theme();
const { default: Coordinator } = await import(join(MOD, "main.js"));
const { SlotView } = await import(join(MOD, "slot-view.js"));
const { featureDialogs } = await import(join(MOD, "features.js"));
const IssuePopup = featureDialogs()["issue-show"];
const layoutModule = await import(join(MOD, "layout.js"));
// An issue's popup, as its openers open it.
const issuePopup = (slug, cx, repo = "coordinator") => {
  fake.props = { dialog: "issue-show", repo, slug, overlay: "ov-issue" };
  return new IssuePopup(null, cx);
};
const { SettingsDialog } = await import(join(MOD, "settings-dialog.js"));
const { CheckDialog } = await import(join(MOD, "check-view.js"));
const { NOTICES } = await import(join(MOD, "notices.js"));
const { ICONS_VERSION, iconNames, matchIcons } = await import(join(MOD, "shared/icons.js"));
const { SWATCH, ICON_GRID } = await import(join(MOD, "ui-scale.js"));

// An icon picked in a grid as Herdr delivers it: a press on the grid where its cell is (Herdr's px at a zoom of 1.25,
// `dx` into the cell), then the lazy list's on_item_click with its row's key. Herdr gives a row's cells no handlers.
function pickIcon(tree, id, key, cx, dx = SWATCH.cell / 2) {
  const list = find(tree, id);
  assert.ok(!list.error, `the grid draws its rows: ${list.error?.message}`);
  const row = list.kids.find((r) => r.rowKey.split(",").includes(key ?? "none"));
  const step = SWATCH.cell + ICON_GRID.gap;
  const zoom = 1.25;
  const x = (row.rowKey.split(",").indexOf(key ?? "none") * step + dx) * zoom;
  find(tree, `${id}-grid`).handlers.on_mouse_down_left({ local_position: { x, y: 4 }, bounds: { width: ICON_GRID.columns * step * zoom, height: 100 } }, cx);
  list.handlers.on_item_click(row.rowKey, cx);
}
// The notices Coordinator posted, oldest first, as Herdr's notify was called.
const notes = () => [...(fake.shared[NOTICES] ?? [])].reverse().map(({ at, ...n }) => n);

const HUB = { machine: "mini", development: "~/Development", online: true };
const SPACE = { id: "sp1", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod", machine: "mini", name: "herdr-mod", status: "working" };
const AGENT = { address: "mini/t2", space: "sp1", pane: "p1", status: "working", program: null };
const LABELS = { "coord.stage": "building", "coord.stage_text": "adding the badge", "coord.msg": "← coordinator@testing: got it" };

fakeHubApi(fake);
// The app folder holds this mod, and the hub's coord is already the mod's.
const APP = scratch();
execFileSync("ln", ["-s", appMods(), join(APP, "mods")]);

beforeEach(() => {
  Object.assign(fake, {
    appHome: APP,
    coordCurrent: ["mini"],
    exec: async () => ({ code: 1, stdout: "", stderr: "not in this test" }),
    machines: [{ name: null, layout: "ready" }, { name: "mini", layout: "ready" }],
    shared: { "coordinator.settings": { hub: "mini", seen: HUB, github: { home: "x" }, api: { mini: API("mini") } }, "coordinator.checks": { mini: { problems: [], github: "someone", at: 0 } }, "coordinator.github": { home: "x", accounts: [{ login: "someone", fp: "a" }], hubs: { mini: { at: 0, error: null, accounts: { someone: { state: "ok" } } } } } },
    spaces: [SPACE],
    agents: [AGENT],
    terminals: [{ address: "mini/t2", labels: LABELS }],
    focused: { space: "sp1" },
    props: {},
    runs: [],
    overlays: [],
  });
});

// The hub's State with the default slot, coordinator@herdr-mod, started on mini with its agent working there and a
// stage set, and this copy of the mod caught up with it.
async function hubSlot(more = {}) {
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [], stage: { name: "building", text: "adding the badge", at: "t" } } }, agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" } }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator"], body: "" } }, docs: {}, changes: {}, hub: {}, ...more };
  fake.hubEvents = [];
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
}
const ROW_ID = "hs-coordinator@herdr-mod";
// A slot row's two lines as read, `repo@machine` closed up as it's drawn.
const lines = (tree, id) => find(tree, id).kids[1].kids.map((k) => textOf(k).replace(/\s+/g, " ").replace(/ @ /g, "@").trim());

// Herdr gives a draw 50ms (its own clock, host calls included) and interrupts it past that, so the panel's draw works
// out only what it shows: each issue its groups work on, never every issue the hub has, and what its header counts
// once per State, however often Herdr draws it.
test("the panel's draw after an Event works out only the issues it shows, and its header's Runbooks count once per State", async () => {
  const closed = Object.fromEntries(Array.from({ length: 50 }, (_, n) => [`old-${n}`, { title: `Old ${n}`, repos: ["coordinator"], state: "closed", closed: { how: "landed" }, body: "" }]));
  await hubSlot({ slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [], issue: "herdr-mod" } }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator"], plans: [{ name: "Plan", approved: null }], body: "" }, ...closed } });
  const { hubState } = await import(join(MOD, "hub-state.js"));
  // Reads of an issue the panel doesn't show, and of the slot's Features' data (each slot's Runbook is read to count
  // those waiting for the user), counted; untouched parts of State are kept from one Event to the next.
  let issueReads = 0;
  let pluginReads = 0;
  const old = hubState().issues.coordinator["old-7"];
  const title = old.title;
  Object.defineProperty(old, "title", { enumerable: true, get: () => (issueReads++, title) });
  hubEvent({ type: "stats.read", machine: "mini", stats: { reading: { memory: { total: 8, available: 4 } } } });
  await stepHub();
  const record = hubState().slots["coordinator@herdr-mod"];
  const plugins = record.plugins;
  Object.defineProperty(record, "plugins", { enumerable: true, get: () => (pluginReads++, plugins) });
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  assert.ok(!find(view.render(cx), "gr-waits-default"), "a plan waiting is its slot's Runbook's to tell (its row's dot), never its group's heading");
  assert.equal(issueReads, 0, "an issue the panel doesn't show isn't worked out in its draw");
  const first = pluginReads;
  view.render(cx);
  view.render(cx);
  assert.equal(pluginReads, first, "drawn again on the same State, nothing is worked out again");
  // What opening the panel started (probing the hub) done before the next test.
  await cx.settle();
});

// What the panel's draw costs most to work out from State (every slot's Runbook resolved to find what waits for the
// user, the user's messages counted) is worked out as each State arrives, in the task bringing it, which Herdr gives
// 500ms, never in the draw after it, which it gives 50ms: the draw after an Event only lays out.
test("the panel's draw after an Event works out nothing from State: what it needs was worked out as State arrived", async () => {
  await hubSlot({ messages: [{ at: "1", from: { slot: "coordinator@herdr-mod" }, to: "user", message: "hi" }], slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [], issue: "herdr-mod" } } });
  const { hubState } = await import(join(MOD, "hub-state.js"));
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  view.render(cx);
  hubEvent({ type: "stats.read", machine: "mini", stats: { reading: { memory: { total: 8, available: 3 } } } });
  await stepHub();
  // Reads of the slot's Features' data (its Runbook) and of the messages, counted from here on: in the draw alone.
  let reads = 0;
  const state = hubState();
  const record = state.slots["coordinator@herdr-mod"];
  for (const [o, k] of [[record, "plugins"], [state, "messages"]]) {
    const v = o[k];
    Object.defineProperty(o, k, { enumerable: true, get: () => (reads++, v) });
  }
  const tree = view.render(cx);
  assert.ok(find(tree, `unread-${ROW_ID}`), "the slot's row still shows its message for the user");
  assert.equal(reads, 0, "the draw after an Event reads no Runbook or message: they were worked out as State arrived");
  await cx.settle();
});

test("the panel lists the hub's groups and slots with no machine band, each slot naming its machine and its worktree's branch; its header's + makes a group", async () => {
  await hubSlot();
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const text = textOf(view.render(cx));
  for (const want of ["Coordinator", "mini", "herdr-mod", "coordinator"]) assert.ok(text.includes(want), want);
  assert.ok(!find(view.render(cx), "hub-mini"), "no band for the hub's machine");
  assert.ok(!text.includes("adding the badge"), "what its agent is doing is in its Slot view, not its row");
  assert.ok(find(view.render(cx), "co-settings"), "Settings is a gear at the panel's top right");
  assert.ok(!find(view.render(cx), "co-start"), "no Start an agent in the header: a group's + makes a slot");
  find(view.render(cx), "co-group").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "group" }, "the + makes a group");
  assert.deepEqual(lines(view.render(cx), ROW_ID), ["herdr-mod", "coordinator@mini"], "its worktree's name, then its repo on its machine (its branch is the worktree's name)");
  await cx.settle();
  // A group with a started issue: a plan waiting for the user, and a repo not started yet, to start from here.
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] } }, agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" } }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], plans: [{ name: "Plan", approved: null }], body: "" } }, docs: {}, changes: {}, hub: {} };
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
  assert.ok(!find(view.render(cx), "hub-behind"), "nothing said while it follows the hub");
  const { hubStatus } = await import(join(MOD, "hub-state.js"));
  // The hub answers where it is (its API online), but its State isn't followed: kept, marked behind.
  const seen = fake.shared["coordinator.settings"].seen;
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen: { ...seen, online: true } };
  await followHub(() => {}, { get: async () => { throw Object.assign(new Error("connection refused"), { unreachable: true }); } });
  assert.ok(hubStatus().behind && find(view.render(cx), "hub-behind"), "Catching up while what it draws is behind the hub");
  await followHub(() => {});
  assert.ok(!hubStatus().behind && !find(view.render(cx), "hub-behind"), "and nothing once caught up");
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen };
  const tree = view.render(cx);
  for (const want of ["The rebuild", "api", "not started"]) assert.ok(textOf(tree).includes(want), want);
  assert.ok(!find(tree, "start-ns-herdr-mod-api"), "no Start on its row");
  find(tree, "ns-herdr-mod-api").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "start", mode: "start", repo: "api", group: "herdr-mod" }, "no issue of api's is worked on in the group: a click opens Start an agent, preset to the group");
});

// Herdr's script engine full: every mod of the window shares one, and Herdr starts a fresh one only at a reload of a
// mod while it's nearly full (herdr-app src/window.rs, RESTART_MODS_AT), never while one runs. So the mod has Herdr
// reload it, by writing one of its own files again as it is, at most once in 10 minutes; if that left it full, the
// panel says why it's stuck instead of Catching up, once in the bell too; and it catches up once there's room again.
test("loading State out of Herdr's script memory: the mod has Herdr start its mods afresh, else says Herdr's mods are out of memory, and catches up once there's room", async () => {
  await hubSlot();
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const { followHub, hubStatus, hubState } = await import(join(MOD, "hub-state.js"));
  const { beingReplaced } = await import(join(MOD, "errors.js"));
  const version = join(APP, "mods/coordinator/shared/version.json");
  const text = readFileSync(version, "utf8");
  // The hub's log started afresh: State loaded whole, and the engine throws null, unable to make even its error.
  fake.written = [];
  let full = true;
  const get = async (path) => {
    if (path !== "/state") return { events: null };
    if (full) throw null;
    return { seq: fake.hubState.seq, state: fake.hubState };
  };
  const seq = hubState().seq;
  await followHub(() => {}, { get });
  assert.deepEqual(fake.written, [{ path: version, text, expected: text }], "one of its own files written again as it is, so Herdr reloads it on a fresh engine");
  assert.equal(fake.shared["coordinator.keptState"]?.seq, seq, "its State handed over for the next load to draw, as at Mod sync's reload");
  // Herdr's reload left it full (its engine below the share Herdr restarts at, or something else filling it): the
  // kept State drawn again, Herdr asked once in 10 minutes, then said.
  beingReplaced(false);
  await followHub(() => {}, { get });
  assert.equal(hubState()?.seq, seq, "what it had still drawn");
  await followHub(() => {}, { get: async () => { throw new Error("out of memory"); } });
  assert.equal(fake.written.length, 1, "Herdr asked once in 10 minutes");
  assert.ok(hubStatus().outOfMemory, "out of memory, said as that");
  const tree = view.render(cx);
  assert.ok(find(tree, "hub-out-of-memory") && !find(tree, "hub-behind"), "the panel says Herdr's mods are out of memory, not Catching up");
  assert.deepEqual(notes().filter((n) => /out of memory/.test(n.title)).map((n) => n.title), ["Herdr's mods are out of memory"], "one notice in the bell, however often it fails");
  // Room again (Herdr restarted, or what filled it let go): caught up, nothing said.
  full = false;
  await followHub(() => {}, { get });
  assert.ok(!hubStatus().behind && !hubStatus().outOfMemory, "caught up");
  assert.ok(!find(view.render(cx), "hub-out-of-memory") && !find(view.render(cx), "hub-behind"), "and nothing said");
  await cx.settle();
});

test("slots moved into a group that aren't started each show as their own row, by its worktree's name, and a click opens its Slot view", async () => {
  await hubSlot({
    groups: { team: { name: "Team", repos: [] }, a: { name: "a", repos: ["coordinator"], loose: true }, b: { name: "b", repos: ["coordinator"], loose: true } },
    slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] }, "coordinator@a": { branch: "fix-a", group: "team", properties: [], badges: [] }, "coordinator@b": { branch: "fix-b", group: "team", properties: [], badges: [] } },
  });
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  for (const [slot, name] of [["coordinator@a", "a"], ["coordinator@b", "b"]]) assert.deepEqual(lines(tree, `hs-${slot}`), [name, "coordinator"], slot);
  fake.runs = [];
  find(tree, "hs-coordinator@b").handlers.on_click(null, cx);
  assert.ok(fake.runs.some(([n, a]) => n === "layout.select" && a.child === "slot"), "its Slot view opens");
});

test("a slot's row shows its worktree's name alone in the accent on its first line, and repo@machine on its second, the @ dimmer; never its branch, which is the Slot view's", async () => {
  const { TYPE } = await import(join(MOD, "ui-scale.js"));
  await hubSlot({
    groups: { team: { name: "Team", repos: [] } },
    slots: { "coordinator@herdr-mod": { machine: "mini", branch: "herdr-mod", properties: [], badges: [] }, "coordinator@secrets-popup": { machine: "mini", branch: "fix/secrets", group: "team", properties: [], badges: [] } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } },
  });
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  const [name, where] = find(tree, "hs-coordinator@secrets-popup").kids[1].kids;
  assert.deepEqual(name.texts, ["secrets-popup"], "the worktree's name alone on its line");
  assert.equal(name.color, theme.accent, "in the accent");
  assert.equal(name.size, TYPE.body);
  assert.ok(name.truncated);
  const [repo, at, machine] = where.kids;
  assert.deepEqual([textOf(repo), textOf(at), textOf(machine)], ["coordinator", "@", "mini"], "repo@machine, no words");
  assert.ok([repo, at, machine].every((k) => k.size === TYPE.tiny), "small");
  assert.equal(repo.color, machine.color, "the names in one tone");
  assert.notEqual(at.color, repo.color, "the @ set apart");
  assert.ok(machine.truncated && !repo.truncated, "the machine truncates, the repo keeps its width");
  assert.ok(!textOf(find(tree, "hs-coordinator@secrets-popup")).includes("fix/secrets"), "no branch, though it isn't the worktree's name");
  assert.deepEqual(lines(tree, ROW_ID), ["herdr-mod", "coordinator@mini"]);
  // A repo of the group's issue not started yet: its worktree's name beside it, the same way.
  const unstarted = find(tree, "ns-herdr-mod-api");
  assert.ok(unstarted, "the unstarted row");
  const [ur, uw] = unstarted.kids[1].kids[0].kids;
  assert.deepEqual([textOf(ur), textOf(uw)], ["api", "herdr-mod"]);
  assert.deepEqual([ur.size, uw.size], [TYPE.body, TYPE.body]);
  assert.notEqual(uw.color, ur.color);
  await cx.settle();
});

// Herdr gives a draw 50 ms of QuickJS and copies its whole list into the mod on each call of spaces(), panes() or
// agents(): read again for each row, a busy app's panel ran past it, and Herdr showed its last draw that worked.
test("a panel draw reads Herdr's spaces, panes and agents once each, however many slots it shows, and still finds each slot's space", async () => {
  const N = 30;
  const name = (n) => `coordinator@g${n}`;
  await hubSlot({
    slots: Object.fromEntries(Array.from({ length: N }, (_, n) => [name(n), { machine: "mini", properties: [], badges: [] }])),
    agents: Object.fromEntries(Array.from({ length: N }, (_, n) => [name(n), { machine: "mini", address: `mini/t${n}`, status: "working" }])),
    groups: Object.fromEntries(Array.from({ length: N }, (_, n) => [`g${n}`, { repos: ["coordinator"] }])),
    issues: {},
  });
  fake.spaces = Array.from({ length: N }, (_, n) => ({ id: `sp${n}`, folder: "", machine: "mini", name: `g${n}`, status: "working", tabs: [{ id: `tab${n}` }] }));
  fake.panes = Array.from({ length: N }, (_, n) => ({ id: `p${n}`, tab: `tab${n}`, cwd: `/Users/u/.herdr/worktrees/coordinator/g${n}` }));
  fake.agents = Array.from({ length: N }, (_, n) => ({ address: `mini/t${n}`, space: `sp${n}`, pane: `p${n}`, status: "working", program: null }));
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  view.render(cx);
  const reads = {};
  const kept = {};
  for (const k of ["spaces", "panes", "agents", "shared"]) {
    kept[k] = fake[k];
    Object.defineProperty(fake, k, { configurable: true, get: () => ((reads[k] = (reads[k] ?? 0) + 1), kept[k]), set: (v) => (kept[k] = v) });
  }
  try {
    const tree = view.render(cx);
    assert.deepEqual({ spaces: reads.spaces, panes: reads.panes, agents: reads.agents }, { spaces: 1, panes: 1, agents: 1 });
    assert.ok(reads.shared <= 10, `shared notes read ${reads.shared} times`);
    find(tree, `hs-${name(17)}`).handlers.on_click(null, cx);
    assert.deepEqual(fake.runs.find(([n]) => n === "pane.focus"), ["pane.focus", { pane: "p17" }], "a row still focuses its own slot's agent");
  } finally {
    for (const k of Object.keys(kept)) Object.defineProperty(fake, k, { configurable: true, writable: true, enumerable: true, value: kept[k] });
  }
});

test("the default group heads the list below the console, holding every loose slot; other groups follow, each in its icon's color with its + for a new slot; a group's lead is made in its settings and crowned in gold on its slot's icon", async () => {
  const SLOT = { machine: "mini", properties: [], badges: [] };
  const { followHub } = await import(join(MOD, "hub-state.js"));
  // One slot, its group named for its issue as the old one-slot groups were: folded into the default group.
  await hubSlot({ slots: { "coordinator@herdr-mod": SLOT }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator"], plans: [{ name: "Plan", approved: null }], body: "" } } });
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  let tree = view.render(cx);
  let list = find(tree, "co-list").kids.map((k) => k._id);
  assert.deepEqual(list.slice(0, 3), ["console", "gr-default", ROW_ID], "the console, then the default group heading its slot");
  assert.ok(!find(tree, "gr-herdr-mod"), "no heading of its own");
  assert.ok(textOf(find(tree, "gr-default")).includes("Default"));
  assert.ok(!find(tree, "gr-waits-default"), "no Plan waits badge on its heading");
  assert.equal(find(tree, "gr-default").kids[0].path, "mods/coordinator/group.svg", "a group's icon");
  // A group the user made, recolored, with two slots: after the default group, its own heading, its icon in its color.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000),
    groups: { team: { name: "Web team", color: "ansi4", icon: "rocket", repos: ["api", "web"], lead: null, created: "t", follower_requests: [] } },
    slots: { ...fake.hubState.slots, "api@team": { ...SLOT, branch: "api-work" }, "web@team": { ...SLOT, branch: "team" } } };
  await followHub(() => {});
  // The hub reached (this test's machines answer nothing, so a probe on the way marked it out of reach).
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen: HUB };
  tree = view.render(cx);
  list = find(tree, "co-list").kids.map((k) => k._id);
  assert.ok(list.indexOf("gr-team") > list.indexOf(ROW_ID), "after the default group's slots");
  assert.ok(textOf(find(tree, "gr-team")).includes("Web team"), "its name, not its id");
  assert.equal(find(tree, "gr-team").kids[0].color, "#ansi4", "its icon in its color");
  assert.equal(find(tree, "gr-team").kids[0].path, "mods/coordinator/group.svg", "the plain people icon until its own is unpacked");
  // As State changes, the panel unpacks each group's icon into the app's folder and draws it from there.
  cx.tick();
  await cx.settle();
  tree = view.render(cx);
  assert.equal(find(tree, "gr-team").kids[0].path, `coordinator/icons/${ICONS_VERSION}/rocket.svg`, "the icon picked for it");
  assert.ok(existsSync(join(fake.appHome, find(tree, "gr-team").kids[0].path)), "unpacked where Herdr draws it from");
  assert.equal(find(tree, "gr-default").kids[0].color, "#foreground", "the default group's, plain");
  assert.deepEqual(lines(tree, "hs-api@team"), ["team", "api@mini"], "its branch is the Slot view's");
  // Its +: a new slot in it, its repo and branch picked there.
  fake.overlays = [];
  find(tree, "gr-new-team").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "start", mode: "slot", group: "team" });
  find(tree, "gr-new-default").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "start", mode: "slot", group: "default" });
  // Its gear opens its settings, by its id.
  find(tree, "gr-settings-team").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "group", id: "team" });
  // Its heading folds it: its slots hidden, its chevron turned, kept for the next panel (a restart); clicked again, shown.
  const opened = fake.overlays.length;
  assert.equal(find(tree, "gr-team").kids.at(-1).path, "mods/workspace-chrome/chevron-down.svg");
  find(tree, "gr-team").handlers.on_click(null, cx);
  assert.equal(fake.overlays.length, opened, "the heading opens nothing");
  const again = new Coordinator();
  again.init({}, cx);
  for (const v of [view, again]) {
    const folded = v.render(cx);
    assert.ok(find(folded, "gr-team") && !find(folded, "hs-api@team") && !find(folded, "hs-web@team"), "its slots hidden");
    assert.ok(find(folded, ROW_ID), "the default group's still shown");
    assert.equal(find(folded, "gr-team").kids.at(-1).path, "mods/workspace-chrome/chevron-right.svg");
  }
  assert.deepEqual(JSON.parse(localStorage.getItem("groups.folded")), ["team"]);
  find(view.render(cx), "gr-team").handlers.on_click(null, cx);
  tree = view.render(cx);
  assert.ok(find(tree, "hs-api@team") && find(tree, "hs-web@team"), "unfolded, its slots shown again");
  assert.deepEqual(JSON.parse(localStorage.getItem("groups.folded")), []);
  // The default group folds the same way.
  find(tree, "gr-default").handlers.on_click(null, cx);
  assert.ok(!find(view.render(cx), ROW_ID));
  find(view.render(cx), "gr-default").handlers.on_click(null, cx);
  // No Lead on a slot's row: its group's settings (the gear) make one lead. Once one leads: a gold crown on its icon's
  // top corner, and no Lead chip anywhere in the sidebar.
  assert.ok(!find(tree, "lead-hs-api@team") && !find(tree, "crown-hs-api@team"), "no action on a slot's row, and no crown yet");
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), groups: { ...fake.hubState.groups, team: { ...fake.hubState.groups.team, lead: "api@team" } } };
  await followHub(() => {});
  tree = view.render(cx);
  const crown = find(tree, "crown-hs-api@team");
  assert.ok(crown && !find(tree, "crown-hs-web@team"), "the lead crowned, the rest not");
  assert.equal(crown.kids[0].path, "mods/coordinator/crown.svg");
  assert.equal(crown.kids[0].color, theme.ansi3, "gold");
  assert.equal(crown.tooltip, "It leads Web team: its other slots follow it.");
  assert.ok(find(tree, "hs-api@team").kids[0].kids.includes(crown), "on the slot's icon");
  assert.ok(!/\bLead\b/.test(textOf(tree)), "no Lead chip in the sidebar");
  // Its slot's row focuses its agent and opens its Slot view.
  fake.runs = [];
  find(view.render(cx), ROW_ID).handlers.on_click();
  assert.deepEqual(fake.runs.find(([n]) => n === "layout.select"), ["layout.select", { stack: "panel-body", child: "slot" }]);
  fake.exec = async () => ({ code: 1, stdout: "", stderr: "not in this test" });
  await cx.settle();
});

test("a group's lead heads its rows, whatever its status or how it came in, as followers come in and the lead changes", async () => {
  const SLOT = { machine: "mini", properties: [], badges: [] };
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const base = {
    groups: { team: { name: "Team", repos: ["api", "web", "db"], lead: "home@x", created: "t" }, x: { name: "x", repos: ["home"], loose: true } },
    slots: { "api@team": SLOT, "web@team": SLOT, "db@team": { properties: [], badges: [] }, "home@x": { ...SLOT, group: "team" } },
    agents: { "api@team": { machine: "mini", address: "mini/t5", status: "working" }, "home@x": { machine: "mini", address: "mini/t6", status: "working" } },
    issues: {},
  };
  await hubSlot(base);
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen: HUB };
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const rows = () => {
    const ids = find(view.render(cx), "co-list").kids.map((k) => k._id);
    const from = ids.indexOf("gr-team") + 1;
    const end = ids.findIndex((id, n) => n >= from && !/^(hs|ns)-/.test(id));
    return ids.slice(from, end < 0 ? undefined : end);
  };
  // Moved in from its loose group, it's last in the group's slots, yet its row comes first.
  assert.deepEqual(rows(), ["hs-home@x", "hs-api@team", "hs-web@team", "hs-db@team"]);
  // Followers added after it leads: a repo brought in, another slot moved in.
  const more = async (change) => {
    fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), ...change(fake.hubState) };
    await followHub(() => {});
  };
  await more((s) => ({
    groups: { ...s.groups, team: { ...s.groups.team, repos: [...s.groups.team.repos, "ops"] }, y: { name: "y", repos: ["docs"], loose: true } },
    slots: { ...s.slots, "ops@team": SLOT, "docs@y": { ...SLOT, group: "team" } },
  }));
  assert.deepEqual(rows(), ["hs-home@x", "hs-api@team", "hs-web@team", "hs-ops@team", "hs-docs@y", "hs-db@team"]);
  // The lead given to another: it heads the rows, and the old lead falls back to its place.
  await more((s) => ({ groups: { ...s.groups, team: { ...s.groups.team, lead: "web@team" } } }));
  assert.deepEqual(rows(), ["hs-web@team", "hs-api@team", "hs-ops@team", "hs-home@x", "hs-docs@y", "hs-db@team"]);
  // A lead not started yet still heads them, above its started followers.
  await more((s) => ({ groups: { ...s.groups, team: { ...s.groups.team, lead: "db@team" } } }));
  assert.deepEqual(rows(), ["hs-db@team", "hs-api@team", "hs-web@team", "hs-ops@team", "hs-home@x", "hs-docs@y"]);
  await cx.settle();
});

test("a group made from the header's +, named and colored; an open group renamed and recolored from its dialog, its slots and issues not listed there; the default group only that; a group's + makes a slot of a repo picked, on the branch named", async (t) => {
  const { GroupDialog } = await import(join(MOD, "group-dialog.js"));
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  t.after(() => { fake.exec = null; fake.props = {}; });
  await hubWith({ repos: ["org/coordinator", "org/web"], hub: { machines: ["mini"] }, groups: { team: { name: "Web team", repos: ["web"], lead: "web@team", created: "t", follower_requests: [] } }, issues: { web: { fix: { title: "Fix the page", repos: ["web"], state: "open", body: "" } } }, slots: { "web@team": { issue: "fix", properties: [], badges: [] } } });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes(" slot new ")) return { code: 0, stdout: JSON.stringify({ slot: "web@team", said: "web@team: started on mini" }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ id: "team", name: "Web team", repos: [], slots: [] }), stderr: "" };
  };
  // New: a name and a color, nothing else.
  fake.props = { dialog: "group" };
  let cx = fakeCx();
  let d = new GroupDialog(null, cx);
  let tree = d.render(theme);
  assert.ok(textOf(tree).includes("Unpacking Lucide's icons…"), "the library unpacked the first time a picker opens");
  await cx.settle();
  tree = d.render(theme);
  assert.ok(!find(tree, "gd-repos"), "no repos to pick: its + makes its slots");
  d.nameInput.set_value("web team");
  assert.ok(textOf(d.render(theme)).includes("Another group answers to web team already."), "a name another group answers to");
  d.nameInput.set_value("Backend");
  find(d.render(theme), "gd-color-ansi2").handlers.on_click(null, cx);
  assert.equal(find(d.render(theme), "gd-icon-none").kids[0].path, "mods/coordinator/group.svg", "the plain people icon first");
  assert.equal(find(d.render(theme), "gd-icon-house").kids[0].color, "#ansi2", "each icon in the color picked");
  assert.equal(find(d.render(theme), "gd-icon-house").kids[0].path, `coordinator/icons/${ICONS_VERSION}/house.svg`);
  pickIcon(d.render(theme), "gd-icon", "house", cx);
  find(d.render(theme), "gd-create").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group new Backend --color ansi2 --icon house")), calls.join("\n"));
  // Open: renamed and recolored, by its id.
  fake.props = { dialog: "group", id: "team" };
  cx = fakeCx();
  d = new GroupDialog(null, cx);
  await cx.settle();
  tree = d.render(theme);
  assert.equal(d.nameInput.value(), "Web team");
  assert.ok(!find(tree, "gd-rename"), "nothing to rename until the name changes");
  assert.ok(textOf(tree).includes("led by web@team"), "its lead named in its intro");
  assert.ok(!find(tree, "gd-slot-web@team") && !find(tree, "gd-issue-web#fix") && !find(tree, "gd-lead-web@team"), "no list of its slots or issues: the panel and the issue popup show them");
  assert.ok(!textOf(tree).includes("Fix the page"), textOf(tree));
  d.nameInput.set_value("Frontend");
  find(d.render(theme), "gd-rename").handlers.on_click(null, cx);
  await cx.settle();
  find(d.render(theme), "gd-color-ansi1").handlers.on_click(null, cx);
  await cx.settle();
  find(d.render(theme), "gd-color-none").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group edit team --name Frontend")), calls.join("\n"));
  assert.ok(calls.some((c) => c.includes("group edit team --color ansi1")), calls.join("\n"));
  assert.ok(!calls.some((c) => c.includes("group edit team --color none")), "its plain color already: nothing to change");
  pickIcon(d.render(theme), "gd-icon", "leaf", cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group edit team --icon leaf")), calls.join("\n"));
  assert.ok(find(d.render(theme), "gd-remove"), "a group the user made can go");
  tree = d.render(theme);
  assert.ok(!find(tree, "gd-repos") && !find(tree, "gd-add") && !textOf(tree).includes("Put repos in") && !textOf(tree).includes("Their branch"), "a group holds slots, never repos or a branch");
  assert.ok(textOf(tree).includes("1 slot, led by web@team"), textOf(tree));
  // The default group: renamed and recolored only.
  fake.props = { dialog: "group", id: "default" };
  d = new GroupDialog(null, fakeCx());
  tree = d.render(theme);
  assert.equal(d.nameInput.value(), "Default");
  assert.ok(find(tree, "gd-color-ansi6") && !find(tree, "gd-remove"), "no Remove");
  // A group's +: a repo picked and its branch named, started on the one machine.
  fake.props = { dialog: "start", mode: "slot", group: "team" };
  cx = fakeCx();
  const s = new StartDialog(null, cx);
  assert.ok(textOf(s.render(theme)).includes("New slot in Web team"));
  s.filter.set_value("web");
  find(s.render(theme), "sd-r-org/web").handlers.on_click(null, cx);
  s.branch.set_value("bad..branch");
  assert.ok(find(s.render(theme), "sd-go") && textOf(s.render(theme)).includes("A branch is letters"));
  s.branch.set_value("web-work");
  assert.ok(textOf(s.render(theme)).includes("A new slot of web in Web team, web@web-work, its worktree ~/.herdr/worktrees/web/web-work on the branch web-work"), textOf(s.render(theme)));
  find(s.render(theme), "sd-go").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("slot new web --group team --branch web-work --on mini")), calls.join("\n"));
});

test("a group's dialog, open as the group is removed elsewhere, says so and offers nothing to act on it", async (t) => {
  const { GroupDialog } = await import(join(MOD, "group-dialog.js"));
  t.after(() => { fake.exec = null; fake.props = {}; });
  await hubWith({ repos: ["org/web"], hub: { machines: ["mini"] }, groups: { team: { name: "Web team", repos: [], lead: null, created: "t" } } });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    calls.push(args.join(" "));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.props = { dialog: "group", id: "team" };
  const cx = fakeCx();
  const d = new GroupDialog(null, cx);
  await cx.settle();
  assert.ok(find(d.render(theme), "gd-remove"), "Remove while it's there");
  // The console (or another computer) removes it while its dialog stays open.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), groups: {} };
  await stepHub();
  const tree = d.render(theme);
  assert.ok(textOf(tree).includes("Web team was removed."), textOf(tree));
  assert.ok(!find(tree, "gd-remove") && !find(tree, "gd-rename") && !find(tree, "gd-color-ansi1") && !find(tree, "gd-icon-none"), "nothing left to act on");
  assert.ok(!calls.some((c) => c.includes("group rm") || c.includes("group edit")), calls.join("\n"));
});

test("the Slot view links its group to the group, and the title of the issue it works on to the issue's popup; with no issue, only its group", async () => {
  await hubSlot();
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  const group = find(view.render(theme), "slot-group");
  assert.equal(textOf(group).trim(), "Default", "a loose slot's group is the default group");
  group.handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "group", id: "default" }, "its group opens");
  const body = find(view.render(theme), "slot-body");
  const [name, where, facts] = body.kids;
  assert.equal(textOf(name), "herdr-mod", "the worktree's name first, as its row has it");
  assert.equal(name.color, theme.accent, "in the accent, as its row");
  assert.equal(textOf(where).replace(/\s+/g, ""), "coordinator@mini", "then repo@machine, as its row");
  const branch = find(facts, "slot-branch");
  assert.equal(branch.tooltip, "Its branch", "its branch, said so");
  assert.equal(branch.kids[0].path, "mods/coordinator/git-branch.svg", "led by the branch icon");
  assert.equal(textOf(branch.kids[1]), "herdr-mod");
  assert.ok(textOf(facts).indexOf("herdr-mod") < textOf(facts).indexOf("Default"), "its branch, then its group");
  const title = find(view.render(theme), "slot-issue-title");
  assert.equal(textOf(title).trim(), "The rebuild");
  title.handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "issue-show", repo: "coordinator", slug: "herdr-mod" }, "its issue opens, under the slot's repo");
  assert.ok(textOf(issuePopup("herdr-mod", fakeCx()).render(theme)).includes("The rebuild"), "showing it");
  fake.props = {};
  await hubSlot({ issues: {} });
  const tree = view.render(theme);
  assert.ok(!find(tree, "slot-issue-title"), "no issue, no link");
  assert.ok(find(tree, "slot-group"), "its group still shown");
  await cx.settle();
});

test("a group's slots on two machines: each slot's row names its own machine and branch on its second line, its group heading none", async () => {
  await hubSlot({
    slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] }, "api@herdr-mod": { machine: "laptop", properties: [], badges: [] } },
    agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" }, "api@herdr-mod": { machine: "laptop", address: "laptop/t1", status: "idle" } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } },
    hub: { machines: ["mini", "laptop"] },
  });
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  const heading = textOf(find(tree, "gr-herdr-mod"));
  assert.ok(heading.includes("herdr-mod") && !heading.includes("mini") && !heading.includes("laptop"), "a group has no machine");
  assert.deepEqual(lines(tree, ROW_ID), ["herdr-mod", "coordinator@mini"]);
  assert.deepEqual(lines(tree, "hs-api@herdr-mod"), ["herdr-mod", "api@laptop"]);
  await cx.settle();
});

test("Start an agent with no repo given: its repo picked by typing, a machine asked for only when more than one runs agents, then started there", async (t) => {
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  t.after(() => { fake.exec = null; fake.props = {}; });
  await hubWith({ repos: ["org/demo", "org/web"], hub: { machines: ["mini"] } });
  fake.props = { dialog: "start", mode: "start", repo: null };
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes(" issue start ")) return { code: 0, stdout: JSON.stringify({ said: "web: started on mini" }), stderr: "" };
    if (a.includes(" group new ")) return { code: 0, stdout: JSON.stringify({ id: "fast", name: "fast", repos: ["web"], slots: [] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ slug: "speed-up", title: "speed-up", state: "open", repos: ["web"], slots: [] }), stderr: "" };
  };
  const cx = fakeCx();
  const dialog = new StartDialog(null, cx);
  let text = textOf(dialog.render(theme));
  assert.ok(text.includes("Start an agent") && text.includes("Repo") && text.includes("Type to find its repo."));
  assert.ok(!text.includes("Runs on"), "one machine runs agents: not asked");
  dialog.filter.set_value("we");
  const tree = dialog.render(theme);
  assert.ok(find(tree, "sd-r-org/web") && !find(tree, "sd-r-org/demo"), "only the repos matching what's typed");
  find(tree, "sd-r-org/web").handlers.on_click(null, cx);
  assert.equal(dialog.repo, "org/web");
  dialog.group.set_value("fast");
  dialog.issue.set_value("speed-up");
  find(dialog.render(theme), "sd-go").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group new fast --json")), calls.join("\n"));
  assert.ok(calls.some((c) => c.includes("issue new speed-up speed-up --body  --repos web")), calls.join("\n"));
  assert.ok(calls.some((c) => c.includes("issue start web#speed-up --group fast --branch speed-up --on mini")), calls.join("\n"));
  // Two machines run agents: Runs on asks, preset to the last picked.
  await hubWith({ repos: ["org/demo", "org/web"], hub: { machines: ["mini", "laptop"], last_machine: "laptop" } });
  const two = new StartDialog(null, fakeCx());
  const twoTree = two.render(theme);
  assert.ok(textOf(twoTree).includes("Runs on") && find(twoTree, "sd-on-mini") && find(twoTree, "sd-on-laptop"));
  assert.equal(two.machineOn(), "laptop");
});

test("the console is always first in the panel: stopped, a placeholder whose click starts it; running, focused from its row, never shut down from Coordinator", async (t) => {
  const { folder } = await import(join(MOD, "console.js"));
  const { realExec } = await import("herdr");
  // Only the console's own files are made for real; nothing else reaches a machine.
  fake.exec = async (cmd, args, opts) => (args.join(" ").includes("umask 077") ? realExec(cmd, args, opts) : { code: 1, stdout: "", stderr: "not in this test" });
  fake.runs = [];
  delete fake.shared[NOTICES];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  // Shut down: no space of its own, still first, stopped.
  let tree = view.render(cx);
  assert.equal(find(tree, "co-list").kids[0]._id, "console", "first, above the hub's band");
  assert.ok(textOf(find(tree, "console")).includes("stopped"));
  assert.ok(!find(tree, "co-console"), "no Console button in the header: its row does that");
  find(tree, "console").handlers.on_hover?.(true, cx);
  tree = view.render(cx);
  assert.ok(!find(tree, "console-start") && !find(tree, "console-shut"), "no button on its row, hovered or not");
  // Started by its click: its space opened on this computer with its Claude in it.
  find(tree, "console").handlers.on_click();
  await until(() => fake.runs.some(([n]) => n === "space.new"), "the console's space opened");
  assert.deepEqual(notes(), [], "started without a complaint");
  const [name, args] = fake.runs.at(-1);
  assert.deepEqual([name, args.folder, args.machine], ["space.new", folder(), ""], "a real space, in its folder on this computer");
  assert.match(args.argv.join(" "), /claude --tools ""/, "with Claude started in it");
  fake.spaces = [...fake.spaces, { id: "sp-c", machine: null, folder: folder(), name: "console", status: "idle", active: true }];
  fake.agents = [...fake.agents, { address: "t9", space: "sp-c", pane: "p-c", status: "idle" }];
  tree = view.render(cx);
  assert.equal(find(tree, "co-list").kids[0]._id, "console", "still first");
  assert.ok(!find(tree, "s-sp-c"), "its space isn't listed again under Other");
  assert.ok(!textOf(find(tree, "console")).includes("stopped"));
  fake.runs = [];
  find(tree, "console").handlers.on_click();
  assert.deepEqual(fake.runs.at(-1), ["pane.focus", { pane: "p-c" }], "running: a click focuses its Claude");
  find(tree, "console").handlers.on_hover?.(true, cx);
  assert.ok(!textOf(view.render(cx)).includes("Shut down"), "no Shut down: the user closes its Claude themselves");
  // Its Claude closed by the user: the placeholder in place.
  fake.spaces = fake.spaces.filter((s) => s.id !== "sp-c");
  fake.agents = fake.agents.filter((a) => a.space !== "sp-c");
  tree = view.render(cx);
  assert.equal(find(tree, "co-list").kids[0]._id, "console", "the placeholder, still first");
  assert.ok(textOf(find(tree, "console")).includes("stopped"));
  await cx.settle();
});

test("the console is told nothing when its instructions or bus types change: its next start reads them fresh", async (t) => {
  const { folder } = await import(join(MOD, "console.js"));
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(folder(), { recursive: true });
  // Started before its instructions changed in this mod.
  writeFileSync(join(folder(), "console.md"), "You were the console, as it read before.\n");
  // Started just now, with the hub answering: no bus to reconnect.
  await hubSlot();
  writeFileSync(join(folder(), ".started"), String(Date.now() + 1));
  const sends = [];
  fake.hc = async (args) => (args[0] === "send" && sends.push(args), { code: 0, stdout: "", stderr: "" });
  t.after(() => (fake.hc = null));
  fake.spaces = [...fake.spaces, { id: "sp-c", machine: null, folder: folder(), name: "console", status: "idle" }];
  fake.agents = [...fake.agents, { address: "t9", space: "sp-c", pane: "p-c", status: "idle" }];
  await hubSlot({});
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  await hubSlot({ repos: [] });
  view.shown.onState();
  await new Promise((r) => setTimeout(r, 100));
  await cx.settle();
  assert.deepEqual(sends, [], "nothing typed into the console");
  assert.equal(readFileSync(join(folder(), "console.md"), "utf8"), "You were the console, as it read before.\n", "left for its next start");
});

test("the hub's API answering again after it didn't: a running console's bus is reconnected (/mcp reconnect bus), once, typed in only when it isn't working; a stopped one is told nothing", async (t) => {
  const { folder } = await import(join(MOD, "console.js"));
  const { followHub, hubReturned } = await import(join(MOD, "hub-state.js"));
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(folder(), { recursive: true });
  const { PROMPT } = await import(join(MOD, "console.js"));
  writeFileSync(join(folder(), "console.md"), `${PROMPT}\n`);
  // Running since before the hub stopped answering.
  writeFileSync(join(folder(), ".started"), String(Date.now() - 60_000));
  const sends = [];
  fake.hc = async (args) => (args[0] === "send" && sends.push(args), { code: 0, stdout: "", stderr: "" });
  t.after(() => (fake.hc = null));
  fake.spaces = [...fake.spaces.filter((x) => x.id !== "sp-c"), { id: "sp-c", machine: null, folder: folder(), name: "console", status: "working" }];
  fake.agents = [...fake.agents.filter((a) => a.space !== "sp-c"), { address: "t9", space: "sp-c", pane: "p-c", status: "working" }];
  await hubSlot();
  const view = new Coordinator();
  view.init({}, fakeCx());
  const settle = async () => {
    view.shown.onState();
    await new Promise((r) => setTimeout(r, 100));
  };
  await settle();
  assert.deepEqual(sends, [], "nothing while the hub answers");
  // The hub stops answering, then answers again.
  const was = hubReturned();
  await followHub(() => {}, { get: async () => { throw new TypeError("fetch failed"); } });
  await hubSlot({ repos: [] });
  assert.ok(hubReturned() !== was, "its return noted");
  await settle();
  assert.deepEqual(sends, [], "not typed while the console works");
  fake.agents = fake.agents.map((a) => (a.space === "sp-c" ? { ...a, status: "done" } : a));
  await settle();
  await until(() => sends.length, "the reconnect typed in");
  assert.deepEqual(sends.map((x) => x.slice(1)), [["t9", "/mcp reconnect bus"]], "typed in once it isn't working");
  await settle();
  assert.equal(sends.length, 1, "once");
  // Stopped through another outage: told nothing, its next start connects fresh.
  fake.agents = fake.agents.filter((a) => a.space !== "sp-c");
  await followHub(() => {}, { get: async () => { throw new TypeError("fetch failed"); } });
  await hubSlot({ repos: [] });
  await settle();
  writeFileSync(join(folder(), ".started"), String(Date.now()));
  fake.agents = [...fake.agents, { address: "t9", space: "sp-c", pane: "p-c", status: "idle" }];
  await settle();
  assert.equal(sends.length, 1, "a console started since connects fresh");
});

test("the panel brings nothing back the throttle readied: the hub does", async (t) => {
  const calls = [];
  fake.exec = async (_cmd, args) => (calls.push(args.join(" ")), { code: 0, stdout: "{}", stderr: "" });
  t.after(() => (fake.exec = null));
  fake.spaces = [{ id: "sp7", machine: "mini", name: "herdr-mod", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod", status: "idle" }];
  fake.agents = [];
  await hubSlot({ agents: {}, throttle: { machines: { mini: { level: "ok", away: [], asked: {}, ready: [{ slot: "coordinator@herdr-mod", why: "idle", at: 1 }, { slot: "api@herdr-mod", why: "held", at: 2, start: { slot: "api@herdr-mod", issue: "herdr-mod", repos: ["api"], on: "mini" } }] } } } });
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  view.shown.onState();
  await new Promise((r) => setTimeout(r, 100));
  await cx.settle();
  assert.deepEqual(calls.filter((c) => /throttle|resume|issue start|wake/.test(c)), [], "no resume, start or throttle done from the panel");
});

test("a machine switched on while the user's Herdr couldn't reach it, or the hub, is brought under the hub once Herdr reaches both, as State changes", async (t) => {
  const calls = [];
  const reach = { mini: "unavailable", box: "connecting" };
  const herdr = () => [{ name: null, layout: "ready" }, { name: "mini", layout: reach.mini }, { name: "box", layout: reach.box }];
  fake.machines = herdr();
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "mini", target: "u@mini" }, { name: "box", target: "u@box" }] }), stderr: "" });
  fake.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    const api = a.includes("hub-run.js");
    if (api) calls.push(a.slice(a.indexOf("hub-run.js") + 11));
    // Herdr reaches a machine only while it says it's ready (the hub's API is reached over Tailscale either way).
    if (!api && opts?.on && reach[opts.on] !== "ready") return { code: 1, stdout: "", stderr: `${opts.on} is ${reach[opts.on]}` };
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("ssh_host_")) return { code: 0, stdout: "ssh-ed25519 AAAAhost root@box\n", stderr: "" };
    if (a.includes("node --version")) return { code: 0, stdout: "node\tv22.0.0\n", stderr: "" };
    if (api && a.includes(" hub key")) return { code: 0, stdout: JSON.stringify({ key: "ssh-ed25519 AAAAhub coordinator-hub@mini" }), stderr: "" };
    if (api && a.includes(" machine ls")) return { code: 0, stdout: JSON.stringify({ machines: [] }), stderr: "" };
    if (api && a.includes(" machine add box")) return { code: 0, stdout: JSON.stringify({ name: "box", added: true, changed: [] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  t.after(() => {
    Object.assign(fake, { exec: null, hc: null });
    delete fake.shared["coordinator.machines"];
  });
  delete fake.shared["coordinator.machines"];
  // box switched on just now, as the hub's State has it.
  await hubSlot({ hub: { machines: ["mini", "box"], self: "mini" } });
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const step = async (now) => {
    Object.assign(reach, now);
    fake.machines = herdr();
    await hubSlot({ hub: { machines: ["mini", "box"], self: "mini" } });
    view.shown.onState(cx);
    for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 10));
    await cx.settle();
  };
  const added = () => calls.filter((c) => c.startsWith("machine add box")).length;
  await step({});
  assert.equal(added(), 0, "Herdr reaches neither yet");
  await step({ box: "ready" });
  assert.equal(added(), 0, "Herdr reaches box, but not the hub, which can't be checked");
  await step({ mini: "ready" });
  await until(added, "box brought under the hub");
  assert.equal(added(), 1, "brought under the hub once Herdr reaches both");
  await step({});
  assert.equal(added(), 1, "once: nothing changed since");
});

test("the hub's address moved: a running console whose MCP config names the old one is restarted onto the new one, carrying its conversation on; a stopped one is left for its next start", async (t) => {
  const { folder } = await import(join(MOD, "console.js"));
  const { realExec } = await import("herdr");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(folder(), { recursive: true });
  writeFileSync(join(folder(), "mcp.json"), JSON.stringify({ mcpServers: { bus: { type: "http", url: "http://100.64.0.9:7787/mcp", headers: { Authorization: "Bearer test-token" } } } }));
  writeFileSync(join(folder(), "console.md"), "");
  writeFileSync(join(folder(), ".started"), "");
  fake.exec = async (cmd, args, opts) => (args.join(" ").includes("umask 077") ? realExec(cmd, args, opts) : { code: 1, stdout: "", stderr: "not in this test" });
  fake.hc = async () => ({ code: 0, stdout: "", stderr: "" });
  t.after(() => (fake.hc = null));
  fake.runs = [];
  delete fake.shared[NOTICES];
  // Stopped: nothing restarted.
  await hubSlot();
  const stopped = new Coordinator();
  stopped.init({}, fakeCx());
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(fake.runs.filter(([n]) => n.startsWith("space.")), [], "a stopped console reads its config fresh at its next start");
  // Running, on the old address.
  fake.spaces = [...fake.spaces, { id: "sp-c", machine: null, folder: folder(), name: "console", status: "idle" }];
  fake.agents = [...fake.agents, { address: "t9", space: "sp-c", pane: "p-c", status: "idle" }];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  await until(() => fake.runs.some(([n]) => n === "space.new"), "the console's space opened");
  await cx.settle();
  assert.deepEqual(notes(), [], "without a complaint");
  const spaces = fake.runs.filter(([n]) => n.startsWith("space."));
  assert.deepEqual(spaces[0], ["space.close", { id: "sp-c", confirmed: true }]);
  assert.deepEqual([spaces[1][0], spaces[1][1].folder, spaces[1][1].argv.at(-1)], ["space.new", folder(), "--continue"], "started again, its conversation carried on");
  assert.equal(JSON.parse(readFileSync(join(folder(), "mcp.json"), "utf8")).mcpServers.bus.url, `${API("mini").url}/mcp`, "onto the hub's address now");
});

test("the panel's slots are the hub's, from its State: one whose space this app doesn't show is listed with its agent's status, and a space that isn't a hub slot goes under Other", async () => {
  await hubSlot({ slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] }, "api@herdr-mod": { machine: "mini", properties: [], badges: [] } }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } } });
  fake.spaces = [{ id: "sp5", machine: "mini", name: "scratch", folder: "/Users/u/scratch", status: "idle" }];
  fake.agents = [];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(find(tree, ROW_ID), "its agent runs on mini, as the hub has it, though this app shows no space for it");
  assert.ok(find(tree, "hs-api@herdr-mod") && !find(tree, "resume-hs-api@herdr-mod"), "started, with no agent running: listed, Resume in its Slot view");
  assert.ok(textOf(tree).includes("Other") && find(tree, "s-sp5"), "a space that isn't a hub slot");
  await cx.settle();
});

test("the Error watcher is one line directly below the console's, drawn as the console is: its own icon, its name and its status, never as a slot or among the groups", async () => {
  const W = "coordinator@error-watch";
  const state = (agents) => hubSlot({
    slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] }, [W]: { machine: "mini", properties: [], badges: [], issue: "error-a" } },
    groups: { "herdr-mod": { repos: ["coordinator"] }, "error-watch": { repos: ["coordinator"] } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator"], body: "", group: "herdr-mod" }, "error-a": { title: "Error in agents: a", repos: ["coordinator"], body: "", group: "error-watch" }, "error-b": { title: "Error in agents: b", repos: ["coordinator"], body: "", group: "error-watch" } },
    errorWatch: { slot: W },
    agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" }, ...agents },
  });
  await state({});
  const icons = (node) => [node.path, ...node.kids.flatMap(icons)].filter((p) => typeof p === "string");
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  let tree = view.render(cx);
  const ids = find(tree, "co-list").kids.map((k) => k._id);
  assert.deepEqual(ids.slice(0, 2), ["console", "watcher"], "the console, then the Error watcher");
  assert.ok(ids.includes(ROW_ID), "the other groups after it");
  assert.ok(!find(tree, "gr-error-watch") && !find(tree, `hs-${W}`), "no heading for its group, and no slot row");
  const row = find(tree, "watcher");
  assert.equal(textOf(row).replace(/\s+/g, " ").trim(), "Error watcher stopped", "its name and status alone: no repo, group or machine");
  assert.deepEqual(icons(row), ["mods/coordinator/watcher.svg"], "its own icon, not Claude's");
  // Its Watcher's tab open (its space) but no agent yet: watching, the status dot; its agent working: its status.
  fake.spaces = [...fake.spaces, { id: "sp-w", folder: "/Users/u/.herdr/worktrees/coordinator/error-watch", machine: "mini", name: "error-watch", status: "idle" }];
  tree = view.render(cx);
  assert.equal(textOf(find(tree, "watcher")).replace(/\s+/g, " ").trim(), "Error watcher");
  await state({ [W]: { machine: "mini", address: "mini/t9", status: "working" } });
  fake.agents = [...fake.agents, { address: "mini/t9", space: "sp-w", pane: "p9", status: "working", program: null }];
  tree = view.render(cx);
  assert.equal(textOf(find(tree, "watcher")).replace(/\s+/g, " ").trim(), "Error watcher");
  find(tree, "watcher").handlers.on_click();
  assert.deepEqual(fake.runs.find(([n]) => n === "pane.focus"), ["pane.focus", { pane: "p9" }], "a click focuses its agent");
  assert.deepEqual(fake.runs.find(([n]) => n === "layout.select"), ["layout.select", { stack: "panel-body", child: "slot" }], "and opens its Slot view");
  await cx.settle();
});

test("no slot row in the panel shows a status chip or word: not a stage, a failed start, stopped, landed or an agent needing the user; Resume on hover still", async () => {
  const why = "Couldn't run claude: it isn't on PATH here.";
  const SLOT = { machine: "mini", properties: [], badges: [] };
  const at = "2026-11-15T20:33:20.000Z";
  await hubSlot({
    slots: {
      "coordinator@herdr-mod": { ...SLOT, stage: { name: "waiting", text: null, at } },
      "api@herdr-mod": { ...SLOT, failed: { at, machine: "mini", why }, stage: { name: "landing", text: null, at } },
      "web@herdr-mod": { ...SLOT, stage: { name: "rebase", text: null, at } },
      "docs@herdr-mod": { ...SLOT, stage: { name: "pr", text: null, at } },
    },
    agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "blocked" } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api", "web", "docs"], body: "" } },
  });
  fake.spaces = [];
  fake.agents = [];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  for (const repo of ["coordinator", "api", "web", "docs"]) {
    const row = find(tree, `hs-${repo}@herdr-mod`);
    assert.ok(row, `${repo} listed`);
    const text = textOf(row).replace(/\s+/g, " ");
    for (const chip of ["Waiting", "Landing", "Rebas", "PR", "Landed", "start failed", "stopped", "Needs you"]) assert.ok(!text.includes(chip), `${repo}'s row says no ${chip}: ${text}`);
    assert.ok(!find(row, `stage-hs-${repo}@herdr-mod`) && !find(row, `failed-hs-${repo}@herdr-mod`), `${repo}: no chip`);
  }
  // Its start's failure is still told, in its Slot view; on the row only its glyph.
  await cx.settle();
});

test("clicking a slot in the panel focuses its agent and opens its Slot view", async () => {
  await hubSlot();
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  find(view.render(cx), ROW_ID).handlers.on_click();
  assert.deepEqual(fake.runs.find(([n]) => n === "pane.focus"), ["pane.focus", { pane: "p1" }]);
  assert.deepEqual(fake.runs.find(([n]) => n === "layout.select"), ["layout.select", { stack: "panel-body", child: "slot" }]);
  assert.ok(fake.runs.some(([n, a]) => n === "layout.show" && a.id === "panel"));
  assert.ok(!fake.runs.some(([n]) => n === "layout.hide"), "never toggled closed");
  await cx.settle();
});

// A click on a slot's row never leaves another slot's terminal in front as if it were its own: typing goes to the slot
// clicked, or to nothing until its terminal is there.
const STOPPED = { slots: { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [] }, "api@herdr-mod": { machine: "mini", properties: [], badges: [] } }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } } };
const API_SHELL = { id: "sp2", machine: "mini", folder: "/Users/u/.herdr/worktrees/api/herdr-mod", name: "api", status: null, tabs: [{ id: "tb2" }] };
const focuses = () => fake.runs.filter(([n]) => ["pane.focus", "space.select"].includes(n));
// The popup a click opened, as Herdr makes it: its copy given its props.
async function opened() {
  assert.equal(fake.overlays.length, 1, "a popup");
  fake.props = { ...fake.overlays[0].props, overlay: "ov-1" };
  fake.closed = [];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  return { view, cx };
}

test("clicking a slot with no terminal opens a popup that takes the keyboard while the hub opens its shell, then that shell is in front and the popup closes", async () => {
  await hubSlot(STOPPED);
  const panel = new Coordinator();
  const cx = fakeCx();
  panel.init({}, cx);
  const calls = [];
  fake.exec = async (_cmd, args) => (calls.push(args.join(" ")), { code: 0, stdout: JSON.stringify({ shell: "mini/t5" }), stderr: "" });
  find(panel.render(cx), "hs-api@herdr-mod").handlers.on_click();
  assert.deepEqual(focuses(), [], "no other terminal brought to the front");
  const { view, cx: dcx } = await opened();
  assert.match(textOf(view.render(dcx)), /Opening api@herdr-mod's terminal/);
  await dcx.settle();
  assert.equal(calls.filter((c) => c.includes("slot shell api@herdr-mod")).length, 1, calls.join("\n"));
  view.render(dcx);
  assert.deepEqual([focuses(), fake.closed], [[], []], "asked, but not in this app yet: it waits");
  // The app shows its space: Herdr draws the popup again.
  fake.spaces = [SPACE, API_SHELL];
  view.render(dcx);
  view.render(dcx);
  assert.deepEqual([focuses(), fake.closed], [[["space.select", { id: "sp2" }]], ["ov-1"]], "in front once, the popup closed");
  await cx.settle();
});

test("a slot whose terminal can't be opened says why in its popup, which stays until closed and brings nothing to the front", async () => {
  await hubSlot(STOPPED);
  const panel = new Coordinator();
  const cx = fakeCx();
  panel.init({}, cx);
  fake.exec = async () => ({ code: 3, stdout: "", stderr: "api@herdr-mod: its worktree is gone from mini: Resume makes it again." });
  find(panel.render(cx), "hs-api@herdr-mod").handlers.on_click();
  const { view, cx: dcx } = await opened();
  view.render(dcx);
  await dcx.settle();
  const tree = view.render(dcx);
  assert.match(textOf(tree), /its worktree is gone from mini: Resume makes it again/);
  assert.deepEqual([focuses(), fake.closed], [[], []]);
  find(tree, "slot-opening").handlers.on_key_down({ key: "escape" }, dcx);
  assert.deepEqual(fake.closed, ["ov-1"]);
  // Closed: its space showing up later takes no focus.
  fake.spaces = [SPACE, API_SHELL];
  view.render(dcx);
  assert.deepEqual(focuses(), []);
  await cx.settle();
});

test("clicking a slot with only its shell brings that shell to the front; one whose agent runs, its agent, the hub asked for the shell it lacks", async () => {
  await hubSlot(STOPPED);
  fake.spaces = [SPACE, API_SHELL];
  fake.terminals = [{ address: "mini/t2", labels: LABELS }, { address: "mini/t5", labels: { "coord.shell": "api@herdr-mod" } }];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const calls = [];
  fake.exec = async (_cmd, args) => (calls.push(args.join(" ")), { code: 0, stdout: "{}", stderr: "" });
  const asked = () => calls.filter((c) => c.includes("slot shell")).map((c) => c.match(/slot shell (\S+)/)[1].replace(/['"]/g, ""));
  find(view.render(cx), "hs-api@herdr-mod").handlers.on_click();
  await cx.settle();
  assert.deepEqual([focuses(), fake.overlays, asked()], [[["space.select", { id: "sp2" }]], [], []]);
  fake.runs = [];
  find(view.render(cx), ROW_ID).handlers.on_click();
  await until(() => asked().length, "the hub asked for the shell");
  assert.deepEqual([focuses(), fake.overlays, asked()], [[["pane.focus", { pane: "p1" }]], [], ["coordinator@herdr-mod"]]);
  // A Claude of the user's own in its shell, listed first: a click still goes to its agent, and Restart restarts that.
  fake.agents = [{ address: "mini/t6", space: "sp1", pane: "p6", status: "idle", program: null }, AGENT];
  fake.runs = [];
  fake.terminals = [...fake.terminals, { address: "mini/t6", labels: { "coord.shell": "coordinator@herdr-mod" } }];
  find(view.render(cx), ROW_ID).handlers.on_click();
  assert.deepEqual(focuses(), [["pane.focus", { pane: "p1" }]]);
  const scx = fakeCx();
  find(new SlotView(null, scx).render(theme), "slot-restart").handlers.on_click(null, scx);
  await scx.settle();
  assert.ok(calls.some((c) => c.includes("adopt t2 ")), calls.join("\n"));
  // Its shell there: not asked again.
  find(view.render(cx), ROW_ID).handlers.on_click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(asked(), ["coordinator@herdr-mod"]);
});

test("one click on a slot in another space opens its Slot view, and it stays open through Herdr's tab bar restoring that space's panel; once that's settled, closing it is the user's", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const SLOT = { machine: "mini", properties: [], badges: [] };
  await hubSlot({ slots: { "coordinator@herdr-mod": SLOT, "api@herdr-mod": SLOT }, agents: {}, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } } });
  fake.spaces = [SPACE, { ...SPACE, id: "sp2", folder: "/Users/u/.herdr/worktrees/api/herdr-mod", name: "api" }, { ...SPACE, id: "sp4", folder: "/Users/u/scratch", name: "scratch" }];
  fake.agents = [AGENT, { ...AGENT, address: "mini/t3", space: "sp2", pane: "p2" }];
  fake.focused = { space: "sp1" };
  fake.layout = { id: "root", children: [{ id: "panel", hidden: true, children: [{ id: "panel-body", active: "slot", children: [] }] }] };
  // Herdr applying the layout commands run, as it does before its next draw.
  const herdr = () => {
    const panel = fake.layout.children[0];
    for (const [n, a] of fake.runs) {
      if (n === "layout.select") panel.children[0].active = a.child;
      if (n === "layout.show") panel.hidden = false;
      if (n === "layout.hide") panel.hidden = true;
    }
    fake.runs = [];
  };
  const open = () => !fake.layout.children[0].hidden && fake.layout.children[0].children[0].active === "slot";
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  // The user closed the panel in coordinator@herdr-mod's space, then clicks api@herdr-mod's row once.
  view.render(cx);
  herdr();
  fake.layout.children[0].hidden = true;
  find(view.render(cx), "hs-api@herdr-mod").handlers.on_click();
  assert.deepEqual(fake.runs.find(([n]) => n === "pane.focus"), ["pane.focus", { pane: "p2" }]);
  herdr();
  fake.focused = { space: "sp2" };
  view.render(cx);
  herdr();
  assert.ok(open(), "open as focus arrives");
  // Herdr's tab bar sees the space switch and restores the panel api's space last had: none, so closed.
  fake.layout.children[0].hidden = true;
  view.render(cx);
  herdr();
  assert.ok(open(), "shown again over the tab bar's restore");
  view.render(cx);
  herdr();
  assert.ok(open(), "still open after a short wait");
  // A second later the tab bar has settled: the user closing the panel stays closed.
  t.mock.timers.tick(1001);
  fake.layout.children[0].hidden = true;
  view.render(cx);
  herdr();
  assert.ok(!open(), "the user's close kept");
  await cx.settle();
});

test("the Slot view follows the sidebar's selection: each slot selected opens in it, anything else closes it, and the tab bar has no Slot button", async () => {
  const SLOT = { machine: "mini", properties: [], badges: [] };
  await hubSlot({ slots: { "coordinator@herdr-mod": SLOT, "api@herdr-mod": SLOT }, issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api"], body: "" } } });
  const API_SPACE = { ...SPACE, id: "sp2", folder: "/Users/u/.herdr/worktrees/api/herdr-mod", name: "api" };
  const LOST = { ...SPACE, id: "sp3", folder: "/Users/u/.herdr/worktrees/web/herdr-mod", name: "web" };
  const PLAIN = { ...SPACE, id: "sp4", folder: "/Users/u/scratch", name: "scratch" };
  fake.spaces = [SPACE, API_SPACE, LOST, PLAIN];
  fake.layout = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "slot", children: [] }] }] };
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const moves = () => fake.runs.filter(([n]) => n.startsWith("layout.") && n !== "layout.set").map(([n, a]) => `${n} ${a.child ?? a.id}`);
  const select = (space) => {
    fake.focused = space ? { space } : null;
    fake.runs = [];
    view.render(cx);
    return moves();
  };
  assert.deepEqual(select("sp1"), ["layout.select slot", "layout.show panel"], "a slot selected: the Slot view open on it");
  assert.deepEqual(select("sp1"), [], "the same selection drawn again: nothing done");
  assert.deepEqual(select("sp2"), ["layout.select slot", "layout.show panel"], "another slot: the Slot view on it");
  assert.deepEqual(select("sp4"), ["layout.hide panel"], "a space that isn't a slot: closed");
  select("sp1");
  assert.deepEqual(select("sp3"), ["layout.hide panel"], "a slot State doesn't have: closed, not another slot shown");
  select("sp1");
  assert.deepEqual(select(null), ["layout.hide panel"], "nothing selected: closed");
  // The panel showing another view (Repos, Files) is left alone when the selection isn't a slot.
  select("sp1");
  fake.layout = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "repos", children: [] }] }] };
  assert.deepEqual(select("sp4"), []);
  // The Slot view's own text follows focus the same way.
  fake.focused = { space: "sp2" };
  const { SlotView } = await import(join(MOD, "slot-view.js"));
  assert.equal(new SlotView(null, fakeCx()).current().name, "api@herdr-mod");
  // The tab bar: Machines, no Slot, Issues or Repos.
  await cx.settle();
  fake.props = { view: "issues-button" };
  const bar = new Coordinator();
  const barCx = fakeCx();
  bar.init({}, barCx);
  const buttons = bar.render(barCx);
  assert.ok(find(buttons, "panel-machines"));
  for (const id of ["panel-slot", "panel-issues", "panel-repos"]) assert.ok(!find(buttons, id), `no ${id} in the tab bar`);
  fake.props = {};
});

test("no sidebar row has an action, Shut down or any other, hovered or not; a stopped slot with no space here is selected by its row and resumed from its Slot view; the Console and the Error watcher can't be shut down or closed anywhere", async () => {
  const W = "coordinator@error-watch";
  const SLOT = { machine: "mini", properties: [], badges: [] };
  await hubSlot({
    slots: { "coordinator@herdr-mod": SLOT, "api@herdr-mod": SLOT, [W]: SLOT },
    groups: { "herdr-mod": { repos: ["coordinator", "api", "web"] }, "error-watch": { repos: ["coordinator"] } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api", "web"], body: "", group: "herdr-mod" } },
    errorWatch: { slot: W },
    agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" }, [W]: { machine: "mini", address: "mini/t8", status: "idle" } },
  });
  const { folder } = await import(join(MOD, "console.js"));
  const WATCH = { id: "sp-w", folder: "/Users/u/.herdr/worktrees/coordinator/error-watch", machine: "mini", name: "error-watch", status: "idle" };
  fake.spaces = [SPACE, WATCH, { id: "sp-c", machine: null, folder: folder(), name: "console", status: "idle" }, { id: "sp5", machine: "mini", name: "scratch", folder: "/Users/u/.herdr/worktrees/demo/scratch", status: "idle" }];
  fake.agents = [AGENT, { address: "t9", space: "sp-c", pane: "p-c", status: "idle" }, { address: "mini/t8", space: "sp-w", pane: "p8", status: "idle" }];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const rows = ["console", "watcher", ROW_ID, "hs-api@herdr-mod", "ns-herdr-mod-web", "s-sp5"];
  const ACTIONS = ["Shut down", "Resume", "Take it on", "Zed", "Lead", "Start", "Close"];
  for (const id of rows) {
    find(view.render(cx), id).handlers.on_hover?.(true, cx);
    const row = find(view.render(cx), id);
    assert.ok(row, id);
    const text = textOf(row).replace(/\s+/g, " ");
    for (const a of ACTIONS) assert.ok(!text.includes(a), `${id} offers no ${a}: ${text}`);
  }
  // api@herdr-mod, stopped, has no space in this app: its row selects it, and its Slot view offers Resume.
  fake.runs = [];
  find(view.render(cx), "hs-api@herdr-mod").handlers.on_click();
  assert.equal(fake.shared["coordinator.picked"].slot, "api@herdr-mod");
  assert.deepEqual(fake.runs.find(([n]) => n === "layout.select"), ["layout.select", { stack: "panel-body", child: "slot" }]);
  const calls = [];
  fake.exec = async (_cmd, args) => (calls.push(args.join(" ")), { code: 0, stdout: "{}", stderr: "" });
  const scx = fakeCx();
  const slot = new SlotView(null, scx);
  let shown = slot.render(theme);
  assert.ok(textOf(shown).includes("api@herdr-mod"), "the Slot view on it");
  assert.ok(!find(shown, "slot-close"), "no space here: nothing to close from it");
  find(shown, "slot-resume").handlers.on_click(null, scx);
  await scx.settle();
  assert.ok(calls.some((c) => c.includes("slot resume api@herdr-mod")), calls.join("\n"));
  // Focus moved (the console's row clicked): the pick no longer holds, and focus coming back doesn't revive it.
  fake.focused = { space: "sp-c" };
  assert.equal(slot.current(), null);
  view.render(cx);
  assert.equal(fake.shared["coordinator.picked"], null, "dropped as the panel draws");
  // The Error watcher's Slot view: its agent restarted maybe, never closed or shut down.
  fake.focused = { space: "sp-w" };
  shown = slot.render(theme);
  assert.ok(textOf(shown).includes(W), "the Slot view on the Error watcher's slot");
  assert.ok(!find(shown, "slot-close") && !textOf(shown).includes("Shut down"), "no Close or Shut down for the Error watcher");
  // The console has no Slot view, and no Shut down in the panel: asserted above.
  fake.focused = { space: "sp1" };
  assert.ok(find(slot.render(theme), "slot-close"), "an ordinary slot with its space here still closes from its Slot view");
  await cx.settle();
});

test("a slot opens in Zed from its Slot view (never its panel row, where clicks are meant for the row), on its machine over SSH as herdr-core reaches it, where its focused terminal is", async () => {
  const runs = [];
  fake.focused = { space: "sp1", cwd: "/Users/u/.herdr/worktrees/coordinator/herdr-mod/app" };
  fake.spaces = [{ ...SPACE, active: true }];
  fake.hc = async (args) => (args.join(" ") === "machine ls --json" ? { code: 0, stdout: JSON.stringify({ machines: [{ name: "mini", target: "sean@mini.tail", via: false }] }), stderr: "" } : { code: 0, stdout: "", stderr: "" });
  fake.exec = async (cmd, args, opts) => {
    runs.push({ args, on: opts?.on ?? null });
    return { code: 0, stdout: "/bin/zsh\n/usr/local/bin:/usr/bin\n", stderr: "" };
  };
  await hubSlot();
  const panel = new Coordinator();
  const pcx = fakeCx();
  panel.init({}, pcx);
  const row = textOf(panel.render(pcx));
  assert.ok(!row.includes("Zed") && !row.includes("Close"), "nothing on the row to hit by accident");
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  assert.ok(find(view.render(theme), "slot-close"), "Close is in the Slot view");
  find(view.render(theme), "slot-zed").handlers.on_click(null, cx);
  await cx.settle();
  await new Promise((r) => setImmediate(r));
  const open = runs.find((r) => r.args?.includes("ssh://sean@mini.tail/Users/u/.herdr/worktrees/coordinator/herdr-mod/app"));
  assert.ok(open, JSON.stringify(runs.map((r) => r.args)));
  assert.equal(open.on, null, "Zed runs here, on this computer");
  const { zedTarget } = await import(join(MOD, "zed.js"));
  assert.equal(await zedTarget(null, "/Users/u/x"), "/Users/u/x", "a local folder as it is");
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "mini", target: "x", via: "fly ssh console" }] }), stderr: "" });
  await assert.rejects(zedTarget("mini", "/x"), /reached through a command/);
  fake.hc = null;
  fake.exec = async () => ({ code: 1, stdout: "", stderr: "not in this test" });
});

test("the tab bar's buttons put back a sidebar panel Herdr dropped from Coordinator's layout, and Mod sync runs from them", async () => {
  const { readFileSync } = await import("node:fs");
  // A layout of the user's (Herdr's main cloned, Coordinator added) as Herdr saved it.
  const saved = JSON.parse(readFileSync(join(MOD, "../../tests/fixtures/layout.json"), "utf8"));
  const lists = (function find(n) { return n.id === "sidebar-lists" ? n : (n.children ?? []).map(find).find(Boolean); })(saved);
  lists.children = lists.children.filter((c) => c.id !== "coordinator");
  fake.layout = saved;
  fake.shared.layout = "coordinator";
  fake.props = { view: "issues-button" };
  const cx = fakeCx();
  new Coordinator().init({}, cx);
  const set = fake.runs.find(([n]) => n === "layout.set");
  assert.ok(set, "the layout is put right");
  const back = (function find(n) { return n.id === "coordinator" ? n : (n.children ?? []).map(find).find(Boolean); })(set[1].layout);
  assert.deepEqual(back.content, { mod: "coordinator" });
  fake.props = {};
  delete fake.shared.layout;
});

test("a space opened with + (no folder) is where its terminal is, as Herdr's Spaces list says: a worktree's is that slot, and opens in Zed", async () => {
  fake.spaces = [{ id: "sp9", machine: "mini", name: "herdr-mod", folder: "", tabs: [{ id: "tb9" }] }];
  fake.panes = [{ tab: "tb9", cwd: "/Users/u/.herdr/worktrees/coordinator/herdr-mod" }];
  fake.agents = [];
  await hubSlot();
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  assert.ok(!textOf(view.render(cx)).includes("Other"), "a slot, not Other");
  assert.ok(!textOf(view.render(cx)).includes("Zed"), "a slot's Zed is in its Slot view");
  fake.panes = [];
  await cx.settle();
});

test("a hub that needs setup says so in the panel, and the note opens the setup guide", async () => {
  // The hub can't run coord yet: what bootstrap.js found there.
  fake.shared["coordinator.bootCheck"] = { mini: { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it", cmd: "brew install node" }], at: 0 } };
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(textOf(tree).includes("Needs setup"));
  find(tree, "hub-check").handlers.on_click();
  assert.equal(fake.overlays.at(-1).props.dialog, "check");
  await cx.settle();
});

// A hub answering coord: a slot record, its messages, and what a send says.
// Inputs sent with coord calls (values never in arguments), as hubAnswers' fake hub saw them.
const inputs = [];
let hubSeq = 0;

// An Event on the test's hub (after its State and any Events before), as the hub's log would serve it.
function hubEvent(e) {
  const last = fake.hubEvents.at(-1)?.seq ?? fake.hubState.seq;
  fake.hubEvents.push({ at: "t", ...e, seq: last + 1 });
}
// This copy of the mod catching up with the test's hub.
async function stepHub() {
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
}

// A hub of its own (no State loaded for it yet in this run), its fetches for Events held until `release()`, so nothing
// but loading State itself can redraw a view; each cx counts its redraws.
function freshHub(t, name, more = {}) {
  Object.assign(fake, { spaces: [], agents: [], machines: [...fake.machines, { name, layout: "ready" }], ...more });
  fake.shared["coordinator.settings"] = { hub: name, seen: { machine: name, development: "~/Development", online: true }, github: { home: "x" }, api: { [name]: API(name) } };
  let release;
  const held = new Promise((r) => (release = r));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (/\/events\?after=/.test(String(url))) await held;
    return real(url, init);
  };
  const done = () => {
    globalThis.fetch = real;
    release();
  };
  t.after(done);
  return done;
}
const counting = () => {
  const cx = fakeCx();
  cx.redrawn = 0;
  cx.notify = () => cx.redrawn++;
  return cx;
};

test("views draw the hub's State the moment it loads, with no Event and no tick: the panel its slots, an issue's popup the issue; a view opened after draws it at once", async (t) => {
  freshHub(t, "onload", { coordCurrent: ["onload"] });
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: { "api@t1": { machine: "onload", properties: [], badges: [] } }, agents: {}, issues: { t1: { title: "First on load", repos: ["api"], body: "" } }, docs: {}, changes: {}, hub: {} };
  fake.hubEvents = [];
  const panelCx = counting();
  const panel = new Coordinator();
  panel.init({}, panelCx);
  const issuesCx = counting();
  const issues = issuePopup("t1", issuesCx, "api");
  await until(() => panelCx.redrawn > 0 && issuesCx.redrawn > 0);
  assert.ok(issuesCx.redrawn > 0 && panelCx.redrawn > 0, `both told once State loaded, without its next Event: panel ${panelCx.redrawn}, popup ${issuesCx.redrawn}`);
  assert.ok(textOf(issues.render(theme)).includes("First on load"), `the popup draws the issue: ${textOf(issues.render(theme)).slice(0, 300)}`);
  assert.ok(find(panel.render(panelCx), "hs-api@t1"), "the panel draws its slot");
  const later = issuePopup("t1", counting(), "api");
  assert.ok(textOf(later.render(theme)).includes("First on load"), "a view opened with State current draws it at once");
  fake.props = {};
});

test("while the mod brings the hub onto its version of coord, an issue's popup and the panel say so instead of looking empty", async (t) => {
  let copied;
  const copying = new Promise((r) => (copied = r));
  let fail;
  const stuck = new Promise((r) => (fail = r));
  freshHub(t, "upd", {
    coordCurrent: [],
    // The hub's coord older than the mod's, so it's copied there; the copy held until the test lets it fail.
    exec: async (_cmd, args) => {
      const a = (args ?? []).join(" ");
      if (a.includes("install-code.js\" --check")) return { code: 0, stdout: '{"version":1,"hashes":{}}\n--\n\n', stderr: "" };
      if (a.includes("mktemp -d")) {
        copied();
        await stuck;
        return { code: 1, stdout: "", stderr: "no room" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  t.after(() => fail());
  const { hubStatus } = await import(join(MOD, "hub-state.js"));
  const panelCx = counting();
  const panel = new Coordinator();
  panel.init({}, panelCx);
  const issues = issuePopup("t1", counting(), "api");
  fake.props = {};
  await copying;
  assert.equal(hubStatus().updating, true);
  assert.ok(textOf(issues.render(theme)).includes("Updating the hub to this mod's version…"));
  assert.ok(textOf(panel.render(panelCx)).includes("Updating the hub to this mod's version…"));
  fail();
  await until(() => !hubStatus().updating);
  assert.equal(hubStatus().updating, false, "the copy failed: not updating any more");
  assert.ok(textOf(issues.render(theme)).includes("Reading the issue…"));
});

test("after Mod sync's reload, an issue's popup draws the State kept from before it while the hub is updated, saying so while the update runs", async (t) => {
  let copied;
  const copying = new Promise((r) => (copied = r));
  let finish;
  const held = new Promise((r) => (finish = r));
  freshHub(t, "kept", {
    coordCurrent: [],
    // The hub's coord older than the mod's, so it's copied there; the copy held until the test lets it finish.
    exec: async (_cmd, args) => {
      const a = (args ?? []).join(" ");
      if (a.includes("install-code.js\" --check")) return { code: 0, stdout: '{"version":1,"hashes":{}}\n--\n\n', stderr: "" };
      if (a.includes("mktemp -d")) {
        copied();
        await held;
        return { code: 1, stdout: "", stderr: "done for the test" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  t.after(() => finish());
  // As Mod sync's keepState() leaves it for the new load.
  const state = { seq: 5, imported: [], messages: [], pending: {}, seen: {}, slots: {}, agents: {}, issues: { api: { "as-last-heard": { title: "Kept through the reload", body: "" } } }, docs: {}, changes: {}, hub: {} };
  fake.shared["coordinator.keptState"] = { key: "kept", seq: 5, state, at: Date.now() };
  const { hubStatus } = await import(join(MOD, "hub-state.js"));
  const issues = issuePopup("as-last-heard", counting(), "api");
  fake.props = {};
  await copying;
  assert.equal(hubStatus().updating, true);
  const shown = textOf(issues.render(theme));
  assert.ok(shown.includes("Kept through the reload"), "the kept State's issue drawn");
  assert.ok(shown.includes("Updating the hub to this mod's version; this is the issue as last heard."));
  finish();
  await until(() => !hubStatus().updating);
  assert.ok(!textOf(issues.render(theme)).includes("Updating the hub"), "the note goes once the update is over");
});

test("every open view keeps up with the hub's State on its own timer, one request at a time between them, so each redraws when it changes", async () => {
  const { follow, hubState } = await import(join(MOD, "hub-state.js"));
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: ["org/x"] };
  fake.hubEvents = [];
  let flying = 0;
  let most = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    most = Math.max(most, ++flying);
    await new Promise((r) => setTimeout(r, 5));
    try {
      return await real(url, init);
    } finally {
      flying--;
    }
  };
  try {
    const views = [fakeCx(), fakeCx()];
    const drawn = [0, 0];
    views.forEach((cx, i) => (cx.notify = () => drawn[i]++));
    const tick = async () => {
      for (const cx of views) cx.tick();
      for (const cx of views) await cx.settle();
    };
    for (const cx of views) follow(cx);
    for (const cx of views) await cx.settle();
    await tick();
    const before = [...drawn];
    hubEvent({ type: "message.seen", slot: "x@t", at: "9" });
    await tick();
    await tick();
    assert.equal(hubState().seen["x@t"], "9");
    assert.ok(drawn[0] > before[0] && drawn[1] > before[1], `both views redrew: ${drawn} after ${before}`);
    assert.equal(most, 1, "never two requests to the hub at once");
  } finally {
    globalThis.fetch = real;
  }
});

// The hub's State holding these issues, as an issue's popup and the panel show them (each a view: its slots' status worked
// out from their records), with documents by issue.
function useIssues(issues, docs = {}, more = {}) {
  const slots = {};
  const agents = {};
  const kept = {};
  for (const i of issues) {
    const { slug, slots: ss = [], state, blocked, ...meta } = i;
    for (const x of ss) {
      if (x.status === "not started") continue;
      slots[`${x.repo}@${slug}`] = { machine: x.machine ?? "mini", properties: [], badges: [], issue: slug, ...(x.status === "landed" ? { landing: { state: "landed", note: x.landed?.note ?? null, at: "t" } } : {}) };
      // Working: its agent runs, as the hub read it from herdr-core.
      if (x.status === "working") agents[`${x.repo}@${slug}`] = { machine: x.machine ?? "mini", address: x.address ?? `${x.machine ?? "mini"}/t2`, status: "working" };
    }
    const lead = ss.find((x) => x.lead)?.repo;
    kept[slug] = { ...meta, ...(lead ? { lead } : {}), ...(state === "closed" ? { state: "closed" } : {}), body: meta.body ?? "" };
  }
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots, agents, issues: kept, docs, changes: {}, hub: {}, ...more };
  fake.hubEvents = [];
}
// The hub's State holding these (GitHub, profiles, repos), no issues, and this copy caught up with it.
async function hubWith(more) {
  useIssues([], {}, more);
  await stepHub();
}
function hubAnswers({ record = {}, messages = [], sent = { state: "delivered", at: "2026-11-12T00:00:00Z" }, issue = null, agent = { machine: "mini", address: "mini/t2", status: "working" }, more = {} } = {}) {
  const calls = [];
  // The hub's State, as it would hold these: the focused slot's record and messages, and its issue.
  const { slots: _s, state: kept, ...meta } = issue ?? {};
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages, pending: {}, seen: {}, slots: { "coordinator@herdr-mod": { properties: [], badges: [], ...(issue ? { issue: issue.slug } : {}), ...record } }, agents: agent ? { "coordinator@herdr-mod": agent } : {}, issues: issue ? { [issue.slug]: { title: "The rebuild", repos: ["coordinator"], ...meta, ...(kept === "closed" ? { state: "closed" } : {}), body: "" } } : {}, docs: {}, changes: {}, hub: {}, ...more };
  fake.hubEvents = [];
  fake.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push(a);
    if (opts?.input !== undefined) inputs.push({ args: a, input: opts.input });
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (args.includes("log")) return { code: 0, stdout: JSON.stringify(messages), stderr: "" };
    if (args.includes("plan")) return { code: 0, stdout: "{}", stderr: "" };
    if (args.includes("issue")) return issue ? { code: 0, stdout: JSON.stringify(issue), stderr: "" } : { code: 3, stdout: "", stderr: "no issue" };
    if (args.includes("seen")) return { code: 0, stdout: "{}", stderr: "" };
    if (args.includes("repos")) return { code: 0, stdout: JSON.stringify({ repos: ["org/coordinator"] }), stderr: "" };
    if (args.includes("adopt")) return { code: 0, stdout: JSON.stringify({ session: "s1", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod" }), stderr: "" };
    if (args.includes("send")) return { code: 0, stdout: JSON.stringify(sent), stderr: "" };
    if (args.includes("secrets")) return { code: 0, stdout: JSON.stringify({ repo: "coordinator", keys: [{ name: "API_KEY", declared: true, state: args.includes("set") ? "filled" : "missing" }] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ properties: [], badges: [], ...record }), stderr: "" };
  };
  return calls;
}

test("the Slot view lists no document of its issue by itself: each is under the Step that published or named it, and its issue's popup lists them all", async () => {
  hubAnswers({
    issue: { slug: "herdr-mod", state: "held", slots: [], plans: [{ name: "Rebuild plan", target: "rebuild", doc: true, by: "coordinator@herdr-mod", approved: null }] },
    more: { docs: { "herdr-mod": { "security-audit": { title: "Security audit", publisher: "coordinator@herdr-mod", versions: [{ n: 1, at: "t", by: "coordinator@herdr-mod" }] } } } },
  });
  delete fake.shared[NOTICES];
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  const tree = view.render(theme);
  const text = textOf(tree);
  for (const gone of ["Documents", "Security audit", "Rebuild plan"]) assert.ok(!text.includes(gone), gone);
  assert.ok(!find(tree, "slot-doc-0") && !find(tree, "slot-plan-0"), "no rows of its own");
});
test("the Slot view shows the focused space's slot: its facts, landing and badges, and no messages", async () => {
  const calls = hubAnswers({
    record: { landing: { method: "pr", state: "pr", url: "https://github.com/org/coordinator/pull/7", at: "2026-11-12T00:00:00Z" }, badges: [{ label: "Release: Publishing", tone: "info" }] },
    messages: [{ at: "2026-11-11T00:00:00Z", from: { name: "the user" }, to: "coordinator@herdr-mod", message: "Review it", state: "given" }, { at: "2026-11-12T00:00:00Z", from: { slot: "coordinator@herdr-mod" }, to: "user", message: "PR is up" }, { at: "2026-11-12T00:01:00Z", from: { slot: "api@herdr-mod" }, to: "coordinator@herdr-mod", about: "herdr-mod", message: "ready?" }, { at: "2026-11-12T00:02:00Z", from: { name: "the user" }, to: "coordinator@herdr-mod", message: "Build it", state: "held" }],
  });
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  const text = textOf(view.render(theme));
  const holding = (node, s) => (node.texts.includes(s) ? node : node.kids.map((k) => holding(k, s)).find(Boolean) ?? null);
  assert.equal(holding(view.render(theme), "Building").color, theme.working, "the agent's own stage in the info color, to stand out");
  for (const want of ["coordinator@herdr-mod", "coordinator @ mini", "Working", "Building", "adding the badge", "PR open", "org/coordinator/pull/7", "Release: Publishing", "Send"]) assert.ok(text.includes(want), want);
  assert.ok(calls.some((c) => c.includes("seen")), "the user's messages marked seen");
  for (const gone of ["Messages", "To you", "PR is up", "From api@herdr-mod", "ready?", "Review it", "Build it", "Held", "None yet"]) assert.ok(!text.includes(gone), `no messages in the Slot view: ${gone}`);
  assert.ok(text.includes("started outside Coordinator"));
  // One Coordinator started is labelled with its slot by its own start.
  const COORD_START = ["sh", "-c", 'PATH="$HOME/.local/share/coordinator/bin:$PATH"; exec coord agent "$@"', "sh"];
  fake.terminals = [{ address: "mini/t2", labels: { ...LABELS, "coord.slot": "coordinator@herdr-mod" }, argv: COORD_START, cwd: "/Users/u" }];
  assert.ok(!textOf(view.render(theme)).includes("started outside Coordinator"));
  // Started before that label, in its worktree: Coordinator's too.
  fake.terminals = [{ address: "mini/t2", labels: LABELS, argv: COORD_START, cwd: "/Users/u/.herdr/worktrees/coordinator/herdr-mod" }];
  assert.ok(!textOf(view.render(theme)).includes("started outside Coordinator"));
  // Coordinator's start failed (a tab opened at home), and Claude was started there by hand: taken on again.
  fake.terminals = [{ address: "mini/t2", labels: LABELS, argv: COORD_START, cwd: "/Users/u" }];
  assert.ok(textOf(view.render(theme)).includes("started outside Coordinator"));
  fake.terminals = [{ address: "mini/t2", labels: LABELS }];
  // Its repo's secrets are the Secrets Feature's popup (feature-secrets.test.js): no section here, nothing read for them.
  assert.ok(!text.includes("API_KEY") && !text.includes("Secrets") && !find(view.render(theme), "slot-secrets-toggle"), "no Secrets section");
  assert.ok(!calls.some((c) => / secrets coordinator( |$)/.test(c)), "the view reads no secrets");
  find(view.render(theme), "slot-adopt").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(view.error, null);
  assert.ok(calls.some((c) => c.includes("adopt t2 --slot coordinator@herdr-mod --on mini")), "the slot named, since herdr-core's folder is where the terminal started");
  assert.ok(!fake.runs.some(([n]) => n === "tab.new" || n === "tab.close"), "the hub opens its tab and closes the old one, never the mod");
  // A Coordinator agent, restarted from its Slot view: its conversation carried on as the slot's agent, the same way.
  fake.terminals = [{ address: "mini/t2", labels: { ...LABELS, "coord.slot": "coordinator@herdr-mod" }, argv: COORD_START, cwd: "/Users/u" }];
  assert.ok(!find(view.render(theme), "slot-adopt"), "no Take it on for Coordinator's own agent");
  const before = calls.length;
  find(view.render(theme), "slot-restart").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(view.error, null);
  assert.ok(calls.slice(before).some((c) => c.includes("adopt t2 --slot coordinator@herdr-mod --on mini")), "Restart carries its conversation on as the slot's agent, by the hub");
  // An error belongs to the slot it happened on: moving to another slot clears it.
  view.error = "t2 isn't a terminal here.";
  fake.spaces = [...fake.spaces, { ...fake.spaces[0], id: "other", folder: "/Users/u/.herdr/worktrees/api/fix", name: "fix" }];
  const was = fake.focused;
  fake.focused = { ...was, space: "other" };
  view.watch(cx);
  await cx.settle();
  assert.ok(!textOf(view.render(theme)).includes("isn't a terminal"));
  fake.focused = was;
});

test("the Slot view says when its space has a Claude the hub doesn't count as its agent, and takes it on", async () => {
  const calls = hubAnswers({ agent: null, messages: [{ at: "2026-11-12T00:00:00Z", from: { name: "the user" }, to: "coordinator@herdr-mod", message: "Review", state: "queued" }] });
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  let text = textOf(view.render(theme));
  assert.ok(text.includes("the hub doesn't count it as this slot's agent"), "why its message waits");
  assert.ok(text.includes("Not the hub's") && !text.includes("No agent"), "the header doesn't say no agent while Claude runs there");
  assert.ok(!text.includes("started outside Coordinator"), "one callout offers Take it on, not two");
  find(view.render(theme), "slot-adopt").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(view.error, null);
  assert.ok(calls.some((c) => c.includes("adopt t2 --slot coordinator@herdr-mod --on mini")), "Take it on, by the hub");
  // Once the hub counts it: no callout, and the header says how it is.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "working" } } };
  await stepHub();
  text = textOf(view.render(theme));
  assert.ok(!text.includes("doesn't count it") && !text.includes("Not the hub's") && text.includes("Working"));
  // Its machine out of the hub's reach: said, never as no agent.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "unreachable" } } };
  await stepHub();
  text = textOf(view.render(theme));
  assert.ok(text.includes("Out of reach") && !text.includes("No agent") && !text.includes("Working"));
  // The hub refuses its token and couldn't give it a fresh one: said, with why, never as idle or done.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), slots: { ...fake.hubState.slots, "coordinator@herdr-mod": { ...fake.hubState.slots?.["coordinator@herdr-mod"], locked: { at: "2026-12-27T17:00:00.000Z", why: "mini's disk is full" } } }, agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "locked" } } };
  await stepHub();
  text = textOf(view.render(theme));
  assert.ok(text.includes("Locked out") && text.includes("mini's disk is full") && !text.includes("Idle") && !text.includes("Done"));
  // No Claude in its space either: just no agent.
  fake.agents = [];
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), agents: {} };
  await stepHub();
  text = textOf(view.render(theme));
  assert.ok(!text.includes("doesn't count it") && text.includes("No agent"));
});

test("the Slot view sends the user's message to its agent, and says when it's kept for the next one", async () => {
  const calls = hubAnswers({ sent: { state: "queued", at: "2026-11-12T00:02:00Z" } });
  delete fake.shared[NOTICES];
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  view.draft.set_value("please rebase");
  find(view.render(theme), "slot-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("send") && c.includes("please rebase")));
  assert.equal(view.draft.value(), "");
  assert.match(notes().at(-1).title, /Kept for coordinator@herdr-mod/);
  // One the hub starts an agent for is routine: no notice.
  hubAnswers({ sent: { state: "queued", at: "2026-11-12T00:03:00Z", wake: { how: "start", on: "mini" } } });
  delete fake.shared[NOTICES];
  view.draft.set_value("and test it");
  find(view.render(theme), "slot-send").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(view.draft.value(), "");
  assert.deepEqual(notes(), []);
});

test("the Slot view's buttons are icons alone, each named by its tooltip, what it's doing in the tooltip while it does", async () => {
  const icons = (tree, id) => {
    const b = find(tree, id);
    const paths = [];
    const walk = (n) => { if (typeof n.path === "string") paths.push(n.path); n.kids.forEach(walk); };
    walk(b);
    return { tooltip: b.tooltip, paths, text: textOf(b).trim() };
  };
  // Its agent running here: Restart, Zed, Move to group and Close.
  hubAnswers({ record: { machine: "mini" } });
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  let tree = view.render(theme);
  assert.deepEqual(["slot-restart", "slot-zed", "slot-move-group", "slot-close"].map((id) => icons(tree, id)), [
    { tooltip: "Restart", paths: ["mods/coordinator/restart.svg"], text: "" },
    { tooltip: "Open in Zed", paths: ["mods/coordinator/code.svg"], text: "" },
    { tooltip: "Move to group", paths: ["mods/coordinator/take.svg"], text: "" },
    { tooltip: "Close", paths: ["mods/coordinator/trash.svg"], text: "" },
  ]);
  for (const word of ["Restart", "Zed", "Move to group", "Close"]) assert.ok(!textOf(tree).includes(word), `no ${word} written out`);
  view.adopting = true;
  assert.equal(icons(view.render(theme), "slot-restart").tooltip, "Restarting…", "what it's doing, in its tooltip");
  view.adopting = false;
  // Stopped, with no agent here or on the hub: Resume, its icon alone.
  fake.agents = [];
  hubAnswers({ record: { machine: "mini" }, agent: null });
  await stepHub();
  tree = view.render(theme);
  assert.deepEqual(icons(tree, "slot-resume"), { tooltip: "Resume", paths: ["mods/coordinator/resume.svg"], text: "" });
  assert.ok(!find(tree, "slot-restart"), "no agent to restart");
  view.resuming = true;
  assert.equal(icons(view.render(theme), "slot-resume").tooltip, "Resuming…");
});

test("the Slot view's icon buttons are Herdr's compact ones: frameless squares close together, each named and clickable", async () => {
  const { BUTTON, BUTTONS_GAP } = await import(join(MOD, "ui-scale.js"));
  hubAnswers({ record: { machine: "mini" } });
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  const tree = view.render(theme);
  const row = (function holder(n) { return n.kids.some((k) => k._id === "slot-restart") ? n : n.kids.map(holder).find(Boolean); })(tree);
  const buttons = row.kids;
  assert.ok(buttons.length >= 6, `several buttons shown: ${buttons.map((b) => b._id)}`);
  for (const b of buttons) {
    assert.equal(b.styles.w, BUTTON.icon.h, `${b._id} is a square`);
    assert.equal(b.styles.h, BUTTON.icon.h, `${b._id} is a square`);
    assert.ok(!b.styles.border_1, `${b._id} has no frame`);
    assert.ok(b.tooltip, `${b._id} keeps its tooltip`);
    assert.equal(typeof b.handlers.on_click, "function", `${b._id} is clickable`);
  }
  assert.equal(row.styles.gap, BUTTONS_GAP);
  const { el } = await import("gpui-kit");
  const quiet = buttons.filter((b) => b._id !== "slot-resume");
  assert.ok(quiet.length >= 6, "the quiet icon buttons are there");
  for (const b of quiet) {
    assert.ok(!Object.hasOwn(b, "bg"), `${b._id} sets no background at rest, so the panel shows through`);
    assert.equal(b.color, theme.muted, `${b._id} is muted at rest`);
    const hovered = b.styles.hover(el());
    assert.equal(hovered.bg, theme.hover, `${b._id} fills only on hover`);
    assert.equal(hovered.color, theme.foreground, `${b._id} brightens on hover`);
  }
  const width = (each, gap) => buttons.length * each + (buttons.length - 1) * gap;
  const before = width(2 * BUTTON.panel.px + BUTTON.panel.icon + 2, 6);
  assert.ok(width(BUTTON.icon.h, row.styles.gap) < 0.8 * before, "the row takes far less room than the outlined buttons did");
});

test("the Slot view says where its push landing waits in its repo's Landing Queue, and when it holds the Turn to rebase", async () => {
  const waiting = { landing: { method: "push", state: "waiting", at: "2026-11-16T01:00:00Z" } };
  hubAnswers({ record: waiting, more: { queues: { coordinator: { turn: { slot: "coordinator@other", since: "t", step: "landing", pid: 1, land: {} }, waiting: [{ slot: "coordinator@first", at: "t", land: {} }, { slot: "coordinator@herdr-mod", at: "t", land: {} }] } } } });
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  const text = textOf(view.render(theme));
  assert.ok(text.includes("Waiting 2nd"), text);
  assert.ok(text.includes("behind coordinator@other"));
  hubAnswers({ record: { landing: { method: "push", state: "rebase", at: "2026-11-16T01:00:00Z" } }, more: { queues: { coordinator: { turn: { slot: "coordinator@herdr-mod", since: "t", step: "rebase", pid: null, land: {} }, waiting: [] } } } });
  const cx2 = fakeCx();
  const rebase = new SlotView(null, cx2);
  await cx2.settle();
  assert.ok(textOf(rebase.render(theme)).includes("Your turn: rebase"));
});

test("the Slot view's landing always names the issue it landed for by its key, its commit or PR beside it", async () => {
  const shown = async (landing) => {
    hubAnswers({ record: { landing } });
    const cx = fakeCx();
    const view = new SlotView(null, cx);
    await cx.settle();
    const row = find(view.render(theme), "slot-landing-link");
    return { text: textOf(row) };
  };
  const pushed = await shown({ method: "push", state: "landed", commit: "1c8058d9", issue: "herdr-mod", at: "2026-12-07T15:47:09Z" });
  assert.ok(pushed.text.includes("coordinator#herdr-mod"), pushed.text);
  assert.ok(pushed.text.includes("1c8058d9"), pushed.text);
  assert.ok(pushed.text.indexOf("coordinator#herdr-mod") < pushed.text.indexOf("1c8058d9"), "the key leads, the commit after it");
  const pr = await shown({ method: "pr", state: "pr", url: "https://github.com/org/coordinator/pull/7", issue: "coordinator#herdr-mod", at: "2026-12-07T15:47:09Z" });
  for (const want of ["coordinator#herdr-mod", "org/coordinator/pull/7"]) assert.ok(pr.text.includes(want), want);
  const old = await shown({ method: "push", state: "landed", commit: "1c8058d9", at: "2026-12-07T15:47:09Z" });
  assert.ok(old.text.includes("1c8058d9"), "a landing kept with no issue still names its commit");
});

test("the Slot view's Landing row says a landing PR is behind its base, and PR open once it isn't", async () => {
  const pr = { landing: { method: "pr", state: "pr", url: "https://github.com/org/coordinator/pull/7", at: "2026-11-16T01:00:00Z" } };
  const shown = async (behind) => {
    hubAnswers({ record: pr, more: { landings: { "coordinator@herdr-mod": { url: "https://github.com/org/coordinator/pull/7", base: "main", repo: "coordinator", behind } } } });
    const cx = fakeCx();
    const view = new SlotView(null, cx);
    await cx.settle();
    return textOf(find(view.render(theme), "slot-landing-link"));
  };
  assert.match(await shown(true), /Behind main/);
  assert.match(await shown(false), /PR open/);
});

test("the Slot view of a slot on a machine that isn't the hub asks the hub for everything: its document, plan and messages", async () => {
  hubAnswers({
    issue: { slug: "herdr-mod", state: "held", slots: [], plans: [{ name: "Doc plan", target: "doc-plan", doc: true, by: "coordinator@herdr-mod", approved: null }] },
    messages: [{ at: "2026-11-12T00:00:00Z", from: { slot: "coordinator@herdr-mod" }, to: "user", message: "PR is up" }],
    agent: { machine: "box", address: "box/t2", status: "working" },
  });
  fake.machines = [...fake.machines, { name: "box", layout: "ready" }];
  fake.spaces = [{ ...SPACE, machine: "box" }];
  fake.agents = [{ ...AGENT, address: "box/t2" }];
  fake.terminals = [{ address: "box/t2", labels: LABELS }];
  const answer = fake.exec;
  const ran = [];
  const opened = [];
  fake.exec = async (cmd, args, opts) => {
    if (cmd === "open" || cmd === "xdg-open") return opened.push(args[0]), { code: 0, stdout: "", stderr: "" };
    const a = (args ?? []).join(" ");
    if (!a.includes("printenv")) ran.push([opts?.on ?? null, a]);
    return answer(cmd, args, opts);
  };
  delete fake.shared[NOTICES];
  const cx = fakeCx();
  const view = new SlotView(null, cx);
  await cx.settle();
  assert.ok(textOf(view.render(theme)).includes("coordinator @ box"));
  // Its document, opened from its issue's popup.
  const popup = issuePopup("herdr-mod", cx);
  find(popup.render(theme), "iv-plan-0").handlers.on_click(null, cx);
  await until(() => opened.length, "the document opened");
  await cx.settle();
  assert.equal(view.error, null);
  assert.deepEqual(opened, ["http://mini.hub.test/docs/coordinator%23herdr-mod/doc-plan/"]);
  const onHub = (what) => ran.some(([on, a]) => on === "mini" && a.includes("hub-run.js") && a.includes(what));
  for (const what of ["seen coordinator@herdr-mod"]) assert.ok(onHub(what), `${what}, through the hub's API`);
  assert.deepEqual(ran.filter(([on]) => on === "box"), [], "nothing runs coord on the slot's machine");
  fake.exec = answer;
});

test("a hub page newly asking for a pairing code pops up a notification once, never for an ask there when State came; its click gets a code from the hub and copies it", async () => {
  const calls = hubAnswers();
  const answer = fake.exec;
  fake.exec = async (cmd, args, opts) => ((args ?? []).join(" ").includes("hub pair") ? (calls.push((args ?? []).join(" ")), { code: 0, stdout: JSON.stringify({ code: "ABCD-2345", minutes: 10, url: "https://mini.ts.net/docs/" }), stderr: "" }) : answer(cmd, args, opts));
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), pairingAsked: "2026-11-16T01:00:00Z" };
  fake.hubEvents = [];
  delete fake.shared[NOTICES];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  await cx.settle();
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const step = () => followHub(() => view.shown.onState());
  await step();
  const asked = () => notes().filter((n) => n.title === "Pair a browser");
  assert.deepEqual(asked(), [], "nothing for an ask there when State came");
  hubEvent({ type: "pairing.asked", at: "2026-11-16T02:00:00Z" });
  await step();
  await step();
  assert.deepEqual(asked(), [{ title: "Pair a browser", body: "A hub page asks for a code. Click for one.", level: "info", action: { name: "coordinator.pair-browser" } }]);
  hubEvent({ type: "pairing.asked", at: "2026-11-16T02:01:00Z" });
  await step();
  await step();
  assert.equal(asked().length, 2, "every time a page asks");
  // The click, heard where Coordinator's buttons are.
  fake.props = { view: "issues-button" };
  const bcx = fakeCx();
  new Coordinator().init({}, bcx);
  await new Promise((r) => setTimeout(r, 0));
  fake.command("pair-browser");
  await until(() => bcx.clipboard, "the code on the clipboard");
  assert.equal(bcx.clipboard, "ABCD-2345");
  assert.deepEqual(notes().at(-1), { title: "Pair this browser", body: "ABCD-2345 is on the clipboard: paste it on the hub's page. It works once, for 10 minutes.", level: "info" });
  assert.ok(calls.some((c) => c.includes("hub pair")), "the code made by the hub, through its API");
  fake.exec = answer;
  fake.props = {};
});

test("every group the user made shows in the panel, empty or not: one with no slot and no issue has its heading, its + and its gear", async () => {
  await hubSlot({ groups: { coordinator: { name: "Coordinator", color: null, repos: [], lead: null, created: "2026-12-07T03:12:00Z", follower_requests: [] } } });
  fake.props = {};
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(find(tree, "gr-coordinator"), "its heading");
  assert.ok(textOf(find(tree, "gr-coordinator")).includes("Coordinator"));
  find(tree, "gr-new-coordinator").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "start", mode: "slot", group: "coordinator" }, "its + adds a slot");
  find(view.render(cx), "gr-settings-coordinator").handlers.on_click(null, cx);
  assert.equal(fake.overlays.at(-1).props.dialog, "group");
  await cx.settle();
});

test("groups are drawn in State's order, the default group first until moved; a heading dragged onto another's asks the hub to put it before that one", async (t) => {
  const g = (name) => ({ name, repos: [], lead: null, created: "t", follower_requests: [] });
  await hubSlot({ groups: { default: g("Default"), alpha: g("Alpha"), beta: g("Beta") }, groupOrder: ["beta", "default"], imported: ["groups", "default-group"] });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    calls.push(args.join(" "));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const view = new Coordinator();
  fake.props = {};
  const cx = fakeCx();
  view.init({}, cx);
  const order = (tree) => ["gr-beta", "gr-default", "gr-alpha"].map((id) => textOf(tree).indexOf(textOf(find(tree, id))));
  const at = order(view.render(cx));
  assert.ok(at[0] < at[1] && at[1] < at[2], "Beta, Default, then Alpha (not in the order, after)");
  find(view.render(cx), "gr-alpha").handlers.on_mouse_down_left();
  find(view.render(cx), "gr-beta").handlers.on_mouse_move(null, cx);
  find(view.render(cx), "gr-beta").handlers.on_mouse_up_left(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group order alpha beta")), "Alpha put before Beta");
  // A click on its own heading (pressed and released there) only folds it.
  find(view.render(cx), "gr-beta").handlers.on_mouse_down_left();
  find(view.render(cx), "gr-beta").handlers.on_mouse_up_left(null, cx);
  await cx.settle();
  assert.equal(calls.filter((c) => c.includes("group order")).length, 1);
});

test("a running slot moves into another group from the sidebar: dragged onto its heading, or from its row's right-click list or its Slot view's Move to group; it shows there with its agent still running", async (t) => {
  t.after(() => { fake.props = {}; });
  const SLOT = { machine: "mini", properties: [], badges: [] };
  const groups = {
    default: { name: "Default", repos: [], lead: null, created: "t", follower_requests: [] },
    "herdr-mod": { name: "Rebuild", repos: ["coordinator"], lead: "coordinator@herdr-mod", created: "t", follower_requests: [] },
    team: { name: "Team", color: "ansi4", repos: ["api"], lead: null, created: "t", follower_requests: [] },
  };
  await hubSlot({ groups, slots: { "coordinator@herdr-mod": SLOT, "api@team": SLOT }, imported: ["groups", "default-group"] });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const moved = () => calls.filter((c) => c.includes("group move coordinator@herdr-mod team"));
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  // Dragged: pressed on its row, over Team's heading (marked), released there.
  find(view.render(cx), ROW_ID).handlers.on_mouse_down_left();
  find(view.render(cx), "gr-team").handlers.on_mouse_move(null, cx);
  find(view.render(cx), "gr-team").handlers.on_mouse_up_left(null, cx);
  await cx.settle();
  assert.equal(moved().length, 1, "moved by the hub");
  // Dropped on its own group's heading, or released over a row: nothing.
  find(view.render(cx), ROW_ID).handlers.on_mouse_down_left();
  find(view.render(cx), "gr-herdr-mod").handlers.on_mouse_up_left(null, cx);
  find(view.render(cx), ROW_ID).handlers.on_mouse_down_left();
  find(view.render(cx), "co-list").handlers.on_mouse_up_left(null, cx);
  await cx.settle();
  assert.equal(calls.filter((c) => c.includes("group move")).length, 1, "only the drop on another group moves it");
  // As the hub moved it: under Team now, its agent still running, Rebuild led by no one.
  fake.hubState = { ...fake.hubState, seq: (hubSeq += 1000), groups: { ...groups, "herdr-mod": { ...groups["herdr-mod"], lead: null } }, slots: { ...fake.hubState.slots, "coordinator@herdr-mod": { ...SLOT, group: "team" } } };
  const { followHub } = await import(join(MOD, "hub-state.js"));
  await followHub(() => {});
  const list = find(view.render(cx), "co-list").kids.map((k) => k._id);
  assert.ok(list.indexOf(ROW_ID) > list.indexOf("gr-team"), "under Team");
  assert.ok(list.includes("gr-herdr-mod") && list.indexOf("gr-herdr-mod") < list.indexOf("gr-team"), "Rebuild still listed above it, empty");
  const row = find(view.render(cx), ROW_ID);
  assert.equal(row.kids.at(-1).kids[0].path, "mods/workspace-chrome/spinner.svg", "its agent still working");
  assert.ok(!find(view.render(cx), `crown-${ROW_ID}`), "it leads nothing now");
  // Its row's right click: the groups to move it into, Team marked as where it is.
  find(view.render(cx), ROW_ID).handlers.on_mouse_down_right();
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "move-group", slot: "coordinator@herdr-mod" });
  fake.props = { dialog: "move-group", slot: "coordinator@herdr-mod", overlay: "ov1" };
  fake.closed = [];
  const menu = new Coordinator();
  menu.init({}, cx);
  const rows = () => find(menu.render(cx), "mg-list").kids;
  assert.deepEqual(rows().map((r) => r._id), ["mg-default", "mg-herdr-mod", "mg-team"]);
  assert.ok(textOf(find(menu.render(cx), "mg-team")).includes("now in it"));
  find(menu.render(cx), "mg-herdr-mod").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(fake.closed, ["ov1"]);
  assert.ok(calls.some((c) => c.includes("group move coordinator@herdr-mod herdr-mod")), "moved back from the list");
  // Its Slot view's Move to group opens the same list.
  fake.props = {};
  fake.focused = { space: "sp1" };
  const { SlotView } = await import(join(MOD, "slot-view.js"));
  const slotView = new SlotView(null, cx);
  const tree = slotView.render(theme);
  assert.ok(textOf(find(tree, "slot-group")).includes("Team"), "its group as it is now");
  find(tree, "slot-move-group").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "move-group", slot: "coordinator@herdr-mod" });
  await cx.settle();
});

test("Repos is an icon alone in the sidebar's header, beside its gear, opening its view; no Issues anywhere; the tab bar has neither", async () => {
  await hubSlot();
  fake.shared.layout = "coordinator";
  fake.props = {};
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const header = view.render(cx).kids[0].kids[1];
  const ids = header.kids.map((k) => k._id);
  assert.deepEqual(ids.slice(-4), ["co-repos", "co-runbooks", "co-scripts", "co-settings"], "beside the gear, then the Features' (Runbooks, Scripts)");
  assert.ok(!find(header, "co-issues"), "no Issues icon: an issue's details are a popup");
  for (const [id, title] of [["co-repos", "Repos"]]) {
    const b = find(header, id);
    assert.equal(textOf(b).trim(), "", `${title} has no label`);
    assert.equal(b.tooltip, title, `${title} is its tooltip`);
    fake.runs = [];
    b.handlers.on_click(null, cx);
    assert.ok(fake.runs.some(([n, a]) => n === "layout.select" && a.child === id.slice(3)), `${title} opens its view`);
    assert.ok(fake.runs.some(([n, a]) => n === "layout.show" && a.id === "panel"));
  }
  await cx.settle();
  fake.props = { view: "issues-button" };
  const bar = new Coordinator();
  const barCx = fakeCx();
  bar.init({}, barCx);
  const buttons = bar.render(barCx);
  assert.ok(!find(buttons, "panel-issues") && !find(buttons, "panel-repos"), "neither in the tab bar");
  assert.ok(find(buttons, "panel-machines"));
  fake.props = {};
  delete fake.shared.layout;
});

test("the Slot view says when nothing selected is a slot", () => {
  fake.spaces = [{ ...SPACE, folder: "/Users/u/Development/repos/org/x" }];
  assert.match(textOf(new SlotView(null, fakeCx()).render(theme)), /Select a slot in the sidebar/);
});

test("a slot of the repo Mod sync syncs from presets Mod sync's machine, as the hub has it, and a warning shows while another is picked: in an issue's popup, the issue dialog and the +", async (t) => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  const kept = { spaces: fake.spaces, agents: fake.agents, props: fake.props, coordCurrent: fake.coordCurrent };
  const checks = fake.shared["coordinator.checks"];
  t.after(() => {
    Object.assign(fake, { ...kept, exec: null });
    fake.shared["coordinator.checks"] = checks;
  });
  const fresh = (slug, repo) => ({ slug, title: slug, state: "open", leash: "free", repos: [repo], slots: [{ repo, slot: `${repo}@${slug}`, status: "not started" }], body: "" });
  // Mod sync syncs from mini, out of the checkout of org/coordinator there, as the user's app told the hub.
  const MOD_SYNC = { machine: "mini", folder: "~/Development/repos/org/coordinator/app/mods" };
  useIssues([fresh("t8", "coordinator"), fresh("t9", "web")], {}, { hub: { machines: ["mini", "laptop"], last_machine: "laptop", development: "~/Development", mod_sync: MOD_SYNC }, repos: ["org/coordinator", "org/web"] });
  await stepHub();
  fake.shared["coordinator.checks"] = { mini: { problems: [], at: Date.now() }, laptop: { problems: [], at: Date.now() } };
  fake.coordCurrent = [...(kept.coordCurrent ?? []), "mini", "laptop"];
  fake.spaces = [];
  fake.agents = [];
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (args.includes("doc")) return { code: 0, stdout: "[]", stderr: "" };
    if (a.includes(" issue start ")) return { code: 0, stdout: JSON.stringify({ said: "started" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const WARN = "Mod sync syncs coordinator from mini: started on laptop, its work won't reach your Herdr.";

  // The issue's popup: coordinator presets mini, not the last pick; laptop picked shows the warning, and Start still starts there.
  const cx = fakeCx();
  const view = issuePopup(null, cx);
  await cx.settle();
  view.slug = "t8";
  let tree = view.render(theme);
  assert.ok(find(tree, "iv-on-mini") && !textOf(tree).includes(WARN));
  find(tree, "iv-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((a) => a.includes("issue start coordinator#t8 --on mini")), view.error?.message ?? calls.join("\n"));
  find(view.render(theme), "iv-on-laptop").handlers.on_click(null, cx);
  tree = view.render(theme);
  assert.ok(textOf(tree).includes(WARN), "warned before starting it elsewhere");
  find(tree, "iv-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((a) => a.includes("issue start coordinator#t8 --on laptop")), "Start still works: the hub starts it there, warning");
  find(view.render(theme), "iv-on-mini").handlers.on_click(null, cx);
  assert.ok(!textOf(view.render(theme)).includes(WARN), "back on mini: no warning");
  // Another repo: the last pick, no warning.
  view.on = null;
  view.repo = "web";
  view.slug = "t9";
  tree = view.render(theme);
  assert.ok(!textOf(tree).includes("Mod sync syncs"));
  find(tree, "iv-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((a) => a.includes("issue start web#t9 --on laptop")), calls.join("\n"));

  // The issue dialog: the preset follows the repos checked.
  fake.props = { dialog: "issue", repos: ["coordinator"] };
  const dialog = new IssueDialog(null, fakeCx());
  assert.equal(dialog.machineOn(), "mini");
  assert.ok(!textOf(dialog.render(theme)).includes(WARN));
  find(dialog.render(theme), "is-on-laptop").handlers.on_click(null, fakeCx());
  assert.ok(textOf(dialog.render(theme)).includes(WARN));
  fake.props = { dialog: "issue", repos: ["web"] };
  assert.equal(new IssueDialog(null, fakeCx()).machineOn(), "laptop");

  // The +: picking coordinator moves the preset to mini; laptop picked warns.
  fake.props = { dialog: "start", mode: "start", repo: null };
  const plus = new StartDialog(null, fakeCx());
  assert.equal(plus.machineOn(), "laptop", "no repo yet: the last pick");
  plus.filter.set_value("coord");
  find(plus.render(theme), "sd-r-org/coordinator").handlers.on_click(null, fakeCx());
  assert.equal(plus.machineOn(), "mini");
  assert.ok(!textOf(plus.render(theme)).includes(WARN));
  find(plus.render(theme), "sd-on-laptop").handlers.on_click(null, fakeCx());
  assert.ok(textOf(plus.render(theme)).includes(WARN));

  // Mod sync's machine doesn't run agents: with one machine nothing is asked, and the warning still shows.
  useIssues([], {}, { hub: { machines: ["laptop"], mod_sync: MOD_SYNC }, repos: ["org/coordinator", "org/web"] });
  await stepHub();
  fake.props = { dialog: "start", mode: "start", repo: "org/coordinator" };
  const one = textOf(new StartDialog(null, fakeCx()).render(theme));
  assert.ok(!one.includes("Runs on") && one.includes(WARN), one);
});

test("Settings, Hub probes the machines for the hub as it opens only while no hub is reached; nothing is probed on a timer", async () => {
  const kept = fake.shared["coordinator.settings"];
  const probes = [];
  fake.exec = async (_cmd, args, opts) => {
    if (args.join(" ").includes("hub settings")) probes.push(opts?.on ?? null);
    return { code: 9, stdout: "", stderr: "" };
  };
  try {
    fake.props = { dialog: "settings" };
    const cx = fakeCx();
    new SettingsDialog(null, cx);
    await cx.settle();
    assert.deepEqual(probes, [], "the hub reached: nothing probed");
    fake.shared["coordinator.settings"] = { ...kept, seen: { ...HUB, online: false } };
    new SettingsDialog(null, cx);
    await cx.settle();
    assert.ok(probes.length > 0, "out of reach: probed again as Settings, Hub opens");
    const once = probes.length;
    cx.tick();
    await cx.settle();
    assert.equal(probes.length, once, "never again on a timer");
  } finally {
    fake.shared["coordinator.settings"] = kept;
    fake.exec = null;
  }
});

test("Settings, Mod sync: when a mod was last updated here, and Sync now says whether it pulled anything", async () => {
  const { syncer, STATUS } = await import(join(MOD, "sync.js"));
  const kept = { settings: fake.shared["coordinator.settings"], status: fake.shared[STATUS], tick: syncer.tick };
  const at = new Date(2026, 10, 15, 11, 11, 25).getTime();
  fake.shared["coordinator.settings"] = { ...kept.settings, sync: { machine: "mini", folder: "~/app/mods" } };
  fake.shared[STATUS] = { from: "mini:~/app/mods", at, error: null, mods: { coordinator: at } };
  let pulls = false;
  syncer.tick = async () => {
    if (pulls) fake.shared[STATUS] = { ...fake.shared[STATUS], at: at + 60000 };
    return fake.shared[STATUS];
  };
  try {
    fake.props = { dialog: "settings" };
    const cx = fakeCx();
    const dialog = new SettingsDialog(null, cx);
    dialog.section = "sync";
    assert.ok(textOf(dialog.render(theme)).includes("Updated 11:11:25"), "when a new version last came, not when it last checked");
    find(dialog.render(theme), "st-sync-now").handlers.on_click(null, cx);
    await cx.settle();
    assert.ok(textOf(dialog.render(theme)).includes("Already current."), "nothing new: said so");
    pulls = true;
    find(dialog.render(theme), "st-sync-now").handlers.on_click(null, cx);
    await cx.settle();
    const text = textOf(dialog.render(theme));
    assert.ok(text.includes("Updated.") && text.includes("Updated 11:12:25"), text);
  } finally {
    fake.shared["coordinator.settings"] = kept.settings;
    fake.shared[STATUS] = kept.status;
    syncer.tick = kept.tick;
  }
});

test("Mod sync tells the hub where it syncs from: as the machine or folder is saved, and as the hub is kept, only when the hub has it otherwise", async (t) => {
  const { tellModSync } = await import(join(MOD, "upkeep.js"));
  const kept = { settings: fake.shared["coordinator.settings"], machines: fake.machines, props: fake.props };
  t.after(() => Object.assign(fake, { machines: kept.machines, props: kept.props, exec: null }) && (fake.shared["coordinator.settings"] = kept.settings));
  const sets = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("hub settings --set")) sets.push(JSON.parse(args[args.indexOf("--set") + 1]));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.machines = [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }];
  await hubWith({ hub: { machines: ["mini"] } });
  fake.shared["coordinator.settings"] = { ...kept.settings, sync: { machine: null, folder: "~/Development/repos/org/coordinator/app/mods" } };
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  dialog.section = "sync";
  find(dialog.render(theme), "st-sm-box").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(sets.at(-1), { mod_sync: { machine: "box", folder: "~/Development/repos/org/coordinator/app/mods" } }, "picked: told");
  // The hub has it so: the hub's upkeep tells it nothing.
  await hubWith({ hub: { machines: ["mini"], mod_sync: { machine: "box", folder: "~/Development/repos/org/coordinator/app/mods" } } });
  const n = sets.length;
  await tellModSync();
  assert.equal(sets.length, n, "the same on the hub: nothing written");
  // Mod sync off here: the hub is told it's gone.
  fake.shared["coordinator.settings"] = { ...kept.settings, sync: { machine: null, folder: "" } };
  await tellModSync();
  assert.deepEqual(sets.at(-1), { mod_sync: null });
});

test("Settings, Hub: Rest after and Wake-up limit show the hub's, its defaults when unset, and save a whole number as typed, leaving the rest to the hub", async (t) => {
  const kept = { props: fake.props };
  t.after(() => Object.assign(fake, { props: kept.props, exec: null }));
  const sets = [];
  fake.exec = async (_cmd, args) => {
    if (args.join(" ").includes("hub settings --set")) sets.push(JSON.parse(args[args.indexOf("--set") + 1]));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  await hubWith({ hub: { machines: ["mini"], wake_limit: 5 } });
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  const text = textOf(dialog.render(theme));
  for (const want of ["Rest after", "Wake-up limit"]) assert.ok(text.includes(want), want);
  const { hub: chosen } = await import(join(MOD, "store.js"));
  const field = (name) => dialog.hub.limits[`${name}-${chosen().machine ?? ""}`];
  assert.deepEqual([field("rest_after").value(), field("wake_limit").value()], ["55", "5"], "the default, and the hub's own");
  field("rest_after").set_value("30");
  field("rest_after")._on.blur(null, cx);
  await cx.settle();
  assert.deepEqual(sets.at(-1), { rest_after: 30 });
  field("wake_limit").set_value("lots");
  field("wake_limit")._on.submit(null, cx);
  await cx.settle();
  assert.deepEqual(sets.at(-1), { wake_limit: "lots" }, "for the hub to refuse, saying why");
  const n = sets.length;
  field("wake_limit").set_value("5");
  field("wake_limit")._on.blur(null, cx);
  await cx.settle();
  assert.equal(sets.length, n, "unchanged: nothing sent");
});

test("Settings says under its own row why a change was refused, until it's put right, and that one was saved", async (t) => {
  const kept = { props: fake.props, settings: fake.shared["coordinator.settings"] };
  t.after(() => Object.assign(fake, { props: kept.props, exec: null }) && (fake.shared["coordinator.settings"] = kept.settings));
  const refused = { rest_after: "rest_after is whole minutes, 0 or more (0 turns it off).", wake_limit: "wake_limit is a whole number, 0 or more (0 turns it off).", development: "That folder can't be used." };
  const good = { rest_after: 30, wake_limit: 4, development: "~/Code" };
  fake.exec = async (_cmd, args) => {
    const change = args.join(" ").includes("hub settings --set") ? JSON.parse(args[args.indexOf("--set") + 1]) : {};
    const [name] = Object.keys(change);
    return name in refused && change[name] !== good[name] ? { code: 2, stdout: "", stderr: `${refused[name]}\n` } : { code: 0, stdout: "{}", stderr: "" };
  };
  await hubWith({ hub: { machines: ["mini"] } });
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  const { hub: chosen } = await import(join(MOD, "store.js"));
  const k = chosen().machine ?? "";
  const text = () => textOf(dialog.render(theme));
  // Each field with the row after its own, so a note is seen to be under it and nowhere else.
  for (const [name, field, bad, next] of [["development", dialog.hub.devs[k], "/nowhere", "Throttle"], ["rest_after", dialog.hub.limits[`rest_after-${k}`], "abc", "Wake-up limit"], ["wake_limit", dialog.hub.limits[`wake_limit-${k}`], "lots", "GitHub settings"]]) {
    const before = field.value();
    const typed = async (value) => {
      field.set_value(value);
      field._on.blur(null, cx);
      await cx.settle();
    };
    await typed(bad);
    assert.equal(text().split(refused[name]).length, 2, `${name}: the hub's reason, once`);
    assert.ok(text().indexOf(refused[name]) < text().lastIndexOf(next), `${name}: under its own row`);
    await typed(before);
    assert.ok(!text().includes(refused[name]), `${name}: put back to what the hub has, the refusal goes`);
    await typed(bad);
    await typed(String(good[name]));
    assert.ok(!text().includes(refused[name]) && text().includes("Saved."), `${name}: saved`);
  }
  // Pair a browser with the hub's API not to be had.
  const { api, ...noApi } = fake.shared["coordinator.settings"];
  fake.shared["coordinator.settings"] = noApi;
  fake.exec = async () => ({ code: 1, stdout: "", stderr: "no hub API here\n" });
  const pairing = new SettingsDialog(null, cx);
  find(pairing.render(theme), "st-pair-hub-mini").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(pairing.hub.notes.pair?.ok, false);
  assert.ok(textOf(pairing.render(theme)).includes(pairing.hub.notes.pair.message), "why no page opened");
});

test("Settings, Sidebar: a list's switch that couldn't be kept says why under it", async (t) => {
  const kept = { props: fake.props, appHome: fake.appHome };
  t.after(() => Object.assign(fake, kept));
  // A file where the settings' folder goes: nothing can be written there.
  fake.appHome = join(scratch(t), "a-file");
  writeFileSync(fake.appHome, "");
  fake.props = { dialog: "settings", section: "sidebar" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  for (const list of ["st-spaces", "st-agents"]) {
    find(dialog.render(theme), list).handlers.on_click(null, cx);
    await cx.settle();
  }
  assert.equal(textOf(dialog.render(theme)).split("ENOTDIR").length, 3, "one under each");
});

test("Settings opens on the Hub: one choice of machine, its settings, then every other machine with its switch", async () => {
  await hubWith({ github: { accounts: [{ login: "someone", fp: "a", active: true }], orgs: {} } });
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const tree = new SettingsDialog(null, cx).render(theme);
  const text = textOf(tree);
  for (const want of ["Coordinator", "Hub", "Sidebar", "Mod sync", "mini", "Development folder", "Signed in: someone.", "Machines"]) assert.ok(text.includes(want), want);
  // Which machine is the hub is a big decision: the hub is named, and the choice shown only after Change hub.
  assert.ok(!find(tree, "st-hub-mini") && !find(tree, "st-hub-"), "no choice of hub until Change hub");
  const changing = new SettingsDialog(null, cx);
  find(changing.render(theme), "st-hub-change").handlers.on_click(null, cx);
  const choosing = changing.render(theme);
  assert.ok(find(choosing, "st-hub-mini") && find(choosing, "st-hub-") && textOf(choosing).includes("localhost") && !textOf(choosing).includes("this computer"), "every machine is a choice for the hub, this computer as localhost");
  find(choosing, "st-hub-keep").handlers.on_click(null, cx);
  assert.ok(!find(changing.render(theme), "st-hub-") && find(changing.render(theme), "st-hub-change"), "Keep it hides the choice again");
  assert.ok(!find(tree, "st-h-hub-mini"), "no switch per machine for being a hub");
  // Pairing a browser for the hub's pages: the hub's page opened, which asks; no code made here.
  assert.ok(text.includes("Pair your browser once to read plans and documents on the hub: its page asks, and a notification offers a code."));
  const opened = [];
  const ran = [];
  const was = fake.exec;
  fake.exec = async (cmd, args) => {
    if (cmd === "open" || cmd === "xdg-open") return opened.push(args[0]), { code: 0, stdout: "", stderr: "" };
    ran.push((args ?? []).join(" "));
    return was(cmd, args);
  };
  const pairing = new SettingsDialog(null, cx);
  find(pairing.render(theme), "st-pair-hub-mini").handlers.on_click(null, cx);
  await cx.settle();
  fake.exec = was;
  assert.deepEqual(opened, ["http://mini.hub.test/docs/"]);
  assert.ok(!ran.some((a) => a.includes("hub pair")), "no code made by opening the page");

  const seen = fake.shared["coordinator.settings"].seen;
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen: { ...seen, machines: ["box", "far"] } };
  fake.shared["coordinator.machines"] = { at: 1, error: null, machines: { box: { name: "box", added: true, changed: [] }, far: { error: "ssh: connect refused" } } };
  const saved = fake.machines;
  fake.machines = [...saved, { name: "box", layout: "ready" }, { name: "far", layout: "ready" }, { name: "media", layout: "ready" }];
  try {
    const under = new SettingsDialog(null, fakeCx()).render(theme);
    for (const want of ["Ready.", "ssh: connect refused", "Not used."]) assert.ok(textOf(under).includes(want), want);
    assert.ok(find(under, "st-m-media") && find(under, "st-m-box"), "each machine has its switch");
    assert.ok(find(under, "st-m-mini"), "the hub's own computer too, like any other: being the hub has nothing to do with running agents");
    // This computer, localhost, is listed with the hub elsewhere, but can't be switched on: nothing reaches into it.
    const local = find(under, "st-m-localhost");
    assert.ok(local, "localhost has its own row and switch");
    assert.ok(!local.handlers?.on_click, "its switch can't be flipped while the hub is elsewhere");
    assert.ok(textOf(under).includes("Runs agents only while it's the hub."), "saying why");
  } finally {
    fake.machines = saved;
    fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen };
    delete fake.shared["coordinator.machines"];
  }
});

test("localhost: listed in Settings, Hub, Machines with its own switch while it's the hub, named in State by its Tailscale name and shown as localhost everywhere", async (t) => {
  const { machineLabel } = await import(join(MOD, "machine.js"));
  const { tellModSync } = await import(join(MOD, "upkeep.js"));
  const kept = { settings: fake.shared["coordinator.settings"], machines: fake.machines, props: fake.props };
  t.after(async () => {
    Object.assign(fake, { machines: kept.machines, props: kept.props, exec: null });
    fake.shared["coordinator.settings"] = kept.settings;
    await hubWith({});
  });
  const sets = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("hub settings --set")) sets.push(JSON.parse(args[args.indexOf("--set") + 1]));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.machines = [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }];
  // The hub is this computer, its API at its Tailscale name (here local.hub.test, so it's named local).
  fake.shared["coordinator.settings"] = { ...kept.settings, hub: "", seen: { machine: null, development: "~/Development", online: true }, api: { "": API("local") } };
  await hubWith({ hub: { self: "local", machines: [] } });
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  let tree = new SettingsDialog(null, cx).render(theme);
  const row = find(tree, "st-m-localhost");
  assert.ok(row?.handlers?.on_click, "localhost has its own switch, and it works while it's the hub");
  assert.ok(!textOf(tree).includes("this computer"), "no machine is called this computer");
  row.handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(sets.some((x) => JSON.stringify(x.machines) === JSON.stringify(["local"]) && x.self === "local"), `switched on by its name in State: ${JSON.stringify(sets)}`);

  // Switched on: ready, shown as localhost wherever State names it, and Mod sync here is on it.
  await hubWith({ hub: { self: "local", machines: ["local"] } });
  const here = { ...kept.settings, hub: "", seen: { machine: null, development: "~/Development", online: true, machines: ["local"] }, api: { "": API("local") } };
  fake.shared["coordinator.settings"] = here;
  tree = new SettingsDialog(null, cx).render(theme);
  assert.ok(textOf(tree).includes("Ready."), "ready as the hub's own computer");
  assert.equal(machineLabel("local"), "localhost");
  assert.equal(machineLabel(null), "localhost");
  assert.equal(machineLabel("box"), "box");
  fake.shared["coordinator.settings"] = { ...here, sync: { machine: null, folder: "~/Development/repos/org/coordinator/app/mods" } };
  await tellModSync();
  assert.deepEqual(sets.at(-1), { mod_sync: { machine: "local", folder: "~/Development/repos/org/coordinator/app/mods" } }, "Mod sync here is on localhost while it's the hub");
});

test("Settings, Hub: picking a machine changes nothing until its prompt is answered; moving asks to shut the old hub down or leave it running", async (t) => {
  fake.props = { dialog: "settings" };
  const kept = { settings: fake.shared["coordinator.settings"], appHome: fake.appHome };
  t.after(() => Object.assign(fake, { appHome: kept.appHome, exec: null }) && (fake.shared["coordinator.settings"] = kept.settings));
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  // This computer's API, as it answers once it's the hub.
  fake.shared["coordinator.settings"] = { ...kept.settings, api: { ...kept.settings.api, "": API("local") } };
  const current = fake.coordCurrent;
  fake.coordCurrent = [...current, null];
  t.after(() => { fake.coordCurrent = current; });
  const calls = [];
  fake.exec = async (cmd, args, opts) => {
    // What was run (the stand-in API's runner, hub-run.js, left out: it's in every call to the hub).
    const a = [cmd, ...(args ?? [])].filter((x) => !String(x).endsWith("hub-run.js")).join(" ");
    calls.push([opts?.on ?? null, a]);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("hub settings")) return { code: 0, stdout: "{}", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const cx = fakeCx();
  const view = new SettingsDialog(null, cx);
  find(view.render(theme), "st-hub-change").handlers.on_click(null, cx);
  find(view.render(theme), "st-hub-").handlers.on_click(null, cx);
  await cx.settle();
  let text = textOf(view.render(theme));
  assert.ok(text.includes("Move the hub to localhost?"), "a prompt, not a switch");
  assert.ok(text.includes("Shut down mini") && text.includes("Leave it running") && text.includes("Cancel"));
  assert.ok(!calls.some(([, a]) => a.includes("hub")), "nothing changed yet");
  find(view.render(theme), "st-hub-cancel").handlers.on_click(null, cx);
  assert.ok(!textOf(view.render(theme)).includes("Move the hub"), "Cancel leaves it as it was");

  find(view.render(theme), "st-hub-").handlers.on_click(null, cx);
  find(view.render(theme), "st-hub-move").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some(([on, a]) => on === "mini" && a.includes("hc rm coordinator")), "the old hub's server stopped");
  assert.ok(calls.some(([on, a]) => on === "mini" && a.includes(".off-")), "its folder switched off, kept");
  assert.ok(calls.some(([on, a]) => on === null && a.includes("mkdir -p")), "this computer made the hub");
  const made = calls.findIndex(([on, a]) => on === null && a.includes("mkdir -p"));
  const set = calls.findIndex(([on, a]) => on === null && a.includes("hub settings --set") && a.includes("development"));
  assert.ok(set > made, "its development folder written to it once it's the hub, through its API");
  assert.ok(!find(view.render(theme), "st-hub-") && find(view.render(theme), "st-hub-change"), "once moved, the choice is hidden again");
  assert.equal(JSON.parse(readFileSync(join(fake.appHome, "coordinator/settings.json"), "utf8")).hub, "", "the chosen hub kept on this computer");
  fake.exec = null;
});

test("a machine with agents still running can't be switched off, naming them", async () => {
  fake.props = { dialog: "settings" };
  const kept = { settings: fake.shared["coordinator.settings"], machines: fake.machines, spaces: fake.spaces, agents: fake.agents };
  fake.shared["coordinator.settings"] = { ...kept.settings, seen: { ...kept.settings.seen, machines: ["box"] } };
  fake.machines = [...kept.machines, { name: "box", layout: "ready" }];
  fake.spaces = [{ id: "sb", name: "demo", machine: "box", folder: "/home/u/.herdr/worktrees/demo/t1", tabs: [] }];
  fake.agents = [{ address: "box/t4", space: "sb", pane: "p9", status: "working" }];
  // The hub finds demo@t1's agent running on box.
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes(" machine tied box")) return { code: 0, stdout: JSON.stringify({ live: ["demo@t1"], unreachable: [], slots: [], worktrees: [] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  try {
    const cx = fakeCx();
    const dialog = new SettingsDialog(null, cx);
    find(dialog.render(theme), "st-m-box").handlers.on_click(null, cx);
    await cx.settle();
    assert.match(dialog.hub.notes.machines?.message ?? "", /box still has agents running: demo@t1\. Stop them first\./);
  } finally {
    Object.assign(fake, { machines: kept.machines, spaces: kept.spaces, agents: kept.agents, exec: null });
    fake.shared["coordinator.settings"] = kept.settings;
  }
});

test("switching a machine off reads what's there first: its slots' and other worktrees, each with what it would lose, removed (branches kept) or left as the user decides; nothing there, it goes at once", async (t) => {
  fake.props = { dialog: "settings" };
  const kept = { settings: fake.shared["coordinator.settings"], machines: fake.machines, spaces: fake.spaces, agents: fake.agents };
  t.after(() => {
    Object.assign(fake, { machines: kept.machines, spaces: kept.spaces, agents: kept.agents, exec: null });
    fake.shared["coordinator.settings"] = kept.settings;
  });
  fake.machines = [...kept.machines, { name: "box", layout: "ready" }];
  fake.agents = [];
  // What the hub finds tied to box: its slot's worktree and another of the hub's repos' worktrees, each with what
  // it would lose (unless the test says box is out of reach, or holds nothing).
  const SLOT = { slot: "demo@t1", machine: "box", path: "~/.herdr/worktrees/demo/t1", state: { path: "/u/.herdr/worktrees/demo/t1", dirty: 2, unpushed: 1, main: "/u/Development/repos/org/demo" } };
  const LOOSE = { machine: "box", repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike", state: { path: "/u/elsewhere/spike", dirty: 0, unpushed: 0, main: "/u/Development/repos/org/demo" } };
  let there = "found";
  const calls = [];
  const use = async (slots) => {
    // As the hub was before each switch (the last one's reload read the stand-in hub's settings).
    fake.shared["coordinator.settings"] = { ...kept.settings, seen: { ...kept.settings.seen, machines: ["box"] } };
    await hubWith({ repos: ["org/demo"], hub: { machines: ["box"] }, slots });
    fake.spaces = [{ id: "sb", name: "demo", machine: "box", folder: "/u/.herdr/worktrees/demo/t1", tabs: [] }];
    fake.runs = [];
    calls.length = 0;
    fake.exec = async (_cmd, args, opts) => {
      const a = args.join(" ");
      calls.push([opts?.on ?? null, a, args]);
      if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
      if (a.includes(" machine tied box")) {
        const found = there === "found" ? { live: [], unreachable: [], slots: Object.keys(slots).length ? [SLOT] : [], worktrees: [LOOSE] } : there === "none" ? { live: [], unreachable: [], slots: [], worktrees: [] } : { live: [], unreachable: ["box"], slots: [], worktrees: [] };
        return { code: 0, stdout: JSON.stringify(found), stderr: "" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };
  };
  // The hub asked to remove box, as decided: { decided (what it was shown), remove (its worktrees too) }, or null.
  const machineRm = () => {
    const c = calls.find(([, a]) => a.includes(" machine rm box"));
    if (!c) return null;
    const args = c[2];
    return { decided: JSON.parse(args[args.indexOf("--decided") + 1]), remove: args.includes("--remove-worktrees") };
  };
  const switchOff = async () => {
    const cx = fakeCx();
    const dialog = new SettingsDialog(null, cx);
    find(dialog.render(theme), "st-m-box").handlers.on_click(null, cx);
    await cx.settle();
    return [dialog, cx];
  };

  await use({ "demo@t1": { machine: "box" } });
  let [dialog, cx] = await switchOff();
  const text = textOf(dialog.render(theme));
  for (const want of ["Switch box off?", "demo@t1 on box: 2 uncommitted files, 1 commit on no remote", "demo spike on box (not a slot): nothing unsaved", "each branch stays in its repo on box"]) assert.ok(text.includes(want), want);
  assert.ok(!machineRm(), "nothing changed before the user decides");
  find(dialog.render(theme), "st-off-leave").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(machineRm()?.remove, false, "Leave them there: the hub removes it, no worktree touched");
  assert.ok(!fake.runs.some(([n]) => n === "space.close"), "its slot's space is the hub's to close");

  await use({ "demo@t1": { machine: "box" } });
  [dialog, cx] = await switchOff();
  find(dialog.render(theme), "st-off-remove").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(machineRm(), { decided: { live: [], unreachable: [], slots: [SLOT], worktrees: [LOOSE] }, remove: true }, "both worktrees removed by the hub, over what was shown");

  there = "none";
  await use({});
  [dialog, cx] = await switchOff();
  assert.ok(machineRm() && !textOf(dialog.render(theme)).includes("Switch box off?"), "nothing there: it goes at once");

  there = "away";
  await use({ "demo@t1": { machine: "box" } });
  [dialog, cx] = await switchOff();
  assert.ok(textOf(dialog.render(theme)).includes("box is out of reach, so what's on it can't be read") && !machineRm());
  find(dialog.render(theme), "st-off-go").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(machineRm()?.remove, false, "out of reach: removed, its worktrees left there");
});

test("taking a repo off the hub's list reads first what it would take: its issues, history and worktrees on every machine, removed or left as the user decides", async (t) => {
  const { RepoDialog } = await import(join(MOD, "repo-dialog.js"));
  const kept = { settings: fake.shared["coordinator.settings"], spaces: fake.spaces, agents: fake.agents };
  t.after(() => {
    Object.assign(fake, { spaces: kept.spaces, agents: kept.agents, exec: null });
    fake.shared["coordinator.settings"] = kept.settings;
  });
  fake.shared["coordinator.settings"] = { ...kept.settings, seen: { ...kept.settings.seen, machines: ["box"] } };
  useIssues([{ slug: "t1", title: "One", repos: ["demo", "api"] }], {}, { repos: ["org/demo", "org/api"], hub: { machines: ["box"] }, slots: { "demo@t1": { machine: "box" }, "api@t1": { machine: "box" } }, changes: { demo: [{ n: 1, at: "2026-11-12T00:00:00Z", slot: "demo@a", title: "A" }, { n: 2, at: "2026-11-13T00:00:00Z", slot: "demo@b", title: "B" }] } });
  await stepHub();
  fake.spaces = [];
  fake.agents = [];
  const calls = [];
  // What the hub finds tied to demo: its slot's worktree and another of its worktrees, on box.
  const TIED = { live: [], unreachable: [], slots: [{ slot: "demo@t1", machine: "box", path: "~/.herdr/worktrees/demo/t1", state: { path: "/u/.herdr/worktrees/demo/t1", dirty: 1, unpushed: 0, main: "/u/Development/repos/org/demo" } }],
    worktrees: [{ machine: "box", repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike", state: { path: "/u/elsewhere/spike", dirty: 0, unpushed: 0, main: "/u/Development/repos/org/demo" } }] };
  fake.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push([opts?.on ?? null, a, args]);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes(" repos tied demo")) return { code: 0, stdout: JSON.stringify(TIED), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.props = { dialog: "repo", repo: "org/demo", overlay: "ov-repo" };
  const cx = fakeCx();
  const dialog = new RepoDialog(null, cx);
  find(dialog.render(theme), "rd-remove").handlers.on_click(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["Take demo off the hub's list?", "Its issue goes with it: t1.", "Its 2 landed changes go from Coordinator's history", "demo@t1 on box: 1 uncommitted file", "demo spike on box (not a slot): nothing unsaved"]) assert.ok(text.includes(want), want);
  find(dialog.render(theme), "rd-remove-all").handlers.on_click(null, cx);
  await cx.settle();
  const rm = calls.find(([, a]) => a.includes(" repos rm org/demo"));
  assert.ok(rm && rm[2].includes("--remove-worktrees"), "the hub takes it off the list and removes its worktrees");
  assert.deepEqual(JSON.parse(rm[2][rm[2].indexOf("--decided") + 1]), TIED, "over what was shown");
});

test("Settings, Hub: a machine still running a hub that isn't the chosen one is shown, with Shut down", () => {
  fake.props = { dialog: "settings" };
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], running: ["old"] };
  const tree = new SettingsDialog(null, fakeCx()).render(theme);
  assert.ok(textOf(tree).includes("Still running a hub, apart from Coordinator."));
  assert.ok(find(tree, "st-hub-down-old"));
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], running: [] };
});

test("Settings, GitHub: the hub's accounts, the sign-in's code, and Sign out; nothing to send anywhere", async () => {
  fake.props = { dialog: "settings", section: "github" };
  fake.shared["coordinator.settings"] = { seen: HUB, github: { home: "mini" }, api: { mini: API("mini") } };
  await hubWith({ github: { accounts: [{ login: "someone", fp: "a", active: true }, { login: "someone-work", fp: "b", active: false }], orgs: {} }, given: { box: { at: 0, error: null, accounts: { someone: { state: "ok" }, "someone-work": { state: "ok" } } }, other: { at: 0, error: "out of reach", accounts: {} } } });
  hubEvent({ type: "github.signIn", signIn: { state: "waiting", code: "AB12-CD34", login: null, error: null, at: 1 } });
  await stepHub();
  const calls = [];
  fake.exec = async (cmd, args) => {
    calls.push([cmd, ...(args ?? [])].join(" "));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const cx = fakeCx();
  const view = new SettingsDialog(null, cx);
  const text = textOf(view.render(theme));
  for (const want of ["GitHub", "kept by gh on the hub, mini", "someone", "AB12-CD34", "Paste this code", "Add another account", "box has your accounts.", "other: couldn't give it your accounts: out of reach"]) assert.ok(text.includes(want), want);
  for (const gone of ["Send to hubs", "every hub"]) assert.ok(!text.includes(gone), gone);
  find(view.render(theme), "st-gh-out-someone").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("github forget someone")), "signed out on the hub");
  assert.ok(calls.some((c) => c.includes("github give")), "and on its machines");
  // The sign-in finishing comes as State's Event: said once, with nothing asked of the hub.
  const asked = calls.length;
  hubEvent({ type: "github.signIn", signIn: { state: "done", code: "AB12-CD34", login: "someone-new", error: null, at: 1 } });
  cx.tick();
  await cx.settle();
  cx.tick();
  const after = textOf(view.render(theme));
  assert.ok(after.includes("Signed in as someone-new."));
  assert.ok(!after.includes("AB12-CD34"), "the code goes once it's done");
  assert.equal(calls.length, asked, "nothing asked of the hub");
  fake.exec = null;
});

test("the panel's header: a main checkout a landing left behind shows nothing there, since the hub hands it to a slot; its icons are icons alone", async () => {
  fake.shared["coordinator.settings"] = { seen: HUB, github: { home: "mini" }, hub: "mini", api: { mini: API("mini") } };
  fake.props = {};
  const key = "mini:/u/Development/repos/org/demo";
  await hubWith({ stuck: { [key]: { machine: "mini", checkout: "/u/Development/repos/org/demo", base: "main", why: "it has uncommitted changes (a.txt)", since: "t", slot: "demo@t1" } } });
  const cx = fakeCx();
  const panel = new Coordinator();
  panel.init({}, cx);
  const tree = panel.render(cx);
  assert.ok(!find(tree, "hub-stuck"), "no Checkout behind");
  assert.ok(!textOf(tree).includes("Checkout behind"));
  const nodes = (n) => [n, ...n.kids.flatMap(nodes)];
  assert.ok(!nodes(tree).some((n) => String(n.path ?? "").includes("checkout-behind")), "nor its icon");
  for (const id of ["co-group", "co-repos", "co-settings"]) assert.equal(textOf(find(tree, id)), "", `${id} is an icon alone`);
  assert.equal(find(tree, "co-settings").tooltip, "Settings");
  const title = nodes(tree).find((n) => n.texts.includes("Coordinator"));
  assert.ok(title.truncated, "the title stays on one line, never wrapped a letter at a time");
  await cx.settle();
});

test("an account lacking a scope Coordinator needs: Settings, GitHub says what it stops with Grant, the Hub's line and the panel's header say so, and Grant signs that account in again", async () => {
  fake.props = { dialog: "settings", section: "github" };
  fake.shared["coordinator.settings"] = { seen: HUB, github: { home: "mini" }, api: { mini: API("mini") } };
  await hubWith({ github: { accounts: [{ login: "someone", fp: "a", active: true, scopes: ["gist", "read:org", "repo"] }, { login: "someone-work", fp: "b", active: false, scopes: ["gist", "read:org", "repo", "workflow"] }], orgs: {} } });
  const calls = [];
  fake.exec = async (cmd, args) => {
    calls.push([cmd, ...(args ?? [])].join(" "));
    return { code: 0, stdout: JSON.stringify({ code: "AB12-CD34", url: "https://github.com/login/device" }), stderr: "" };
  };
  const cx = fakeCx();
  const view = new SettingsDialog(null, cx);
  const tree = view.render(theme);
  const text = textOf(tree);
  assert.ok(text.includes("gist, read:org, repo"), "an account's scopes");
  assert.ok(text.includes("Lacks workflow: pushes that change .github/workflows are refused."));
  assert.ok(find(tree, "st-gh-grant-someone"), "Grant on the account lacking one");
  assert.ok(!find(tree, "st-gh-grant-someone-work"), "none on the account with both");
  find(tree, "st-gh-grant-someone").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("github sign-in --login someone")), "that account signed in again");
  hubEvent({ type: "github.signIn", signIn: { state: "waiting", code: "AB12-CD34", login: null, error: null, at: 1, for: "someone" } });
  await stepHub();
  view.onState(cx);
  assert.ok(textOf(view.render(theme)).includes("signed in there as someone"));
  hubEvent({ type: "github.signIn", signIn: { state: "done", code: "AB12-CD34", login: "someone", error: null, at: 1, for: "someone" } });
  await stepHub();
  view.onState(cx);
  assert.ok(textOf(view.render(theme)).includes("someone has every scope it needs now; every machine gets its new token."));
  fake.props = { dialog: "settings" };
  assert.ok(textOf(new SettingsDialog(null, cx).render(theme)).includes("someone lacks workflow: grant it in GitHub settings."), "the Hub's GitHub line");
  // The panel's header: a GitHub note opening Settings, GitHub, gone once every account has both.
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], hub: "mini" };
  fake.props = {};
  const panel = new Coordinator();
  panel.init({}, cx);
  find(panel.render(cx), "hub-github").handlers.on_click();
  assert.deepEqual([fake.overlays.at(-1).props.dialog, fake.overlays.at(-1).props.section], ["settings", "github"]);
  hubEvent({ type: "github.read", github: { accounts: [{ login: "someone", fp: "c", active: true, scopes: ["repo", "workflow"] }], orgs: {} } });
  await stepHub();
  assert.ok(!find(panel.render(cx), "hub-github"), "no note once nothing lacks");
  await cx.settle();
  fake.exec = null;
});

test("the setup dialog lists what a hub lacks with its command and Copy", async () => {
  fake.props = { dialog: "check", hub: "mini" };
  fake.shared["coordinator.bootCheck"] = { mini: { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it with Homebrew, in a shell there:", cmd: "brew install node" }], at: 0 } };
  const cx = fakeCx();
  const dialog = new CheckDialog(null, cx);
  const tree = dialog.render(theme);
  const text = textOf(tree);
  for (const want of ["Setting up mini", "Node isn't installed.", "brew install node", "Copy", "Open a shell there", "Checking…"]) assert.ok(text.includes(want), want);
  find(tree, "ck-copy-mini-0").handlers.on_click(null, cx);
  assert.equal(cx.clipboard, "brew install node");
  await cx.settle();
});

test("a machine missing Node has Install in its setup guide: the hub installs it there on the click, and a refusal is said beside the button", async (t) => {
  t.after(() => { fake.exec = null; fake.props = {}; });
  const node = { id: "node", level: "error", say: "Node isn't installed.", fix: "Install it with Homebrew, in a shell there:", cmd: "brew install node", action: "install" };
  await hubWith({ hub: { machines: ["mini", "box"] }, checks: { box: { problems: [node], github: null, at: 0 } } });
  const calls = [];
  let refuse = false;
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("machine install box")) return refuse ? { code: 3, stdout: "", stderr: "box isn't one of the hub's machines." } : { code: 0, stdout: JSON.stringify({ installed: true }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ problems: [node], github: null, at: 0 }), stderr: "" };
  };
  fake.props = { dialog: "check", hub: "box" };
  const cx = fakeCx();
  const dialog = new CheckDialog(null, cx);
  await cx.settle();
  let tree = dialog.render(theme);
  assert.ok(textOf(tree).includes("brew install node"), "the command still shown, to run by hand");
  find(tree, "ck-install-box-0").handlers.on_click(null, cx);
  assert.ok(textOf(dialog.render(theme)).includes("Installing…"));
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("machine install box")), calls.join("\n"));
  assert.ok(textOf(dialog.render(theme)).includes("Install"));
  refuse = true;
  find(dialog.render(theme), "ck-install-box-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(textOf(dialog.render(theme)).includes("box isn't one of the hub's machines."), "the hub's refusal said");
  // A hub that can't run coord yet has no Install: its own coord would run it.
  fake.props = { dialog: "check", hub: "mini" };
  fake.shared["coordinator.bootCheck"] = { mini: { problems: [{ id: "node", level: "error", say: "Node isn't installed.", fix: "Install it", cmd: "brew install node" }], at: 0 } };
  tree = new CheckDialog(null, fakeCx()).render(theme);
  assert.ok(!find(tree, "ck-install-mini-0"));
  delete fake.shared["coordinator.bootCheck"];
  await hubWith({});
});

test("New issue starts from what it's about, and Draft fills in its name, title, body, type and priority", async () => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const cx = fakeCx();
  const dialog = new IssueDialog(null, cx);
  await cx.settle();
  let tree = dialog.render(theme);
  for (const want of ["New issue", "What's it about?", "Draft with Claude", "Name", "Title", "Type", "Bug", "Feature", "Task", "Chore", "Repos"]) assert.ok(textOf(tree).includes(want), want);
  find(tree, "is-draft").handlers.on_click(null, cx);
  await cx.settle();
  assert.match(dialog.error, /Say what it's about first/);
  dialog.body = { value: () => "Make hub headers stand out" };
  fake.exec = async (_cmd, args) => (args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: JSON.stringify({ slug: "hub-headers", title: "Make hub headers stand out", body: "Hub headers blend in.\nTests: they stand out.", type: "feature", priority: 2 }), stderr: "" });
  find(dialog.render(theme), "is-draft").handlers.on_click(null, cx);
  await cx.settle();
  tree = dialog.render(theme);
  assert.equal(dialog.slugInput.value(), "hub-headers");
  assert.equal(dialog.title.value(), "Make hub headers stand out");
  assert.equal(dialog.type, "feature");
  assert.equal(dialog.priority, 2);
  assert.equal(dialog.body.value(), "Hub headers blend in.\nTests: they stand out.");
  assert.ok(textOf(tree).includes("Draft again"));
  dialog.slugInput.set_value("Bad Name");
  assert.ok(textOf(dialog.render(theme)).includes("lowercase letters, digits and single dashes"));
});

test("New issue says where it runs: a choice of the machines agents run on, preset to the last picked; none switched on says where to switch one on", async () => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const kept = fake.shared["coordinator.settings"];
  try {
    let text = textOf(new IssueDialog(null, fakeCx()).render(theme));
    assert.ok(text.includes("Runs on") && text.includes("No machine runs agents yet: switch one on in Settings, Hub, Machines."));
    fake.shared["coordinator.settings"] = { ...kept, seen: { ...kept.seen, machines: ["box", "far"], last_machine: "far" } };
    const dialog = new IssueDialog(null, fakeCx());
    assert.equal(dialog.machineOn(), "far", "the last pick, preset");
    const tree = dialog.render(theme);
    assert.ok(find(tree, "is-on-box") && find(tree, "is-on-far") && !find(tree, "is-on-mini"), "only the machines agents run on, never the hub as such");
    find(tree, "is-on-box").handlers.on_click(null, fakeCx());
    assert.equal(dialog.machineOn(), "box");
  } finally {
    fake.shared["coordinator.settings"] = kept;
  }
});

test("Start or Save with no repos picked says so and saves nothing; Save closes the dialog", async () => {
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const calls = [];
  const cx = fakeCx();
  const dialog = new IssueDialog(null, cx);
  await cx.settle();
  fake.exec = async (_cmd, args) => {
    calls.push(args.join(" "));
    return args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: JSON.stringify({ id: "demo#fix-login", repo: "demo", slug: "fix-login", title: "Fix login", state: "open", repos: ["demo"], slots: [] }), stderr: "" };
  };
  dialog.slugInput.set_value("fix-login");
  dialog.title.set_value("Fix login");
  find(dialog.render(theme), "is-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(dialog.error, "Pick the repos it touches.");
  assert.ok(!calls.some((c) => /hub-run\.js issue\b/.test(c)), "nothing saved");
  assert.equal(dialog.slug, null);
  find(dialog.render(theme), "is-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(dialog.error, "Pick the repos it touches.");
  assert.ok(!calls.some((c) => /hub-run\.js issue\b/.test(c)), "nothing saved: an issue is a repo's");
  dialog.chosen.add("demo");
  find(dialog.render(theme), "is-leash-free").handlers.on_click(null, cx);
  find(dialog.render(theme), "is-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("issue new fix-login Fix login") && c.includes("--repos demo")), calls.join("\n"));
  assert.equal(dialog.slug, "demo#fix-login");
  assert.ok(calls.some((c) => c.includes("issue leash demo#fix-login free")), "made free, as chosen");
});

test("Settings, GitHub: who acts for each org on the hub, opened and set there", async () => {
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  await hubWith({ github: { accounts: [{ login: "alice", fp: "a", active: true }, { login: "alice-work", fp: "b", active: false }], orgs: { org: { login: "alice-work", email: "a@work.example", from: "repos" } } } });
  fake.props = { dialog: "settings", section: "github" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["GITHUB BY ORG", "alice-work · a@work.example · from its repos"]) assert.ok(text.includes(want), want);
  assert.ok(!text.includes("REPOS"), "repos aren't in Settings");
  find(dialog.render(theme), "st-org-org").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-org-login-alice").handlers.on_click(null, cx);
  dialog.github.openOrg.email.set_value("alice@example.com");
  find(dialog.render(theme), "st-org-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("github set org --login alice --email alice@example.com")));
});

test("a repo GitHub doesn't have opens the missing-repo popup over Add a repo and the issue dialog: Fix the name and Cancel make nothing, Create only once Private or Public is picked", async () => {
  let list = ["org/demo"];
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: list };
  fake.hubEvents = [];
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("repos add") && a.includes("--create")) { const r = a.match(/repos add (\S+)/)[1]; list = [...list, r]; return { code: 0, stdout: JSON.stringify({ repo: r, added: true }), stderr: "" }; }
    if (a.includes("repos add")) return { code: 5, stdout: "", stderr: `${a.match(/repos add (\S+)/)[1]} isn't on GitHub (as alice). Check its name; to create it, add it from the Repos panel.` };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const cx = fakeCx();
  const { AddRepoDialog } = await import(join(MOD, "repo-dialog.js"));
  const { MissingRepoDialog } = await import(join(MOD, "feature-missing-repo.js"));
  fake.props = { dialog: "repo-add", overlay: "o-add" };
  const adding = new AddRepoDialog(null, cx);
  adding.draft.set_value("https://github.com/org/mischief");
  find(adding.render(theme), "ra-add").handlers.on_click(null, cx);
  await cx.settle();
  const popup = fake.overlays.at(-1);
  assert.deepEqual([popup.props.dialog, popup.props.repo, popup.modal], ["repo-missing", "org/mischief", true], "the popup, which a click beside never closes");
  assert.equal(adding.error, null, "no refusal shown under the field: the popup says it");

  // Fix the name: closed, nothing made.
  fake.props = { ...popup.props, overlay: "o-missing" };
  let missing = new MissingRepoDialog(null, cx);
  let text = textOf(missing.render(theme));
  for (const want of ["org/mischief isn't on GitHub", "mistyped", "Fix the name", "Private", "Public", "Pick Private or Public to create it."]) assert.ok(text.includes(want), want);
  find(missing.render(theme), "rm-fix").handlers.on_click(null, cx);
  assert.deepEqual(fake.closed.slice(-1), ["o-missing"]);
  assert.ok(!find(missing.render(theme), "rm-create").handlers.on_click, "Create does nothing until one is picked");
  assert.ok(!calls.some((c) => c.includes("--create")), "nothing created");

  // Create, once Public is picked: made and added, and Add a repo closes as State shows it.
  fake.props = { ...popup.props, overlay: "o-missing-2" };
  missing = new MissingRepoDialog(null, cx);
  find(missing.render(theme), "rm-visibility-public").handlers.on_click(null, cx);
  find(missing.render(theme), "rm-create").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repos add org/mischief --create public")), calls.join("\n"));
  assert.ok(fake.closed.includes("o-missing-2"));
  assert.ok(!fake.closed.includes("o-add"), "Add a repo stays until the repo is on the list");
  hubEvent({ type: "repos.set", repos: list });
  cx.tick();
  await cx.settle();
  assert.ok(fake.closed.includes("o-add"), "then it's done");

  // The issue dialog: its Add row opens the same popup, and checks the repo once it's created.
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue" };
  const issue = new IssueDialog(null, cx);
  await cx.settle();
  issue.filter.set_value("org/fresh");
  find(issue.render(theme), "is-clone").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual([fake.overlays.at(-1).props.dialog, fake.overlays.at(-1).props.repo], ["repo-missing", "org/fresh"]);
  assert.equal(issue.error, null);
  assert.ok(!issue.chosen.has("fresh"));
  fake.props = { ...fake.overlays.at(-1).props, overlay: "o-missing-3" };
  missing = new MissingRepoDialog(null, cx);
  find(missing.render(theme), "rm-visibility-private").handlers.on_click(null, cx);
  find(missing.render(theme), "rm-create").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repos add org/fresh --create private")));
  hubEvent({ type: "repos.set", repos: list });
  cx.tick();
  await cx.settle();
  // Each view sees it at its next tick (one asks the hub for every copy).
  cx.tick();
  assert.ok(issue.chosen.has("fresh"), "checked for the issue once created");
});

test("Repos panel: the hub's one list by org, a repo added by URL from +; its Configure on hover opens its dialog: how it lands, set there, and removed", async () => {
  const { ReposView } = await import(join(MOD, "repos-view.js"));
  const calls = [];
  let list = ["org/demo", "Acme/tools"];
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: {}, docs: {}, changes: { demo: [{ n: 3, at: "2026-11-12T04:42:00Z", slot: "demo@hello", commit: "366b764", title: "Add HELLO.md", summary: "A greeting", link: "https://github.com/org/demo/pull/1" }] }, hub: {}, repos: list };
  fake.hubEvents = [];
  const settingsNow = { land: "pr", pre_land: null, post_land: null, during_land: null, during_every: 2, draft_prs: false, catch_up: "rebase", from: { draft_prs: "default", catch_up: "default", land: "repo", pre_land: "default", post_land: "default", during_land: "default", during_every: "default" } };
  const sent = [];
  fake.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push(a);
    if (opts?.input !== undefined) sent.push({ a, input: opts.input });
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("repos add")) { list = [...list, "org/api"]; return { code: 0, stdout: "{}", stderr: "" }; }
    if (a.includes("repos rm")) { list = list.filter((r) => r !== "org/demo"); return { code: 0, stdout: "{}", stderr: "" }; }
    if (a.includes(" repos tied ")) return { code: 0, stdout: JSON.stringify({ live: [], unreachable: [], slots: [], worktrees: [] }), stderr: "" };
    if (a.includes(" repos ")) return { code: 0, stdout: JSON.stringify({ repos: list }), stderr: "" };
    if (a.includes("changes demo")) return { code: 0, stdout: JSON.stringify([{ n: 3, at: "2026-11-12T04:42:00Z", slot: "demo@hello", commit: "366b764", title: "Add HELLO.md", summary: "A greeting", link: "https://github.com/org/demo/pull/1" }]), stderr: "" };
    if (a.includes(" secrets ")) return { code: 0, stdout: JSON.stringify({ repo: "demo", keys: [{ name: "HA_URL", declared: true, state: a.includes(" set ") ? "filled" : "missing" }, { name: "HA_TOKEN", declared: false, state: "filled" }] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify(settingsNow), stderr: "" };
  };
  const cx = fakeCx();
  const view = new ReposView(null, cx);
  await cx.settle();
  let text = textOf(view.render(theme));
  assert.ok(text.includes("demo"));
  assert.ok(text.indexOf("Acme") < text.indexOf("tools") && text.indexOf("tools") < text.indexOf("org") && text.indexOf("org") < text.indexOf("demo"), "grouped by org, orgs in order");
  assert.ok(!calls.some((c) => c.includes('cd "$d/repos"')), "never read from a machine's clones");
  find(view.render(theme), "rv-add").handlers.on_click(null, cx);
  assert.equal(fake.overlays.at(-1).props.dialog, "repo-add", "+ opens Add a repo");
  const { RepoDialog, AddRepoDialog } = await import(join(MOD, "repo-dialog.js"));
  fake.props = { dialog: "repo-add", overlay: "o0" };
  const adding = new AddRepoDialog(null, cx);
  adding.draft.set_value("https://github.com/org/api");
  find(adding.render(theme), "ra-add").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repos add https://github.com/org/api")));
  hubEvent({ type: "repos.set", repos: list });
  await stepHub();
  assert.ok(find(view.render(theme), "rv-repo-org/api"), "listed once added");

  assert.ok(!find(view.render(theme), "rv-gear-org/demo"), "no gear until hovered");
  find(view.render(theme), "rv-repo-org/demo").handlers.on_hover(true, cx);
  find(view.render(theme), "rv-gear-org/demo").handlers.on_click(null, cx);
  const opened = fake.overlays.at(-1);
  assert.deepEqual([opened.props.dialog, opened.props.repo], ["repo", "org/demo"]);

  fake.props = { ...opened.props, overlay: "o1" };
  const dialog = new RepoDialog(null, cx);
  await cx.settle();
  text = textOf(dialog.render(theme));
  for (const want of ["demo", "Lands by", "Repo's (pr)", "Push", "PR", "Before landing", "During landing", "After landing", "Every (minutes)", "Landed", "Add HELLO.md"]) assert.ok(text.includes(want), want);
  // Its secrets: each name's state; a value sent to the hub as input only, never shown back.
  assert.ok(calls.some((c) => / secrets demo( |$)/.test(c)), "the repo's names read from the hub");
  for (const want of ["SECRETS", "demo's, kept by the hub: no agent is ever given a value", "MANAGED SCRIPTS", "HA_URL", "Missing", "HA_TOKEN", "Filled"]) assert.ok(text.includes(want), want);
  dialog.secrets.inputs.HA_URL.set_value("http://ha.local:8123");
  find(dialog.render(theme), "rd-secrets-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(JSON.parse(sent.find((c) => c.a.includes(" secrets set demo")).input), { HA_URL: "http://ha.local:8123" });
  assert.ok(!calls.some((c) => c.includes("ha.local")), "never in an argument");
  assert.ok(textOf(dialog.render(theme)).includes("Saved HA_URL."));
  find(dialog.render(theme), "rd-land-push").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repo set demo --land push")));
  // How its PRs open and catch up, asked only of a repo that lands by PR.
  for (const want of ["Open PRs as drafts", "Catches up by", "Repo's (rebase)"]) assert.ok(text.includes(want), want);
  find(dialog.render(theme), "rd-draft-prs").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repo set demo --draft-prs on")));
  find(dialog.render(theme), "rd-catch-up-merge").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repo set demo --catch-up merge")));
  hubEvent({ type: "repo.settings", repo: "demo", settings: { land: "push" } });
  await stepHub();
  const pushes = textOf(dialog.render(theme));
  assert.ok(!pushes.includes("Open PRs as drafts") && !pushes.includes("Catches up by"));
  dialog.inputs.pre_land.set_value("scripts/check.mjs");
  dialog.save(cx, "pre_land");
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repo set demo --pre-land scripts/check.mjs")));
  find(dialog.render(theme), "rd-remove").handlers.on_click(null, cx);
  await cx.settle();
  const asked = textOf(dialog.render(theme));
  assert.ok(asked.includes("Take demo off the hub's list?") && asked.includes("Its 1 landed change goes from Coordinator's history (the commits stay on GitHub)."), "what it takes, said first");
  assert.ok(!calls.some((c) => c.includes("repos rm")), "nothing removed before the user says so");
  find(dialog.render(theme), "rd-remove-go").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("repos rm org/demo")));
  hubEvent({ type: "repos.set", repos: list });
  await stepHub();
  assert.ok(!find(view.render(theme), "rv-repo-org/demo") && find(view.render(theme), "rv-repo-org/api"), "the list read again, without it");
});

// The hub's skills as coord skills answers them.
const SKILLS = {
  shipped: [{ name: "default", title: "Default", skills: ["git-workflow", "github"] }, { name: "extra", title: "Extra", skills: ["serve"] }],
  installs: [
    { kind: "npx", source: "seanodell/common-skills", group: "seanodell-common-skills", skills: 2, machines: { "2026-mac-mini": { state: "ok" }, "seans-mac-mini": { state: "installing" } } },
    { kind: "plugin", source: "widgetco@Widgetco/widgetco-skills", plugin: "widgetco", marketplace: "Widgetco/widgetco-skills", group: "widgetco", skills: 1, machines: { "2026-mac-mini": { state: "ok" }, "seans-mac-mini": { state: "failed", error: "claude: not signed in" } } },
  ],
  groups: [
    { name: "default", title: "Default, shipped", kind: "default", skills: ["git-workflow", "github"] },
    { name: "extra", title: "Extra, shipped", kind: "extra", skills: ["serve"] },
    { name: "mattpocock-skills", title: "mattpocock/skills", kind: "npx", skills: ["code-review", "grilling"] },
  ],
};

test("Settings, Skills: what ships with Coordinator, each install and how every machine has it, Install everywhere and Remove", async () => {
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" skills --json")) return { code: 0, stdout: JSON.stringify(SKILLS), stderr: "" };
    if (a.endsWith(" profiles --json")) return { code: 0, stdout: "[]", stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  // The installs and how each machine has them are State's; the groups are read from the hub.
  await hubWith({ hub: { machines: ["2026-mac-mini", "seans-mac-mini"] }, skills: SKILLS.installs.map(({ group, skills, machines, ...i }) => i), skillsStatus: Object.fromEntries(SKILLS.installs.map((i) => [i.source, i.machines])) });
  fake.props = { dialog: "settings", section: "skills" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  await cx.settle();
  const text = textOf(dialog.render(theme));
  for (const want of ["SKILLS", "Shipped with Coordinator", "Default", "Extra", "Installed on every machine", "seanodell/common-skills", "npx skills · 2 skills · group seanodell-common-skills", "seans-mac-mini: installing…", "widgetco@Widgetco/widgetco-skills", "seans-mac-mini: failed, claude: not signed in", "Install everywhere"]) assert.ok(text.includes(want), want);
  assert.ok(!text.includes("Sample"));
  assert.ok(text.includes("plugin widgetco from Widgetco/widgetco-skills"));
  // An install finishing comes as State's Event, and the groups are read again for it.
  const reads = calls.filter((c) => c.endsWith(" skills --json")).length;
  hubEvent({ type: "skills.status", source: "seanodell/common-skills", machine: "seans-mac-mini", state: { state: "ok", at: 1 } });
  cx.tick();
  await cx.settle();
  cx.tick();
  await cx.settle();
  assert.ok(!textOf(dialog.render(theme)).includes("seans-mac-mini: installing…"), "drawn from State as it changes");
  assert.equal(calls.filter((c) => c.endsWith(" skills --json")).length, reads + 1, "the groups read again once");
  const v = dialog.skills;
  v.draft.set_value("mattpocock/skills");
  assert.ok(textOf(dialog.render(theme)).includes("npx -y skills add mattpocock/skills -g -a claude-code -s '*' -y"), "the command each machine runs, shown");
  find(dialog.render(theme), "sk-add").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("skills add mattpocock/skills")));
  find(dialog.render(theme), "sk-kind-plugin").handlers.on_click(null, cx);
  v.plugin.set_value("seanodell-personal@seanodell/personal-skills");
  const shown = textOf(dialog.render(theme));
  assert.ok(shown.includes("claude plugin marketplace add seanodell/personal-skills") && shown.includes("claude plugin install seanodell-personal@"));
  find(dialog.render(theme), "sk-add").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("skills add seanodell-personal@seanodell/personal-skills")), "a plugin pasted whole, as the hub takes it");
  find(dialog.render(theme), "sk-remove-widgetco@Widgetco/widgetco-skills").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("skills rm widgetco@Widgetco/widgetco-skills")));
  // Shown again after something changed meanwhile: read again, never stale.
  const before = calls.filter((c) => c.endsWith(" skills --json")).length;
  find(dialog.render(theme), "st-s-hub").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-s-skills").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(calls.filter((c) => c.endsWith(" skills --json")).length, before + 1, "read each time Skills is shown");
  fake.exec = null;
});

test("Settings, Profiles: the hub's profiles, each opened in an editor and saved; a new one from the template", async () => {
  const calls = [];
  const mine = { name: "mine", from: "yours", on_for: ["*"], skills: { "mattpocock-skills": ["code-review"] }, actions: [{ label: "Review", task: "Review it." }] };
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: ["org/api", "org/web", "other/demo"], profiles: { mine: { on_for: ["*"], skills: { "mattpocock-skills": ["code-review"] }, actions: [{ label: "Review", task: "Review it." }] } } };
  fake.hubEvents = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" repos --json")) return { code: 0, stdout: JSON.stringify({ repos: ["org/api", "org/web", "other/demo"] }), stderr: "" };
    if (a.endsWith(" skills --json")) return { code: 0, stdout: JSON.stringify(SKILLS), stderr: "" };
    return { code: 0, stdout: JSON.stringify([mine]), stderr: "" };
  };
  fake.props = { dialog: "settings" };
  const cx = fakeCx();
  const dialog = new SettingsDialog(null, cx);
  find(dialog.render(theme), "st-s-profiles").handlers.on_click(null, cx);
  await cx.settle();
  let text = textOf(dialog.render(theme));
  for (const want of ["PROFILES", "mine", "every repo · skills from 1 group · 1 action", "New profile"]) assert.ok(text.includes(want), want);
  find(dialog.render(theme), "st-profile-mine").handlers.on_click(null, cx);
  text = textOf(dialog.render(theme));
  for (const want of ["On for", "Model", "Permissions", "Effort", "Skills", "Extra, shipped", "mattpocock/skills", "code-review", "grilling", "When it starts", "Landed", "Actions", "Review", "Review it.", "Reminders", "Edit as JSON"]) assert.ok(text.includes(want), want);
  const form = dialog.profiles.openProfile.form;
  assert.ok(textOf(dialog.render(theme)).includes("* (3/3)"), "* takes in every repo");
  form.onFor.set_value("org/*, nobody/x");
  text = textOf(dialog.render(theme));
  assert.ok(text.includes("org/* (2/3)") && text.includes("nobody/x (0/3)") && !text.includes("org/web"), "a count for each pattern, never the repos listed");
  form.onFor.set_value("demo, api");
  find(dialog.render(theme), "st-pf-model-opus").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-pf-sk-mattpocock-skills-grilling").handlers.on_click(null, cx);
  form.newReminder.every.set_value("5");
  form.newReminder.text.set_value("Commit as you go.");
  find(dialog.render(theme), "st-pf-reminder-add").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-profile-save").handlers.on_click(null, cx);
  await cx.settle();
  const call = calls.find((c) => c.includes("profiles save mine"));
  assert.ok(call, calls.join("\n"));
  const saved = JSON.parse(call.slice(call.indexOf("{"), call.lastIndexOf("}") + 1));
  assert.deepEqual(saved, { on_for: ["demo", "api"], skills: { "mattpocock-skills": ["code-review", "grilling"] }, agent: { model: "opus" }, actions: [{ label: "Review", task: "Review it." }], reminders: [{ every: 5, text: "Commit as you go." }] });
  // As JSON and back, nothing lost.
  find(dialog.render(theme), "st-profile-mine").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-profile-mine").handlers.on_click(null, cx);
  find(dialog.render(theme), "st-pf-json").handlers.on_click(null, cx);
  assert.ok(dialog.profiles.openProfile.form.json);
  find(dialog.render(theme), "st-profile-new").handlers.on_click(null, cx);
  assert.ok(dialog.profiles.openProfile.isNew);
  dialog.profiles.profileName.set_value("release");
  find(dialog.render(theme), "st-profile-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("profiles save release") && c.includes("agent_started")));
});

test("a plan newly waiting for the user posts nothing of the panel's own: its slot's Runbook Wait tells the user", async () => {
  const kept = (plans) => ({ title: "One", repos: ["demo"], plans, body: "" });
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: { t1: kept([{ name: "Plan", target: "old-plan", approved: null }]) }, docs: {}, changes: {}, hub: {} };
  fake.hubEvents = [];
  fake.exec = async (_cmd, args) => (args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: "{}", stderr: "" });
  delete fake.shared[NOTICES];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  await cx.settle();
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const step = () => followHub(() => view.shown.onState());
  await step();
  assert.ok(!notes().some((n) => /waits for you/.test(n.title)), "nothing told for what was there when State came");
  const { repos: _r, ...saved } = kept([{ name: "Plan", target: "old-plan", approved: null }, { name: "Plan", target: "new-plan", approved: null }]);
  fake.hubEvents = [{ seq: fake.hubState.seq + 1, type: "issue.saved", repo: "demo", slug: "t1", issue: saved, at: "t" }];
  await step();
  await step();
  assert.deepEqual(notes().filter((n) => /waits for you/.test(n.title)), [], "the Runbook's document Wait tells, not the panel");
});

test("a message newly to the user is told once, never one there when the app started", async () => {
  const sent = (from, at, message) => ({ from: { slot: from }, to: "user", at, message, state: "delivered" });
  fake.hubState = { seq: (hubSeq += 1000), imported: [], messages: [sent("demo@t1", "2026-11-15T01:00:00Z", "old news")], pending: {}, seen: {}, slots: {}, issues: { t1: { title: "One", repos: ["demo"], body: "" } }, docs: {}, changes: {}, hub: {} };
  fake.hubEvents = [];
  fake.exec = async (_cmd, args) => (args.join(" ").includes("printenv") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: "{}", stderr: "" });
  delete fake.shared[NOTICES];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  await cx.settle();
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const step = () => followHub(() => view.shown.onState());
  await step();
  const told = () => notes().filter((n) => /^From /.test(n.title)).map((n) => [n.title, n.body]);
  assert.deepEqual(told(), [], "nothing told for what was there when State came");
  fake.hubEvents = [{ seq: fake.hubState.seq + 1, type: "message.sent", message: sent("demo@t1", "2026-11-15T02:00:00Z", "ready for review"), at: "t" }];
  await step();
  await step();
  assert.deepEqual(told(), [["From demo@t1", "ready for review"]]);
  fake.hubEvents = [{ seq: fake.hubState.seq + 2, type: "message.sent", message: sent("api@t1", "2026-11-15T03:00:00Z", "first word"), at: "t" }];
  await step();
  await step();
  assert.deepEqual(told().at(-1), ["From api@t1", "first word"], "a slot new since is told too");
  assert.equal(told().length, 2);
});

test("an issue opened to edit fills in from State as soon as this copy has it", async () => {
  useIssues([{ slug: "t9", title: "Ninth", state: "open", type: "bug", leash: "free", repos: ["demo"], slots: [], body: "What it's about." }]);
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  fake.props = { dialog: "issue", slug: "t9", machine: "mini" };
  fake.exec = async (_cmd, args) => ({ code: 0, stdout: args.join(" ").includes("printenv") ? "/bin/zsh\n/usr/bin\n" : "{}", stderr: "" });
  const cx = fakeCx();
  const dialog = new IssueDialog(null, cx);
  await cx.settle();
  await stepHub();
  assert.equal(dialog.title.value(), "Ninth");
  assert.deepEqual([dialog.type, dialog.leash, [...dialog.chosen]], ["bug", "free", ["demo"]]);
  assert.equal(dialog.priority, 3, "an issue saved before priorities is Medium");
  fake.props = {};
});

test("the issue dialog sets a priority: Medium preset, and Save sends the one picked", async () => {
  useIssues([{ slug: "t9", title: "Ninth", state: "open", type: "bug", priority: 4, repos: ["demo"], slots: [], body: "" }], {}, { repos: ["org/demo"] });
  await stepHub();
  const { IssueDialog } = await import(join(MOD, "issue-dialog.js"));
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    return { code: 0, stdout: JSON.stringify({ slug: "t9", title: "Ninth", state: "open", leash: "gated", repos: ["demo"], slots: [] }), stderr: "" };
  };
  fake.props = { dialog: "issue" };
  const cx = fakeCx();
  const fresh = new IssueDialog(null, cx);
  assert.equal(fresh.priority, 3, "a new issue starts Medium");
  fake.props = { dialog: "issue", slug: "t9", machine: "mini" };
  const dialog = new IssueDialog(null, cx);
  assert.equal(dialog.priority, 4, "an issue's own priority, to edit");
  const tree = dialog.render(theme);
  for (const w of ["Urgent", "High", "Medium", "Low"]) assert.ok(textOf(find(tree, `is-priority-${{ Urgent: 1, High: 2, Medium: 3, Low: 4 }[w]}`)).includes(w), w);
  find(tree, "is-priority-1").handlers.on_click(null, cx);
  find(dialog.render(theme), "is-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("issue edit t9") && c.includes("--priority 1")), dialog.error ?? calls.join("\n"));
  fake.props = {};
});

test("Start an agent on a repo: in the group named, on the issue named (made, titled by its first task), on a branch of its own; what fails shows in the dialog", async () => {
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  await hubWith({ repos: ["org/demo"] });
  fake.props = { dialog: "start", mode: "start", repo: "org/demo" };
  const calls = [];
  fake.exec = async (_cmd, args, opts) => {
    const a = args.join(" ");
    calls.push({ a, input: opts?.input });
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    // No machine runs agents in this test: the hub refuses the start.
    if (a.includes(" issue start ")) return { code: 2, stdout: "", stderr: "No machine runs agents yet: switch one on in Settings, Hub, Machines." };
    if (a.includes(" group new ")) return { code: 0, stdout: JSON.stringify({ id: "web-team", name: "web-team", repos: ["demo"], slots: [] }), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ slug: "fix-login", title: "Fix the login page.", state: "open", repos: ["demo"], slots: [] }), stderr: "" };
  };
  const cx = fakeCx();
  const dialog = new StartDialog(null, cx);
  assert.ok(textOf(dialog.render(theme)).includes("Start an agent in demo"));
  assert.ok(!textOf(dialog.render(theme)).includes("Sample"));
  assert.ok(textOf(dialog.render(theme)).includes("In the default group."), "no group named: the default group");
  dialog.group.set_value("x".repeat(61));
  assert.ok(textOf(dialog.render(theme)).includes("A group's name is at most 60 characters."));
  dialog.group.set_value("web-team");
  dialog.issue.set_value("fix-login");
  dialog.branch.set_value("login/fix");
  assert.ok(textOf(dialog.render(theme)).includes("A new group, web-team. A new issue, fix-login, titled by its first task."));
  dialog.task = { value: () => "Fix the login page.\nIt 500s on a bad password." };
  find(dialog.render(theme), "sd-go").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.a.includes("group new web-team --json")), "its group made");
  assert.ok(calls.some((c) => c.a.includes("issue new fix-login Fix the login page. --body Fix the login page.\nIt 500s on a bad password. --repos demo")), "its issue, titled by the task's first line");
  // The hub asked to start it in a slot on the branch typed, the task as input, never an argument; its refusal said in
  // the dialog, which stays open.
  const start = calls.find((c) => c.a.includes(" issue start demo#fix-login"));
  assert.ok(start && start.a.includes("--group web-team --branch login/fix") && start.a.includes("--task") && !start.a.includes("500s"), calls.map((c) => c.a).join("\n"));
  assert.equal(start.input, "Fix the login page.\nIt 500s on a bad password.");
  assert.match(dialog.error, /No machine runs agents yet/);
});

test("Start an agent and the worktree dialogs close their own overlay: on Cancel, and once their action is done", async (t) => {
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  t.after(() => { fake.exec = null; });
  await hubWith({ repos: ["org/demo"] });
  fake.closed = [];
  fake.props = { dialog: "start", mode: "start", repo: "org/demo", overlay: "ov-start" };
  const cx = fakeCx();
  find(new StartDialog(null, cx).render(theme), "sd-cancel").handlers.on_click(null, cx);
  assert.deepEqual(fake.closed, ["ov-start"]);
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes(" worktree state ")) return { code: 0, stdout: JSON.stringify({ path: "/u/elsewhere/spike", dirty: 0, unpushed: 0, main: "/u/Development/repos/org/demo" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  fake.props = { dialog: "start", mode: "delete", worktree: { machine: "box", repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike" }, overlay: "ov-delete" };
  const dcx = fakeCx();
  const d = new StartDialog(null, dcx);
  await dcx.settle();
  find(d.render(theme), "sd-go").handlers.on_click(null, dcx);
  await dcx.settle();
  assert.equal(d.error, null, "done, with nothing failing after");
  assert.deepEqual(fake.closed, ["ov-start", "ov-delete"]);
});

test("Actions: on a slot, the action's task told to its agent; on a repo, Start an agent given its task and an issue named for it; none, no row", async () => {
  const { RepoDialog } = await import(join(MOD, "repo-dialog.js"));
  const actions = { mine: { on_for: ["*"], actions: [{ label: "Cut Release", task: "Cut a release." }] } };
  await hubWith({ repos: ["org/coordinator"], profiles: actions });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    return { code: 0, stdout: JSON.stringify({ state: "delivered", at: "x" }), stderr: "" };
  };
  const cx = fakeCx();
  const slot = new SlotView(null, cx);
  find(slot.render(theme), "slot-action-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("send coordinator@herdr-mod Cut Release: Cut a release.")));
  fake.props = { dialog: "repo", repo: "org/coordinator" };
  fake.overlays = [];
  const repo = new RepoDialog(null, fakeCx());
  find(repo.render(theme), "rd-action-0").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "start", mode: "start", repo: "org/coordinator", task: "Cut a release.", issue: "cut-release" });
  await hubWith({ repos: ["org/coordinator"], profiles: {} });
  assert.ok(!find(new SlotView(null, fakeCx()).render(theme), "slot-action-0") && !find(new RepoDialog(null, fakeCx()).render(theme), "rd-action-0"), "no actions, no row");
});

test("Repos lists each repo's worktrees with no space under it; Take it on and Delete say what they'll do, or why not, before their button", async () => {
  const { ReposView } = await import(join(MOD, "repos-view.js"));
  const { StartDialog } = await import(join(MOD, "start-dialog.js"));
  // The hub read box's worktrees into its State (a repo not on its list never reaches State).
  await hubWith({ repos: ["org/demo", "org/coordinator"], worktrees: { box: [{ repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike" }] } });
  const kept = fake.shared["coordinator.settings"];
  fake.shared["coordinator.settings"] = { ...kept, seen: { ...kept.seen, machines: ["box"] } };
  const calls = [];
  fake.exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes(" worktree what ")) return { code: 0, stdout: JSON.stringify({ repo: "org/demo", path: "/u/Development/repos/org/demo", branch: "main", main: true }), stderr: "" };
    if (a.includes(" worktree state ")) return { code: 0, stdout: JSON.stringify({ path: "/u/elsewhere/spike", dirty: 2, unpushed: 1, main: "/u/Development/repos/org/demo" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  try {
    const cx = fakeCx();
    const view = new ReposView(null, cx);
    await cx.settle();
    const text = textOf(view.render(theme));
    assert.ok(text.includes("spike") && text.includes("box · not a slot"), "under its repo");
    assert.ok(calls.some((c) => c.includes(" worktrees read")), "the hub asked to read them again");
    // The machine switched off: its worktrees gone at once, not at the next read.
    fake.shared["coordinator.settings"] = { ...kept, seen: { ...kept.seen, machines: [] } };
    assert.ok(!textOf(view.render(theme)).includes("box · not a slot"), "a machine switched off takes its worktrees with it");
    fake.props = { dialog: "start", mode: "adopt", worktree: { machine: "box", repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike" } };
    let d = new StartDialog(null, fakeCx());
    assert.match(textOf(d.render(theme)), /\/u\/elsewhere\/spike on box becomes demo@spike, on its branch spike, in the group Default\. It moves to ~\/\.herdr\/worktrees\/demo\/spike and opens as its space, with no agent until you Resume it\./);
    // Into a group named: placed the same way, its address and folder named for its branch, never the group.
    d.group.set_value("Team");
    assert.match(textOf(d.render(theme)), /becomes demo@spike, on its branch spike, in a new group, Team\. It moves to ~\/\.herdr\/worktrees\/demo\/spike /);
    fake.spaces = [{ id: "sp-main", machine: "box", folder: "/u/Development/repos/org/demo" }];
    fake.props = { dialog: "start", mode: "adopt", space: "sp-main" };
    const dcx = fakeCx();
    d = new StartDialog(null, dcx);
    await dcx.settle();
    assert.match(textOf(d.render(theme)), /is demo's main checkout: a slot has a worktree of its own\. Start an agent on demo from Repos instead\./);
    fake.props = { dialog: "start", mode: "delete", worktree: { machine: "box", repo: "org/demo", path: "/u/elsewhere/spike", branch: "spike" } };
    const xcx = fakeCx();
    d = new StartDialog(null, xcx);
    await xcx.settle();
    assert.match(textOf(d.render(theme)), /\/u\/elsewhere\/spike on box, and its branch spike\. 2 uncommitted files and 1 commit on no remote will be lost\./);
  } finally {
    fake.shared["coordinator.settings"] = kept;
    fake.spaces = [SPACE];
    fake.exec = null;
  }
});

test("Machines: each machine agents run on, as the hub's throttle reads it: memory, swap, disk and load as meters, the throttle's lower and upper limits marked on memory and swap, how the throttle stands, its agents; one out of reach says so", async (t) => {
  const { MachinesView } = await import(join(MOD, "machines-view.js"));
  const { statRows } = await import(join(MOD, "machine-stats.js"));
  const GB = 1024 ** 3;
  const rows = statRows({ memory: { total: 16 * GB, available: 1.9 * GB }, swap: 9.1 * GB, disk: { free: 41 * GB, total: 228 * GB }, load: { now: 6.4, cores: 8 } });
  assert.deepEqual(rows.map((r) => [r.name, r.value, r.marks, r.tone]), [
    ["Memory", "1.9 GB free", [0.85, 0.95], "ansi3"],
    ["Swap", "9.1 GB in use", [0.5, 0.75], "ansi3"],
    ["Disk", "41.0 GB free", [], "accent"],
    ["Load", "6.4 on 8 cores", [], "accent"],
  ], "past the lower limit: the warning tone; the limits are the throttle's own");
  assert.equal(statRows({ memory: { total: 16 * GB, available: 0.5 * GB } })[0].tone, "blocked", "past the upper limit");
  assert.deepEqual(statRows({ memory: { total: 16 * GB, available: 0.5 * GB } }, null)[0].marks, [], "the throttle off: no limits marked");

  const kept = { settings: fake.shared["coordinator.settings"], spaces: fake.spaces, agents: fake.agents };
  t.after(() => {
    Object.assign(fake, { spaces: kept.spaces, agents: kept.agents, exec: null });
    fake.shared["coordinator.settings"] = kept.settings;
  });
  fake.shared["coordinator.settings"] = { ...kept.settings, seen: { ...kept.settings.seen, machines: ["box", "far"] } };
  // The hub's throttle reads each machine and keeps it in State: box, and far out of reach. Nobody is asked.
  await hubWith({ hub: { machines: ["box", "far"] }, throttle: { machines: { box: { level: "soft" } } }, stats: { box: { reading: { memory: { total: 16 * GB, available: 1.9 * GB }, swap: 9.1 * GB, disk: { free: 41 * GB, total: 228 * GB }, load: { now: 6.4, cores: 8 } } }, far: { error: "ssh: connect to host far: refused" } } });
  fake.spaces = [{ id: "sb", name: "demo", machine: "box", folder: "/u/x", tabs: [] }];
  fake.agents = [{ address: "box/t4", space: "sb", pane: "p9", status: "working" }];
  const asked = [];
  fake.exec = async (_cmd, args, opts) => {
    asked.push([opts?.on ?? null, args.join(" ")]);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const cx = fakeCx();
  const view = new MachinesView(null, cx);
  await cx.settle();
  const text = textOf(view.render(theme));
  for (const want of ["Machines", "box", "Short", "1 agent", "1.9 GB free", "9.1 GB in use", "41.0 GB free", "6.4 on 8 cores", "far", "Out of reach"]) assert.ok(text.includes(want), want);
  assert.ok(!text.includes("Sample"));
  assert.deepEqual(asked, [], "nothing asked: State has it");
  hubEvent({ type: "stats.read", machine: "box", stats: { reading: { memory: { total: 16 * GB, available: 3.2 * GB }, swap: 9.1 * GB } } });
  await stepHub();
  cx.tick();
  assert.ok(textOf(view.render(theme)).includes("3.2 GB free"), "a new reading drawn as its Event comes");
  fake.shared["coordinator.settings"] = { ...fake.shared["coordinator.settings"], seen: { ...kept.settings.seen, machines: ["box"] } };
  hubEvent({ type: "hub.settings", change: { machines: ["box"] } });
  await stepHub();
  assert.ok(!textOf(view.render(theme)).includes("far"), "a machine switched off is gone at once");
});

test("a saved layout's Issues view, which Coordinator no longer has, is taken out of the side panel and its remembered panels; nothing else changes", () => {
  const { ensureLayout } = layoutModule;
  const kept = { layout: fake.layout, shared: { ...fake.shared } };
  fake.shared.layout = "coordinator";
  fake.shared["workspace.panels"] = ["files", "changes", "slot", "issues", "repos", "machines", "runbooks"];
  const block = (id) => ({ id, type: "block", content: { mod: "coordinator", props: { view: id } } });
  fake.layout = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "issues", children: [{ id: "files", type: "block" }, block("slot"), block("issues"), block("repos"), block("machines"), block("runbooks")] }] }, { id: "sidebar-lists", children: [{ id: "coordinator" }] }, { id: "row", children: [{ id: "tabs" }, { id: "issues-button", size: { px: 210 } }] }] };
  fake.runs = [];
  ensureLayout();
  assert.deepEqual(fake.shared["workspace.panels"], ["files", "changes", "slot", "repos", "machines"]);
  const set = fake.runs.find(([n]) => n === "layout.set")?.[1].layout;
  const body = set.children[0].children[0];
  assert.deepEqual(body.children.map((c) => c.id), ["files", "slot", "repos", "machines"], "Runbooks, a popup now, taken out too");
  assert.equal(body.active, "files", "the panel shows what's first instead");
  fake.runs = [];
  fake.layout = set;
  ensureLayout();
  assert.ok(!fake.runs.some(([n]) => n === "layout.set"), "once out, nothing more to do");
  fake.layout = kept.layout;
  fake.shared = kept.shared;
});

test("Settings shows the code the hub runs beside Mod sync's Synced, and each machine's in Hub, Machines, against this app's mod", async (t) => {
  const { STATUS } = await import(join(MOD, "sync.js"));
  const kept = { settings: fake.shared["coordinator.settings"], status: fake.shared[STATUS], appHome: fake.appHome, machines: fake.machines };
  t.after(() => {
    Object.assign(fake, { appHome: kept.appHome, machines: kept.machines });
    fake.shared["coordinator.settings"] = kept.settings;
    fake.shared[STATUS] = kept.status;
    delete fake.shared["coordinator.machines"];
  });
  // This app's mod, as the app holds it.
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  const mine = JSON.parse(readFileSync(join(appMods(), "coordinator/shared/version.json"), "utf8"));
  const v = mine.version;
  const older = { version: v - 1, hashes: { ...mine.hashes, shared: "old" } };
  const reading = { memory: { total: 16, available: 4 }, swap: 0 };
  const open = async (section, seen = HUB) => {
    fake.shared["coordinator.settings"] = { ...kept.settings, seen, sync: { machine: "mini", folder: "~/app/mods" } };
    fake.shared[STATUS] = { from: "mini:~/app/mods", at: null, error: null, mods: { coordinator: null } };
    fake.props = { dialog: "settings" };
    const cx = fakeCx();
    const dialog = new SettingsDialog(null, cx);
    dialog.section = section;
    await cx.settle();
    return textOf(dialog.render(theme));
  };

  await hubWith({ server: { code: mine } });
  assert.ok((await open("sync")).includes(`Runs version ${v}, this app's.`), "the hub on this app's code");
  await hubWith({ server: { code: older } });
  assert.ok((await open("sync")).includes(`Runs version ${v - 1}; this app has ${v}, not there yet.`), "the hub behind it");
  await hubWith({ server: { code: { ...mine, hashes: { ...mine.hashes, shared: "other" } } } });
  assert.ok((await open("sync")).includes(`Runs version ${v}; this app has ${v}.`), "the same number from other code isn't this app's");
  await hubWith({});
  assert.ok((await open("sync")).includes("Not known yet."), "a hub that hasn't said");
  assert.ok((await open("sync", { ...HUB, online: false })).includes("Out of reach now."), "a hub out of reach: what State last had is stale");

  fake.machines = [...kept.machines.filter((m) => m.name !== "box"), { name: "box", layout: "ready" }];
  fake.shared["coordinator.machines"] = { at: 1, error: null, machines: { box: { name: "box", added: true, changed: [] } } };
  await hubWith({ stats: { mini: { reading, code: mine }, box: { reading, code: older } } });
  const text = await open("hub", { ...HUB, machines: ["mini", "box"] });
  assert.ok(text.includes(`Ready. Runs version ${v}, this app's.`), "the hub's own computer, like any other");
  assert.ok(text.includes(`Ready. Runs version ${v - 1}; this app has ${v}, not there yet.`), "a machine still on older code");
});

test("Coordinator's notices go to the bell, never a popup: the bell is last after the tab bar with their count, and its list shows them newest first, read ones cleared", async (t) => {
  t.after(() => { fake.props = {}; });
  const { post } = await import(join(MOD, "notices.js"));
  fake.notes = [];
  fake.closed = [];
  fake.props = { view: "issues-button" };
  const cx = fakeCx();
  const buttons = new Coordinator();
  buttons.init({}, cx);
  const bar = () => buttons.render(cx);
  assert.equal(bar().kids.at(-1)._id, "bell", "the bell is rightmost, after Machines");
  assert.equal(bar().kids.at(-2)._id, "panel-machines");
  assert.equal(find(bar(), "bell-count"), null, "no count while none wait");
  post({ title: "coordinator@a landed", level: "success" });
  post({ title: "From coordinator@b", body: "ready to land", action: { name: "layout.select", args: { stack: "panel-body", child: "slot" } } });
  post({ title: "Couldn't resume coordinator@c", body: "short of memory", level: "error" });
  assert.deepEqual(fake.notes, [], "no popup");
  assert.equal(textOf(find(bar(), "bell-count")), "3");
  assert.equal(find(bar(), "bell-count").color, theme.blocked, "red while an error waits");
  find(bar(), "bell").handlers.on_click(null, cx);
  assert.equal(fake.overlays.at(-1).kind, "popup");
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "notices" });

  fake.props = { dialog: "notices", overlay: "ov1" };
  const list = new Coordinator();
  list.init({}, cx);
  const rows = () => find(list.render(cx), "nt-list").kids;
  assert.deepEqual(rows().map((r) => textOf(r).trim()), ["Couldn't resume coordinator@c now short of memory", "From coordinator@b now ready to land", "coordinator@a landed now"], "newest first, each with its age on its title's line");
  // Mark read, on the hovered row, clears that one alone.
  const [error, from] = fake.shared[NOTICES];
  find(list.render(cx), `nt-${error.at}`).handlers.on_hover(true, cx);
  find(list.render(cx), `nt-${error.at}-read`).handlers.on_click(null, cx);
  assert.equal(rows().length, 2);
  assert.ok(!textOf(list.render(cx)).includes("Couldn't resume"));
  fake.props = { view: "issues-button" };
  assert.equal(textOf(find(bar(), "bell-count")), "2");
  assert.equal(find(bar(), "bell-count").color, theme.accent, "no longer red");
  // A click does what the notice is for, clears it and closes the list.
  fake.props = { dialog: "notices", overlay: "ov1" };
  fake.runs = [];
  find(list.render(cx), `nt-${from.at}`).handlers.on_click(null, cx);
  assert.deepEqual(fake.runs, [["layout.select", { stack: "panel-body", child: "slot" }]]);
  assert.deepEqual(fake.closed, ["ov1"]);
  assert.deepEqual(fake.shared[NOTICES].map((n) => n.title), ["coordinator@a landed"]);
  // Mark all read clears them all.
  find(list.render(cx), "nt-all").handlers.on_click(null, cx);
  assert.deepEqual(fake.shared[NOTICES], []);
  assert.ok(textOf(list.render(cx)).includes("No notifications"));
  assert.equal(find(list.render(cx), "nt-all"), null);
  fake.props = { view: "issues-button" };
  assert.equal(find(bar(), "bell-count"), null);
});

test("the bell's list holds every notice, however many and of whatever height, and reading one puts the next one's Mark read where it was, under the mouse", async (t) => {
  t.after(() => { fake.props = {}; });
  const { post } = await import(join(MOD, "notices.js"));
  fake.shared = {};
  for (let n = 0; n < 40; n++) post({ title: `notice ${n}`, body: n % 3 ? "" : "a body long enough to wrap onto a second line in the bell's list" });
  fake.props = { dialog: "notices", overlay: "ov1" };
  const cx = fakeCx();
  const list = new Coordinator();
  list.init({}, cx);
  const rows = () => find(list.render(cx), "nt-list").kids;
  assert.equal(rows().length, 40, "every notice is in the scrolled list");
  const top = () => fake.shared[NOTICES][0].at;
  find(list.render(cx), `nt-${top()}`).handlers.on_hover(true, cx);
  for (const left of [39, 38, 37]) {
    const at = top();
    find(list.render(cx), `nt-${at}-read`).handlers.on_click(null, cx);
    assert.equal(rows().length, left);
    assert.equal(find(list.render(cx), `nt-${at}`), null);
    assert.ok(find(list.render(cx), `nt-${top()}-read`), "the next notice's Mark read is drawn without the mouse moving");
  }
  const last = fake.shared[NOTICES].at(-1).at;
  find(list.render(cx), `nt-${last}`).handlers.on_hover(true, cx);
  find(list.render(cx), `nt-${last}-read`).handlers.on_click(null, cx);
  assert.equal(rows().filter((r) => find(r, `${r._id}-read`)).length, 0, "nothing hovered once the last is read");
});


test("a group's icon is picked from Lucide's whole library: the picker shows every icon, a filter narrows it, and an icon found is picked; one saved before shows picked", async (t) => {
  const { GroupDialog } = await import(join(MOD, "group-dialog.js"));
  t.after(() => { fake.exec = null; fake.props = {}; });
  await hubWith({ repos: ["org/web"], hub: { machines: ["mini"] }, groups: { team: { name: "Web team", icon: "flask", repos: [], lead: null, created: "t", follower_requests: [] } } });
  const calls = [];
  fake.exec = async (_cmd, args) => {
    calls.push(args.join(" "));
    return { code: 0, stdout: JSON.stringify({ id: "team", name: "Web team", repos: [], slots: [] }), stderr: "" };
  };
  fake.props = { dialog: "group", id: "team" };
  const cx = fakeCx();
  const d = new GroupDialog(null, cx);
  await cx.settle();
  const cells = (tree) => find(tree, "gd-icon").kids.flatMap((row) => row.kids.map((c) => c._id.slice("gd-icon-".length)));
  let tree = d.render(theme);
  assert.deepEqual(cells(tree), ["none", ...iconNames()], "People, then every one of Lucide's icons");
  assert.ok(textOf(tree).includes(`${iconNames().length} icons from Lucide.`), textOf(tree));
  assert.equal(find(tree, "gd-icon-flask-conical").kids[0].path, `coordinator/icons/${ICONS_VERSION}/flask-conical.svg`);
  // Typing narrows it to what matches, People gone with it.
  d.filterInput.set_value("flask");
  tree = d.render(theme);
  assert.deepEqual(cells(tree), matchIcons("flask"));
  assert.ok(cells(tree).length < 10 && cells(tree).includes("flask-round"), cells(tree).join(", "));
  assert.ok(textOf(tree).includes(`${matchIcons("flask").length} of ${iconNames().length} icons match.`), textOf(tree));
  d.filterInput.set_value("database");
  tree = d.render(theme);
  assert.ok(cells(tree).includes("database-zap") && !cells(tree).includes("flask-round"));
  // A press in the gap after a cell picks nothing.
  pickIcon(tree, "gd-icon", "database-zap", cx, SWATCH.cell + 1);
  await cx.settle();
  assert.ok(!calls.some((c) => c.includes("--icon")), calls.join("\n"));
  pickIcon(tree, "gd-icon", "database-zap", cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.includes("group edit team --icon database-zap")), calls.join("\n"));
  d.filterInput.set_value("zzqqxx");
  tree = d.render(theme);
  assert.deepEqual(cells(tree), []);
  assert.ok(textOf(tree).includes("No icon matches zzqqxx."), textOf(tree));
});

test("a slot with something waiting for the user shows the blocked dot on its row, whatever its agent is doing, saying what: a script to review, a Runbook held or a Wait for the user", async () => {
  const SLOT = { machine: "mini", properties: [], badges: [] };
  const asks = { template: null, held: false, next: 2, sections: { "": [{ add: { id: "script", kind: "wait", text: "Approve coordinator/deploy for later use", with: { for: "script", script: "coordinator/deploy" }, beside: true }, after: null, by: "coordinator@herdr-mod", at: "t" }] }, states: { script: { state: "running", at: "t" } }, copies: {} };
  const held = { template: null, held: true, next: 1, sections: { "": [{ add: { id: "go", kind: "work", text: "Go." }, after: null, by: null, at: "t" }] }, states: {}, copies: {} };
  await hubSlot({
    slots: { "coordinator@herdr-mod": { ...SLOT, plugins: { runbook: asks } }, "api@herdr-mod": { ...SLOT, plugins: { runbook: held } }, "web@herdr-mod": SLOT },
    agents: { "coordinator@herdr-mod": { machine: "mini", address: "mini/t2", status: "idle" }, "api@herdr-mod": { machine: "mini", address: "mini/t3", status: "working" }, "web@herdr-mod": { machine: "mini", address: "mini/t4", status: "idle" } },
    repoPlugins: { coordinator: { plugins: { scripts: { items: [{ name: "deploy", proposed: { path: "d.sh", hash: "c".repeat(64), content: "#!/bin/sh\n", description: "Deploys", args: null, by: "coordinator@herdr-mod", at: "t" } }] } } } },
    issues: { "herdr-mod": { title: "The rebuild", repos: ["coordinator", "api", "web"], body: "" } },
  });
  fake.spaces = [];
  fake.agents = [];
  const view = new Coordinator();
  const cx = fakeCx();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.match(String(find(tree, "waits-hs-coordinator@herdr-mod")?.tooltip), /^Waiting for you: review the script coordinator\/deploy/, "a script it proposed, though its agent is idle");
  assert.match(String(find(tree, "waits-hs-api@herdr-mod")?.tooltip), /its Runbooks wait for your approval/, "a Runbook held, though its agent works");
  assert.ok(!find(tree, "waits-hs-web@herdr-mod"), "nothing waiting: its agent's own glyph");
  find(tree, "waits-hs-coordinator@herdr-mod").handlers.on_click(null, { stop_propagation() {} });
  assert.deepEqual(fake.overlays.at(-1)?.props, { dialog: "script-review", slot: "coordinator@herdr-mod", address: "script" }, "its dot opens that script's review");
  await cx.settle();
});
