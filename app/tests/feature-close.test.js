// The Close Prompt (feature-close.js): closing a slot or an issue, offering the other, and closing only what's ticked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { MOD } from "./helpers.js";
import { slotView, issuesState, SLOT } from "./feature-helpers.js";

const { NOTICES } = await import(join(MOD, "notices.js"));
const REPOS = ["org/coordinator", "org/api", "org/demo"];
const SPACE = { id: "sp1", folder: "/Users/u/.herdr/worktrees/coordinator/herdr-mod", machine: "mini", name: "herdr-mod", status: "working" };
const API_SPACE = { id: "sp2", folder: "/Users/u/.herdr/worktrees/api/herdr-mod", machine: "box", name: "herdr-mod", status: "idle" };
// Another slot of the issue's repo that landed for it, its worktree still on box.
const OLD_SPACE = { id: "sp3", folder: "/Users/u/.herdr/worktrees/coordinator/old", machine: "box", name: "old", status: "idle" };
const OLD = { "coordinator@old": { machine: "box", properties: [], badges: [], issue: "herdr-mod", landing: { state: "landed", note: "abc", at: "t" } } };

// The Close Prompt opened `from` a slot's space or an issue, over these issues (and `slots` beside theirs) and these
// spaces, its machines answering: each worktree's state (by its folder, from `held`: [dirty, unpushed, unlanded]),
// removals, and the hub's issue close, every call kept in `calls`.
async function closePrompt(from, issues, { spaces = [SPACE], held = {}, slots = {} } = {}) {
  const made = issuesState(issues);
  const calls = [];
  const exec = async (_cmd, args) => {
    const a = args.join(" ");
    calls.push(a);
    const lose = / slot lose (\S+)@(\S+)/.exec(a);
    if (lose) {
      const h = held[`/Users/u/.herdr/worktrees/${lose[1]}/${lose[2]}`] ?? [0, 0, 0];
      if (h === "gone") return { code: 0, stdout: JSON.stringify({ machine: null, gone: true }), stderr: "" };
      const [dirty, unpushed, unlanded] = h;
      return { code: 0, stdout: JSON.stringify({ dirty, unpushed, unlanded, main: "/m" }), stderr: "" };
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const v = await slotView({}, { state: { repos: REPOS, ...made, slots: { ...made.slots, ...slots } }, exec });
  v.fake.spaces = spaces;
  delete v.fake.shared[NOTICES];
  const shown = v.popup({ dialog: "close", ...from });
  await v.cx.settle();
  const draw = () => shown.render(v.cx);
  const click = async (id) => {
    find(draw(), id).handlers.on_click(null, v.cx);
    await v.cx.settle();
  };
  return { ...v, dialog: shown.shown, calls, click, draw, text: () => textOf(draw()), has: (id) => Boolean(find(draw(), id)) };
}
// The slots the hub was asked to close (its space's terminals ended, its worktree removed), as repo/group.
const removed = (calls) => calls.filter((c) => c.includes(" slot close ")).map((c) => c.match(/ slot close (\S+)@(\S+)/).slice(1).join("/"));
const issueClosed = (calls) => calls.some((c) => c.includes("issue close coordinator#herdr-mod"));
const working = (repo, more = {}) => ({ repo, status: "working", ...more });

test("closing a slot that is its issue's last open slot offers the issue, unticked, and says what work it hasn't landed", async () => {
  const p = await closePrompt({ slot: "coordinator@herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator", "api"], slots: [working("coordinator")] }], { held: { "/Users/u/.herdr/worktrees/coordinator/herdr-mod": [2, 1, 3] } });
  for (const want of ["Close coordinator@herdr-mod?", "Pick what to close. What you leave unticked stays.", "Slot coordinator@herdr-mod", "~/.herdr/worktrees/coordinator/herdr-mod, on mini, its branch with it once landed, and takes the slot off the list.",
    "Unlanded work: 2 uncommitted changes, lost on closing; 3 commits not landed, kept on its branch (1 only on mini).", "Issue herdr-mod", "\"The rebuild\". This is its last open slot.", "Cancel", "Close", "Esc"]) assert.ok(p.text().includes(want), want);
  assert.deepEqual([p.dialog.ticked("coordinator@herdr-mod"), p.dialog.ticked("issue")], [true, false], "what was clicked is ticked, the issue not");
  // Ticked, the issue closes too, after the slot.
  await p.click("cl-issue");
  await p.click("cl-close");
  assert.deepEqual(removed(p.calls), ["coordinator/herdr-mod"]);
  assert.ok(p.calls.findIndex((c) => c.includes(" slot close ")) < p.calls.findIndex((c) => c.includes("issue close coordinator#herdr-mod")), "the slot first, then the issue");
  assert.ok(p.calls.some((c) => c.includes("slot close coordinator@herdr-mod --on mini --shown") && c.includes('"dirty":2')), "closed by the hub, over what it showed");
  assert.ok(!p.fake.runs.some(([n]) => n === "space.close"), "the mod closes no space itself");
  assert.deepEqual(p.fake.shared[NOTICES] ?? [], [], "a close the user asked for is routine: no notice");
});

test("an unticked issue stays open: closing just the slot leaves it", async () => {
  const p = await closePrompt({ slot: "coordinator@herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator"], slots: [working("coordinator")] }]);
  assert.ok(p.has("cl-issue"));
  await p.click("cl-close");
  assert.deepEqual(removed(p.calls), ["coordinator/herdr-mod"]);
  assert.ok(!issueClosed(p.calls), "the issue stays open");
});

test("closing a slot whose issue has other open slots names them, and doesn't offer the issue", async () => {
  const p = await closePrompt({ slot: "coordinator@herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator"], slots: [working("coordinator")] }], { spaces: [SPACE, OLD_SPACE], slots: OLD });
  assert.ok(!p.has("cl-issue"));
  assert.ok(p.text().includes("Issue herdr-mod stays open: coordinator@old is still open."), p.text());
  assert.ok(!p.text().includes("Slot coordinator@old"), "only the slot clicked is offered");
});

test("closing an issue lists its open slots, unticked, each with its machine and unlanded work; only what's ticked closes", async () => {
  const issues = [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator", "api"], slots: [working("coordinator"), working("api", { machine: "box" })] }];
  const at = { spaces: [SPACE, OLD_SPACE, API_SPACE], held: { "/Users/u/.herdr/worktrees/coordinator/herdr-mod": [0, 0, 4] }, slots: OLD };
  let p = await closePrompt({ slug: "coordinator#herdr-mod" }, issues, at);
  const text = p.text();
  for (const want of ["Close issue coordinator#herdr-mod?", "Issue herdr-mod", "\"The rebuild\".", "Slot coordinator@herdr-mod", "on mini", "Unlanded work: 4 commits not landed, kept on its branch.", "Slot coordinator@old", "on box"]) assert.ok(text.includes(want), want);
  assert.ok(!text.includes("api@herdr-mod"), "api's herdr-mod is api's own issue");
  assert.ok(!text.includes("last open slot"));
  assert.ok(text.indexOf("Issue herdr-mod") < text.indexOf("Slot coordinator@herdr-mod"), "what was clicked comes first");
  assert.deepEqual(["issue", "coordinator@herdr-mod", "coordinator@old"].map((k) => p.dialog.ticked(k)), [true, false, false]);
  // Closed with nothing more ticked: the issue alone; its slots keep running.
  await p.click("cl-close");
  assert.ok(issueClosed(p.calls));
  assert.deepEqual(removed(p.calls), []);
  // One slot ticked too: that slot closes, then the issue; the other stays.
  p = await closePrompt({ slug: "coordinator#herdr-mod" }, issues, at);
  await p.click("cl-coordinator@old");
  await p.click("cl-close");
  assert.deepEqual(removed(p.calls), ["coordinator/old"]);
  assert.ok(issueClosed(p.calls));
  assert.ok(p.calls.some((c) => c.includes("slot close coordinator@old --on box")));
});

test("the Close Prompt leaves out what doesn't apply, and closes nothing with nothing ticked", async () => {
  // A slot with no issue: the slot alone.
  let p = await closePrompt({ slot: "coordinator@herdr-mod" }, []);
  assert.ok(p.has("cl-coordinator@herdr-mod") && !p.has("cl-issue"));
  assert.ok(!p.text().includes("Issue"));
  // A slot of a closed issue: the slot alone.
  p = await closePrompt({ slot: "coordinator@herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", state: "closed", repos: ["coordinator"], slots: [working("coordinator")] }]);
  assert.ok(!p.has("cl-issue"));
  // An issue with no slot open (none started, as the hub has it): the issue alone.
  p = await closePrompt({ slug: "herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator"], slots: [{ repo: "coordinator", status: "not started" }] }], { spaces: [] });
  assert.ok(p.has("cl-issue") && !p.text().includes("Slot "));
  // Unticked, Close can't be pressed, and Enter closes nothing.
  await p.click("cl-issue");
  assert.ok(!find(p.draw(), "cl-close").handlers.on_click, "Close is off");
  p.dialog.run(p.cx);
  assert.ok(!issueClosed(p.calls));
});

test("closing a slot never started (no space, no machine) offers it, with nothing to lose, and the hub closes it", async () => {
  const slots = { "coordinator@herdr-mod": { machine: null, properties: [], badges: [], issue: null } };
  const p = await closePrompt({ slot: "coordinator@herdr-mod" }, [], { spaces: [], slots, held: { "/Users/u/.herdr/worktrees/coordinator/herdr-mod": "gone" } });
  for (const want of ["Close coordinator@herdr-mod?", "Slot coordinator@herdr-mod", "It has no worktree: closing takes the slot off the list."]) assert.ok(p.text().includes(want), want);
  await p.click("cl-close");
  assert.ok(p.calls.some((c) => c.includes("slot close coordinator@herdr-mod --on  --shown") && c.includes('"gone":true')), "closed by the hub, on no machine");
});

test("a slot with its PR still open says, in the Close Prompt, the PR stays and still lands it", async () => {
  const slots = { "coordinator@herdr-mod": { machine: "mini", properties: [], badges: [], issue: "herdr-mod", landing: { state: "pr", url: "https://github.com/o/r/pull/3" } } };
  const p = await closePrompt({ slot: "coordinator@herdr-mod" }, [{ slug: "herdr-mod", title: "The rebuild", repos: ["coordinator"], slots: [working("coordinator")] }], { slots });
  assert.ok(p.text().includes("Its pull request stays open (https://github.com/o/r/pull/3), and still lands it when it merges; the slot leaves the list then."));
});

test("the Slot view's Close, an issue's popup's Close and its dialog's Close open the Close Prompt, a slot's with no space here too; never for the Error Watcher's slot", async () => {
  const issues = { "the-work": { title: "The work", repos: ["demo"], body: "" } };
  const { view, cx, popup, fake, theme, event } = await slotView({}, { state: { issues }, record: { issue: "the-work", machine: null } });
  const close = find(view.render(theme), "slot-close");
  assert.ok(close, "a slot with no space here, never started, has Close");
  await event({ type: "slot.set", slot: SLOT, fields: { machine: "mini" } });
  assert.ok(!find(view.render(theme), "slot-close"), "one on a machine with no space here (its agent ended) has none: it's resumed, not closed");
  await event({ type: "slot.set", slot: SLOT, fields: { machine: null } });
  const paths = [];
  const walk = (n) => { if (typeof n.path === "string") paths.push(n.path); n.kids.forEach(walk); };
  walk(close);
  assert.deepEqual([close.tooltip, paths], ["Close", ["mods/coordinator/trash.svg"]], "Close is a trash can");
  close.handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "close", slot: SLOT });
  find(popup({ dialog: "issue-show", repo: "demo", slug: "the-work" }).render(cx), "iv-state").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "close", slug: "demo#the-work" });
  const dialog = popup({ dialog: "issue", slug: "demo#the-work" });
  const overlay = fake.props.overlay;
  await cx.settle();
  dialog.shown.fill?.();
  find(dialog.render(cx), "is-state").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "close", slug: "demo#the-work" });
  assert.equal(fake.closed.at(-1), overlay, "the issue's own dialog gives way to it");
  await event({ type: "errorWatch.set", change: { slot: SLOT } });
  assert.ok(!find(view.render(theme), "slot-close"), "the Error Watcher's slot is never closed");
});
