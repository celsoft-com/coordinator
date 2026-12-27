// Runbook, its data side (shared/features.js): a slot's own Runbook (shared/runbook.js), the tasks (Steps) of its
// work: the Runbooks the Templates Feature keeps that were added to it, and tasks added by hand, handed to its agent one
// at a time by the hub side (hub/feature-runbook.js). Kept as { template (null, but for one from before), for (the
// issue a Runbook was last added for, when an issue's start added it), held, next, sections, states }. Pure: loaded by
// Node and by the mod.

import { adding, change, resolve, withSkipped, next, onRunbook, copied, itemAt, stepsIn, resultNamed, agentsStep, issueOf, bound, stepForm, finished } from "./runbook.js";
import { waitOf, askOf, asksUser } from "./waits.js";
import { parseIssue, parseSlot, slotGroupOf, UNREACHABLE, WORKTREE } from "./shared.js";
import { libraryOf } from "./feature-templates.js";
import { leftOpen } from "./derive.js";

const EMPTY = { template: null };
// State's mark that a Re-apply keeps what has started, and an agent's what the user made (`reapply.keeps`).
export const REAPPLY_KEEPS = "reapply-keeps";
const FRESH = { template: null, held: false, sections: {}, states: {}, next: 1 };


// A slot's Runbooks with its task list's open tasks ([{ id, text }]) added after what it holds, in order, as tasks
// added by hand (`task-<id>`), once, as the task list was retired.
export function withTasks(runbook, tasks, state, at) {
  const base = onRunbook(runbook) ? runbook : { ...FRESH, ...(runbook?.for ? { for: runbook.for } : {}) };
  let items = [];
  try {
    items = resolve(base, libraryOf(state)).items;
  } catch {}
  let after = items.at(-1)?.id ?? null;
  const ops = tasks.map((x) => {
    const op = { add: { id: `task-${x.id}`, kind: "work", text: x.text }, after, by: null, at };
    after = op.add.id;
    return op;
  });
  return { ...base, sections: { ...base.sections, "": [...(base.sections?.[""] ?? []), ...ops] } };
}

// What a slot knows of itself, named in its tasks as {repo}, {branch}...; null where it knows nothing.
export function factsOf(state, slot) {
  const r = state.slots?.[slot] ?? {};
  const { repo = null, group: id = null } = parseSlot(slot) ?? {};
  const group = slotGroupOf(state, slot);
  const issue = r.issue ? (parseIssue(r.issue) ? r.issue : `${repo}#${r.issue}`) : null;
  const i = parseIssue(issue);
  const machine = state.agents?.[slot]?.machine ?? r.machine ?? null;
  const home = machine ? (state.stats?.[machine]?.home ?? null) : null;
  return {
    repo,
    slot,
    branch: r.branch ?? id,
    // Its full path on its machine, so a script given it needs no shell; unknown until that machine's home is read.
    worktree: repo && id && home ? `${home}/${WORKTREE(repo, id)}` : null,
    machine,
    group: state.groups?.[group]?.name ?? group,
    lead: state.groups?.[group]?.lead ?? null,
    issue,
    issue_title: i ? (state.issues?.[i.repo]?.[i.slug]?.title ?? null) : null,
    leash: i ? (state.issues?.[i.repo]?.[i.slug]?.leash ?? "gated") : null,
    role: roleOf(state, slot),
  };
}

// The slot's part in its group, always known: its lead, a one-off follower, a Kept Follower, or alone (no lead).
export function roleOf(state, slot) {
  const lead = state.groups?.[slotGroupOf(state, slot)]?.lead ?? null;
  if (!lead) return "alone";
  if (lead === slot) return "lead";
  return state.slots?.[slot]?.keep ? "kept" : "follower";
}

// The issue an item of the slot's Runbook is for, as repo#slug (shared/runbook.js issueOf), else the slot's own.
export function issueFor(state, slot, tree, x) {
  const at = issueOf(tree, x) ?? state.slots?.[slot]?.issue ?? null;
  if (!at) return null;
  return parseIssue(at) ? at : `${parseSlot(slot)?.repo}#${at}`;
}

// The facts of the issue a Goal was added for (its slug, in the slot's repo): {issue}, {issue_title}, {leash}.
export function issueFactsOf(state, slot, slug) {
  const repo = parseSlot(slot)?.repo;
  const i = state.issues?.[repo]?.[slug];
  return { issue: `${repo}#${slug}`, issue_title: i?.title ?? null, leash: i ? (i.leash ?? "gated") : null };
}

// A slot's Runbook as it stands, its tasks filled with its facts, a Goal's with its issue's. Resolved again only when
// what it's made from changed (the Runbook, the Runbooks its library holds, its facts' values, its repo's issues):
// State is never changed in place and keeps what an Event doesn't touch, while every view draws a slot's Runbook, and
// Herdr interrupts a draw past 50ms.
const trees = new WeakMap();
export function treeOf(runbook, state, slot) {
  const lib = libraryOf(state, slot);
  const facts = factsOf(state, slot);
  const key = JSON.stringify(facts);
  const issues = state.issues?.[parseSlot(slot)?.repo];
  const kept = trees.get(runbook);
  if (kept?.key === key && kept.issues === issues && kept.own === lib.own && kept.scopes.length === lib.scopes.length && kept.scopes.every((x, i) => x === lib.scopes[i])) return kept.tree;
  const resolved = resolve(runbook, lib, { facts, issueFacts: (slug) => issueFactsOf(state, slot, slug) });
  const tree = { ...resolved, items: withSkipped(resolved.items) };
  trees.set(runbook, { key, issues, own: lib.own, scopes: lib.scopes, tree });
  return tree;
}

// The issue a slot works on, as its Runbook says: that of the Goal holding what it's on (its agent's running Work Step,
// else the running Step begun last, else the next one ready), as repo#slug; null when it's on nothing, or on what no
// issue was added for.
export function goalIssueOf(state, slot) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return null;
  const tree = treeOf(runbook, state, slot);
  const { ready, ...now } = next(tree);
  // What waits beside its work is never what it's on.
  const running = now.running.filter((x) => !x.beside);
  const x = running.find(agentsStep) ?? running.reduce((a, b) => ((b.at ?? "") > (a?.at ?? "") ? b : a), null) ?? ready[0];
  const at = x ? (issueOf(tree, x) ?? (runbook.template ? runbook.for ?? null : null)) : null;
  if (!at) return null;
  return parseIssue(at) ? at : `${parseSlot(slot)?.repo}#${at}`;
}

// The Work Step a slot's agent is on, or null.
export const currentOf = (runbook, state, slot) => (onRunbook(runbook) ? next(treeOf(runbook, state, slot)).running.find(agentsStep) ?? null : null);

// Whether a Wait puts the document `name` before the user: for its own approval, or beside their word on the Wait.
export const puts = (x, name) => x.kind === "wait" && ["document", "user"].includes(x.with?.for ?? "user") && x.with?.document === name;

// Whether the document `name` a slot publishes on `issue` now is for the user's approval: a Wait of its Runbook still to
// finish waits on it, by its name or as the result of the Work Step its agent is on.
export function forApproval(state, slot, name, issue) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return false;
  const tree = treeOf(runbook, state, slot);
  const on = next(tree).running.find(agentsStep)?.address;
  return stepsIn(tree.items).some((x) => x.kind === "wait" && x.with?.for === "document" && !["done", "skipped"].includes(x.state) && issueFor(state, slot, tree, x) === issue && (x.with.document === name || (on && resultNamed(tree, x, x.with.document) === on)));
}

// The issues a slot's document `name` is on now, as its Runbook says: that of each running Wait that puts it before the user, and
// (`working`, publishing) that of the Work Step its agent is on.
export function documentIssues(state, slot, name, { working = false } = {}) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return [];
  const tree = treeOf(runbook, state, slot);
  const on = next(tree).running.filter((x) => puts(x, name) || (working && agentsStep(x)));
  return [...new Set(on.map((x) => issueFor(state, slot, tree, x)).filter(Boolean))].sort();
}

// Why a slot's agent can't publish the document `name` on `issue` now, or null when it can: from the Work Step it's
// on, which shows it, or, while a Wait of its Runbook waits on that document, again, which that Wait shows; each on the
// issue it's for. Never from nowhere, where no Step would show it.
export function unpublishable(state, slot, name, issue) {
  const at = documentIssues(state, slot, name, { working: true });
  if (!at.length) return `Publish a document from a Step of your Runbook, so the user sees it there: you're on none now. Add a task for it (\`step\` with change { add }) and publish from that; while a Wait waits on a document, republish that one.`;
  if (!at.includes(issue)) return `Publish ${name} on ${issue} from a Step for that issue: yours now are for ${at.join(" and ")}.`;
  return null;
}

// What a slot's agent is told of its Runbook: its current Step alone, how to close it, and nothing ahead of it.
export function stepText(runbook, state, slot, { last = true } = {}) {
  if (!onRunbook(runbook)) return "Your slot isn't on a Runbook.";
  const tree = treeOf(runbook, state, slot);
  const x = next(tree).running.find(agentsStep);
  if (x) {
    const options = Object.entries(x.options).map(([name, o]) => `${name}: ${o.value} (of ${o.choices.join(", ")}${o.owner === "user" ? "; the user's to choose" : ""})`);
    return [
      `Your current Step, ${x.address}:`,
      x.kind === "replace" ? replacing(tree, x) : x.text,
      ...(x.skills?.length ? [`Invoke these skills for it first: ${x.skills.join(", ")}.`] : []),
      ...(options.length ? [`Its Options: ${options.join("; ")}.`] : []),
      "Do only this Step. When it's done, send `step` with close true (and a note when there's something to say); the answer gives your next Step.",
    ].join("\n");
  }
  const led = followersText(state, slot);
  if (next(tree).done) return `Your Runbook is done.${last ? lastOf(runbook, tree) : ""}${openText(state, slot)}\n${led ? `${led}\n${LEFT}` : AFTER_DONE}`;
  if (tree.held) return "Your Runbook waits for the user to approve it: end your turn. You'll be sent your first Step.";
  const now = [...next(tree).running, ...next(tree).ready].filter((x) => !agentsStep(x)).map((x) => standing(state, slot, x));
  const undecided = !now.length && next(tree).ready.length === 0;
  return [
    "Nothing in your Runbook is yours to do now. Where it stands:",
    ...(now.length ? now.map((x) => `- ${x}`) : [undecided ? "- its next task waits on a value not known yet (an Option or an earlier result its `if` names)." : "- Coordinator is about to begin its next task."]),
    ...(led ? [led] : []),
    `${led ? "Then end" : "End"} your turn: you'll be sent your next Step, or told once your Runbook is done. Tell the user only this, never a guess.`,
  ].join("\n");
}

// The slots following `lead` in the group it leads; none for a slot that leads none.
export function followersOf(state, lead) {
  const group = slotGroupOf(state, lead);
  if (!lead || state.groups?.[group]?.lead !== lead) return [];
  return Object.keys(state.slots ?? {}).filter((s) => s !== lead && slotGroupOf(state, s) === group).sort();
}

// Whether a slot landed for the issue `id` (repo#slug), with no more to do for it.
const landedFor = (r, id) => r.landing?.state === "landed" && !r.landing.more && (r.landing.issue ?? r.issue) === id;

// How a started slot stands for its lead: { working, needs }. `working`: it has unfinished tasks, or an open issue it's
// neither landed for nor done with. `needs`: what keeps it from going on by itself, each { key, why }, the same key as
// long as it's the same thing: a landing that failed, a start that did, a prompt its agent is blocked on, a Wait for the
// user while its agent rests or is gone, a task its agent rests on, or an open issue nobody is on once its tasks are done
// without landing. One that may only be on its way has `later`, what it may be: "starting", a task no agent runs for;
// "resting", one its agent rests on, between two turns; "running", one it rests on while a program of its own runs, whose
// end wakes it. What Coordinator runs or waits on itself needs nothing.
export function standingOf(state, slot) {
  const r = state.slots?.[slot];
  if (!r?.machine || r.closed) return { working: false, needs: [] };
  const runbook = r.plugins?.runbook;
  let tree = null;
  try {
    tree = onRunbook(runbook) ? treeOf(runbook, state, slot) : null;
  } catch {}
  const now = tree ? next(tree) : { running: [], ready: [], done: true };
  const id = r.issue ?? null;
  const issue = parseIssue(id);
  const kept = issue ? state.issues?.[issue.repo]?.[issue.slug] : null;
  const open = Boolean(kept) && kept.state !== "closed" && !landedFor(r, id);
  const working = !now.done || (open && !endedOn(state, slot, id));
  const agent = state.agents?.[slot] ?? null;
  if (agent?.status === UNREACHABLE) return { working, needs: [] };
  const needs = [];
  const step = (x) => `${x.address}${x.text ? ` (${brief(x.text)})` : ""}`;
  // A landing taken out of its queue, or waiting on a rebase, is on its way; any other that failed isn't.
  if (!["withdrawn", ...LANDING].includes(r.landing?.state))
    for (const x of stepsIn(tree?.items).filter((s) => s.kind === "action" && s.with?.action === "land" && !finished(s) && s.failed?.length))
      needs.push({ key: `landing ${x.address} ${x.failed.at(-1).at}`, why: `its landing failed: ${brief(x.failed.at(-1).why)}` });
  if (agent?.status === "blocked") return { working, needs: [...needs, { key: `blocked ${agent.address} ${agent.turn}`, why: "its agent is blocked on a prompt in its terminal" }] };
  if (agent && agent.status !== "idle" && agent.status !== "done") return { working, needs };
  if (!agent && r.failed) return { working, needs: working ? [...needs, { key: `failed ${r.failed.at}`, why: `its agent couldn't start: ${brief(r.failed.why)}` }] : needs };
  if (tree?.held) return { working, needs: [...needs, { key: "held", why: "waits for the user to approve its Runbook" }] };
  const asks = now.running.filter((x) => (askOf(x) ? !askOf(x).quiet && asksUser(state, slot, x) : x.kind === "wait" && byUser(x)));
  const on = now.running.find(agentsStep);
  if (asks.length) needs.push(...asks.map((x) => ({ key: `wait ${x.address} ${x.at}`, why: `waits for the user to ${asked(x)}: ${step(x)}` })));
  else if (on && agent) needs.push({ key: `rests ${on.address} ${on.at} ${agent.address} ${agent.turn}`, later: agent.running ? "running" : "resting", why: `its agent stopped with its task unfinished${agent.running ? ", a program it started still running" : ""}: ${step(on)}` });
  else if (on) needs.push({ key: `stopped ${on.address} ${on.at}`, later: "starting", why: `no agent runs for its task: ${step(on)}` });
  else if (!now.done && !now.running.length && !now.ready.length) needs.push({ key: "undecided", why: "its next task waits on a value nobody has given yet" });
  else if (now.done && open && !Object.entries(state.slots).some(([s, q]) => s !== slot && q.issue === id && !landedFor(q, id) && !endedOn(state, s, id)))
    needs.push({ key: `idle ${id}`, why: `its tasks are done, but it hasn't landed ${id}, which is still open` });
  return { working, needs };
}

// A task's text, or a reason, as one short line.
const brief = (text) => {
  const line = String(text ?? "").trim().split("\n")[0];
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

// Each follower of `lead` that has work or needs something: { slot, issue, working, needs }.
export const followersAtWork = (state, lead) =>
  followersOf(state, lead).map((slot) => ({ slot, issue: state.slots[slot].issue ?? null, ...standingOf(state, slot) })).filter((f) => f.working || f.needs.length);

// A follower and what it needs, as its lead is told it.
export const needText = ({ slot, issue }, needs) => `- ${slot}${issue ? ` (${issue})` : ""}: ${needs.map((n) => n.why).join("; ")}`;

// What a lead does about a follower that needs it, and that it's told of the next by itself.
export const SEE_TO = "See to each: make the calls you can make, `message` it to get it going, close one that's finished with `close_follower`, and leave the user only what only they can decide. Coordinator tells you as soon as a follower needs you, starting you if you've rested, so set no wake-up for it.";

// A lead with followers at work told how they stand, in place of there being nothing to do; empty for any other slot.
// One that may only be on its way (`later`) is counted among those at work.
function followersText(state, slot) {
  const at = followersAtWork(state, slot);
  if (!at.length) return "";
  const need = at.map((f) => [f, f.needs.filter((n) => !n.later)]).filter(([, needs]) => needs.length);
  const rest = at.filter((f) => !need.some(([n]) => n === f)).map((f) => f.slot);
  return [
    `You lead ${at.length} follower${at.length > 1 ? "s" : ""} with work open, so look after them before you end your turn.`,
    ...(need.length ? ["These need you:", ...need.map(([f, needs]) => needText(f, needs))] : ["None needs you now."]),
    ...(rest.length ? [`At work: ${rest.join(", ")}.`] : []),
    SEE_TO,
  ].join("\n");
}

// The tasks finished between two of a slot's Runbooks by anything but its agent's own close (a Wait the user closed, a
// Step Coordinator ran), each with how it finished, in the order they finished; empty when none. What a Feature's kind
// of Wait was closed with is told whole, its answer being what the agent asked for; one of a quiet kind isn't told.
export function finishedText(before, after, state, slot) {
  if (!onRunbook(after)) return "";
  const was = before?.states ?? {};
  const tree = treeOf(after, state, slot);
  const lines = Object.entries(after.states ?? {})
    .filter(([a]) => !waitOf(itemAt(tree, a))?.quiet)
    .filter(([a, s]) => ["done", "skipped"].includes(s.state) && !["done", "skipped"].includes(was[a]?.state) && s.by !== slot)
    .sort((a, b) => String(a[1].at).localeCompare(String(b[1].at)))
    .map(([a, s]) => {
      const x = itemAt(tree, a);
      const answer = waitOf(x) && s.state === "done" ? [s.note, s.result].filter((v) => v != null && v !== "").join("\n") : "";
      const how = answer ? answer : s.state === "skipped" ? "skipped" : s.note ?? (s.result != null ? String(s.result).split("\n")[0].slice(0, 200) : x?.kind !== "wait" ? "done" : (x.with?.for ?? "user") === "user" ? "the user closed it" : "its wait is over");
      return `- ${a}${x?.text ? ` (${x.text})` : ""} finished: ${how}`;
    });
  return lines.length ? `Finished since your last Step:\n${lines.join("\n")}\n` : "";
}

// The Steps of a slot's Runbook whose begun or finished state is still owed something (shared/runbook.js `owed`): its
// document put before the user, or its agent told; never one finished of a quiet kind, which nobody is told of.
export function owedOf(runbook, state, slot) {
  if (!onRunbook(runbook) || !Object.values(runbook.states ?? {}).some((s) => s.owed)) return [];
  const tree = treeOf(runbook, state, slot);
  return Object.entries(runbook.states).filter(([, s]) => s.owed).map(([a]) => itemAt(tree, a)).filter((x) => x && !(finished(x) && waitOf(x)?.quiet));
}

// What a change to a slot's Runbook (`before` it and `after` it) added that waits its turn now, and behind what; empty
// when it added nothing, or what it added has begun.
export function queuedText(before, after, state, slot) {
  const now = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(now)) return "";
  const tree = treeOf(now, state, slot);
  const addresses = (runbook) => Object.entries(runbook?.sections ?? {}).flatMap(([path, ops]) => ops.filter((o) => o.add).map((o) => [path, o.into, o.add.id].filter(Boolean).join("/")));
  const had = new Set(addresses(before));
  // Its kept states, never a task's own: one its `if` skips is so before its Runbook begins.
  const begun = (a) => Object.keys(now.states ?? {}).some((k) => k === a || k.startsWith(`${a}/`));
  const added = addresses(after).filter((a) => !had.has(a) && !begun(a)).map((a) => itemAt(tree, a)).filter(Boolean);
  if (!added.length) return "";
  const said = added.map((x) => {
    const what = x.goal ?? x.text?.split("\n")[0].slice(0, 200);
    const issue = x.issue ? ` (${parseIssue(x.issue) ? x.issue : `${parseSlot(slot)?.repo}#${x.issue}`})` : "";
    return `${x.address}${what ? `, ${what.replace(/\.$/, "")}` : ""}${issue}`;
  });
  const { running } = next(tree);
  const on = running.find(agentsStep);
  const behind = on ? `your current Step, ${on.address}` : `what your Runbook waits on now${running.length ? `, ${running.map((x) => x.address).join(", ")}` : ""}`;
  return `Added to your Runbook: ${said.join("; ")}. ${added.length > 1 ? "They wait" : "It waits"} behind ${behind}.`;
}

// What an agent whose Runbook is done is told to do with what's left, so it never asks the user in chat.
const LEFT = "Anything left goes in your Runbook, never a question in chat: committed work not landed yet is the land Runbook (`step` with change { use: \"land\", goal: what this landing is for, in a few words }), which asks the user to Land; what you'd ask the user is a Wait for them (`step` with change { add: { kind: \"wait\", text, with } }, whose forms `catalog` for `step` gives: a question they answer, or their go-ahead), its text or document saying everything they need, never what's only in chat.";
export const AFTER_DONE = `${LEFT} With nothing left, end your turn.`;

// How an agent records an approval the user gives in its own session, told while a Wait waits on one.
const IN_WORDS = " If the user approves it in your own session, in words, record it with `approved` (the document, the version they read, their words), asking first when their reply is ambiguous; never build on what the hub hasn't recorded approved.";

// Whether a Wait of the Runbook Feature's own waits on the user, and what one that does, or a Feature's kind, asks of
// them, as words after "to".
const byUser = (x) => ["user", "document", "plan"].includes(x.with?.for ?? "user");
function asked(x) {
  const w = x.with ?? {};
  if (askOf(x)) return askOf(x).says(x);
  if (w.for === "document") return `approve the document ${w.document}`;
  return w.for === "plan" ? "approve the issue's plan" : `press ${w.label || "Approve"}`;
}

// What a task Coordinator runs or waits on is doing now, in words.
function standing(state, slot, x) {
  const w = x.with ?? {};
  const at = `${x.address} (${x.text})`;
  if (x.state !== "running") return `${at} starts now.`;
  if (asksUser(state, slot, x)) return `${at} waits for the user to ${askOf(x).says(x)}.`;
  if (x.waiting?.slot) return `${at} was handed to ${x.waiting.slot}; it closes once that slot's Runbook is done.`;
  if (x.waiting?.landing) return `${at} waits for your branch to land: its Turn in the Landing Queue, or its PR to merge.`;
  if (x.waiting?.clear) return `${at} clears your conversation (/clear) once your turn ends.`;
  if (x.kind === "section") return `${at} runs in a slot of its own.`;
  if (x.kind === "script") return `Coordinator is running ${at}: the script ${w.script}.`;
  if (x.kind === "action") return `Coordinator is running ${at}: ${w.action}${w.action === "land" ? ", landing your branch" : ""}.`;
  if (waitOf(x)) return `${at} is decided, and Coordinator is carrying it out now.`;
  if (byUser(x)) return `${at} waits for the user to ${asked(x)}.${["document", "plan"].includes(w.for) ? IN_WORDS : ""}`;
  if (w.for === "step") return `${at} waits for ${w.slot} to finish ${w.step}.`;
  return `${at} is running.`;
}

// What an agent whose Runbook is done is told of the issue it landed for good that nothing closed; empty with none.
function openText(state, slot) {
  const id = leftOpen(state, slot);
  return id ? ` You landed ${id} for good, but it's still open, since no Step settled it: \`close\` it if it's done, else \`comment\` on it what's left.` : "";
}

// Whether a Goal (or task) of a slot's Runbook that holds a landing made finished between `before` and `after`.
export function landingEnded(before, after, state, slot) {
  if (!onRunbook(after)) return false;
  const open = new Set(onRunbook(before) ? treeOf(before, state, slot).items.filter((x) => !finished(x)).map((x) => x.id) : []);
  return treeOf(after, state, slot).items.some((x) => open.has(x.id) && finished(x) && stepsIn([x]).some((s) => s.kind === "action" && s.with?.action === "land" && s.state === "done"));
}

// The task that finished last, and how, for a Runbook done.
function lastOf(runbook, tree) {
  const [address, s] = Object.entries(runbook.states ?? {}).filter(([, s]) => s.state === "done" || s.state === "skipped").sort((a, b) => String(a[1].at).localeCompare(String(b[1].at))).at(-1) ?? [];
  if (!address) return "";
  const x = itemAt(tree, address);
  const how = s.state === "skipped" ? "was skipped" : `finished${s.note ? `: ${s.note}` : s.result != null ? `: ${String(s.result).split("\n")[0].slice(0, 200)}` : ""}`;
  return ` Its last task, ${address}${x?.text ? ` (${x.text})` : ""}, ${how}`.replace(/([^.])$/, "$1.");
}

// A Replace Step as its agent is told it: what's wanted, and how to put it in the Step's place, in this slot and in the
// Runbook it came from, so the next slot gets it.
function replacing(tree, x) {
  const parent = x.address.includes("/") ? x.address.slice(0, x.address.lastIndexOf("/")) : null;
  const section = parent ? itemAt(tree, parent) : null;
  const from = section?.options?.template?.value ?? null;
  return [
    `Replace this task with what fits it: ${x.text}`,
    `Make what it needs (tasks, an Include of a Runbook, or a managed script proposed with \`script_propose\` and a Script Step running it) and add it after this one (\`step\` with change { add, after: "${x.address}" }).`,
    from ? `Then put the same in place of ${x.id} in ${from}, the Runbook it came from (\`runbooks\` with apply "${from}" and op { add, after: "${x.id}" }, then op { remove: "${x.id}" }), so your repo's next slots get it instead.` : null,
    "Then close this Step; what you added comes next.",
  ].filter(Boolean).join("\n");
}

// Where an issue created from a slot came from: its Feedback, or New issue in its Slot view.
export const SOURCES = ["feedback", "new"];
// The events that add Runbooks for an issue (shared/feature-templates.js EVENTS).
export const ISSUE_EVENTS = ["start", "created", "error", "rescue"];

// The Goal a Runbook added for an issue works toward: the issue's title and name; nothing for none.
function goalOf(state, ref, slot) {
  if (!ref) return {};
  const { repo, slug } = parseIssue(ref) ?? { repo: parseSlot(slot)?.repo, slug: ref };
  return { goal: state.issues?.[repo]?.[slug]?.title ?? slug, issue: slug };
}

// Whether the slot's Runbook holds the Runbook `name` added for the issue `slug`, not finished yet.
function holds(runbook, state, slot, name, slug) {
  return openGoals(runbook, state, slot, slug).some((x) => x.template === name);
}

// The Goals of a slot's Runbook added for the issue `slug` (its name in the slot's repo) and not finished yet.
export function openGoals(runbook, state, slot, slug) {
  if (!onRunbook(runbook)) return [];
  return treeOf(runbook, state, slot).items.filter((x) => x.kind === "section" && x.issue === slug && !next({ items: [x] }).done);
}

// What a slot's Runbook still holds unfinished (its Goals and its own tasks, by address) beside the one whose Action Step
// runs `action` now; nothing when none does.
export function leftBeside(state, slot, action) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return [];
  const runs = (x) => stepsIn([x]).some((s) => s.state === "running" && s.with?.action === action);
  const { items } = treeOf(runbook, state, slot);
  return items.some(runs) ? items.filter((x) => !finished(x) && !runs(x)).map((x) => x.address) : [];
}

// Whether a slot's Runbook has a Goal, finished or not, added for the issue `slug` (its name in the slot's repo).
export const hasGoal = (state, slot, slug) => (state.slots?.[slot]?.plugins?.runbook?.sections?.[""] ?? []).some((o) => o.add?.include && o.add.issue === slug);

// Whether a slot is done with the issue `id` (repo#slug) its record names, without having landed for it: each Goal it had
// for it is finished or removed, no landing for it is under way, and nothing else unfinished in its Runbook is for it
// (issueFor), such as a task its agent added itself. A lead's own tasks are its group's work, never its work on an
// issue, so of them only a land Step, whose landing would be recorded on it, counts. Never one
// whose Runbooks held no Goal for it (a slot from before Goals), nor one whose Runbook can't be read.
export const LANDING = ["waiting", "rebase", "pr"];
export function endedOn(state, slot, id) {
  const r = state.slots?.[slot] ?? {};
  const runbook = r.plugins?.runbook;
  const slug = parseIssue(id)?.slug;
  if (!slug || !hasGoal(state, slot, slug)) return false;
  if (LANDING.includes(r.landing?.state) && (r.landing.issue ?? r.issue) === id) return false;
  try {
    const tree = treeOf(runbook, state, slot);
    const lead = roleOf(state, slot) === "lead";
    const counts = (x) => !lead || (x.kind === "action" && x.with?.action === "land");
    return !openGoals(runbook, state, slot, slug).length && !stepsIn(tree.items).some((x) => !finished(x) && counts(x) && issueFor(state, slot, tree, x) === id);
  } catch {
    return false;
  }
}

// What an agent's Re-apply of the Runbook at `address` took from its slot, `before` it: each of the agent's own Overrides
// dropped, and each of the user's set aside, for it to tell them; empty with neither.
const DID = { add: "added", remove: "removed", move: "moved", edit: "edited", choose: "chose" };
function reappliedText(before, runbook, state, slot, address) {
  const within = (path) => path === address || path.startsWith(`${address}/`);
  const line = ({ section, op }) => {
    const verb = Object.keys(DID).find((v) => v in op);
    const x = op.add ?? op.step ?? {};
    const what = verb === "choose" ? `${op.option}: ${op.value}` : x.text ?? x.include?.join(", ");
    return `- ${section}: ${DID[verb]} ${op.add?.id ?? op[verb]}${what ? ` (${what})` : ""}`;
  };
  const list = (sections) => Object.entries(sections ?? {}).filter(([path]) => within(path)).flatMap(([section, ops]) => ops.map((op) => ({ section, op })));
  const without = (these, those) => {
    const has = new Set(those.map((x) => JSON.stringify(x)));
    return these.filter((x) => !has.has(JSON.stringify(x)));
  };
  const started = ({ section, op }) => runbook.states?.[`${section}/${op.into ? `${op.into}/` : ""}${op.add?.id ?? op.edit ?? op.choose ?? op.move ?? op.remove}`]?.state;
  const dropped = without(list(before?.sections), list(runbook.sections)).filter((x) => x.op.by && !started(x));
  const aside = (r) => treeOf(r, state, slot).orphans.filter((x) => x.section && within(x.section) && !x.op.by);
  const lost = without(aside(runbook), aside(before));
  return [
    dropped.length ? `Your own changes this dropped (make again what you still need):\n${dropped.map(line).join("\n")}\n` : "",
    lost.length ? `The user's changes set aside, since what they changed is gone (tell the user of each):\n${lost.map(line).join("\n")}\n` : "",
  ].join("");
}

// Every slot's Runbooks copied into it, once (`runbooks.copied`), so no Runbook's edit reaches a slot by itself.
export const copiedAll = (state) =>
  Object.fromEntries(Object.entries(state.slots ?? {}).map(([k, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [k, r];
    try {
      return [k, { ...r, plugins: { ...r.plugins, runbook: copied(runbook, libraryOf(state, k)) } }];
    } catch {
      return [k, r];
    }
  }));

export default {
  name: "runbook",
  fields: ["template", "for", "held", "owes", "told.**", "next", "sections.**", "states.**", "copies.**"],
  empty: () => EMPTY,
  // `use` adds a Runbook after the rest, or with `next` ahead of what isn't finished (`for` the issue it's added for,
  // `goal` what it's for in a few words, else that issue's title). `close` true closes the agent's current Step.
  // Any other change is the model's (shared/runbook.js `change`), given whole or, as the bus sends it, in `change`; a
  // slot with none takes only a task added.
  change: (runbook, asked, { at, by, state, slot, refuse, strict }) => {
    const { change: shaped, ...rest } = asked;
    const c = { ...rest, ...shaped };
    const lib = libraryOf(state, slot);
    const named = typeof c.goal === "string" && c.goal.trim() ? { goal: c.goal.trim() } : {};
    if (strict && c.use && c.goal !== undefined && !named.goal) refuse("A Runbook's goal is a few words saying what it's for.");
    // A Goal keeps its issue by its name in the slot's own repo.
    const other = strict ? parseIssue(c.for)?.repo : null;
    if (other && other !== parseSlot(slot)?.repo) refuse(`${c.for} is ${other}'s issue: a slot takes Goals only for its own repo's issues, and ${slot} works in ${parseSlot(slot)?.repo}.`);
    if (c.use) return { ...adding(runbook, c.use, { at, by, lib, next: Boolean(c.next), ...goalOf(state, c.for, slot), ...named }), ...(c.for ? { for: c.for } : {}) };
    // A slot made lead: every Runbook bound to lead put next, but one it holds unfinished.
    if (c.event === "lead") return bound(lib, "lead").reduce((r, name) => (holds(r, state, slot, name, undefined) ? r : adding(r, name, { at, by, lib, next: true })), runbook);
    // An event for an issue: every Runbook bound to it added for that issue, after the rest, but one the slot holds
    // unfinished for it already; created's give their tasks {source}, where it was created (SOURCES).
    if (c.event) {
      if (!ISSUE_EVENTS.includes(c.event)) refuse(`An event is lead, or for an issue ${ISSUE_EVENTS.join(", ")}.`);
      if (!c.for) refuse(`Name the issue the ${c.event} Runbooks are for.`);
      if (c.event === "created" && !SOURCES.includes(c.source)) refuse(`Say where the issue was created: source ${SOURCES.join(" or ")}.`);
      const goal = goalOf(state, c.for, slot);
      const facts = c.event === "created" ? { source: c.source } : null;
      return bound(lib, c.event).reduce((r, name) => (holds(r, state, slot, name, goal.issue) ? r : adding(r, name, { at, by, lib, facts, ...goal })), runbook);
    }
    // A document published: noted on the agent's current Step, by the hub alone; nothing with none running.
    if (c.published) {
      if (by) refuse("Only the hub notes a document on a Step, as it's published.");
      const x = onRunbook(runbook) ? currentOf(runbook, state, slot) : null;
      return x ? change(runbook, { published: c.published, in: x.address }, { at, by, lib, facts: factsOf(state, slot), issueFacts: (slug) => issueFactsOf(state, slot, slug), strict }) : runbook;
    }
    if (!onRunbook(runbook)) {
      if (!c.add) return Object.keys(c).length ? refuse(`${slot} isn't on a Runbook.`) : runbook;
      runbook = { ...FRESH, ...(runbook.for ? { for: runbook.for } : {}) };
    }
    const close = c.close === true ? (currentOf(runbook, state, slot)?.address ?? refuse("You have no Step running to close.")) : c.close;
    // How a Feature's kind of Wait may be closed is its Feature's to say, whoever closes it.
    if (strict && close) {
      const x = itemAt(treeOf(runbook, state, slot), close);
      const why = waitOf(x)?.refuses?.(state, slot, x, { note: c.note ?? null, result: c.result ?? null });
      if (why) refuse(why);
    }
    // What the agent asks from its Step goes beside that Step, unless it says where.
    const on = c.now && by && !("after" in c) ? currentOf(runbook, state, slot) : null;
    const reapplyBefore = !(state.imported ?? []).includes(REAPPLY_KEEPS);
    return change(runbook, { ...c, ...(close ? { close } : {}), ...(on ? { after: on.address } : {}) }, { at, by, lib, facts: factsOf(state, slot), issueFacts: (slug) => issueFactsOf(state, slot, slug), strict, reapplyBefore });
  },
  writers: "own",
  answer: (runbook, { state, key, by, change, before }) => {
    const reapplied = change?.change?.reapply ?? change?.reapply;
    return by ? `${reapplied ? reappliedText(before, runbook, state, key, reapplied) : ""}${stepText(runbook, state, key)}` : runbook;
  },
  bus: {
    type: "step",
    // Read as the catalog is made, once every Feature has declared its kind of Wait.
    get about() {
      return `Your Runbook: the Steps of your work, handed to you one at a time. No fields: your current Step. close true (with a note when there's something to say): your current Step is done, answered with your next, or with what to do meanwhile. Do only your current Step, never one you weren't given. Your Runbooks are yours to shape, as the user's are theirs, with change, naming Steps by address (such as change/build, or change/plan/write): add a Step after the rest, or after one (after null: first); remove, skip, move or edit any that hasn't started; skip (with why) a Wait for the user, on a document or of a Feature's kind you added yourself, or one on a document in a Runbook you added, while it waits, to take back an ask; choose an Option (but one the user owns); remove a whole Runbook (its address, such as change-2) or re-apply it ({ reapply }: copied again as it is now, what has started and what the user made there kept, your own changes to the rest dropped, each named in the answer; you're told when one you use changes); release a held one ({ release: true }); or add a whole Runbook after the rest with use (its name) and goal (what this one is for, in a few words, such as { use: "land", goal: "Remove the old web page" }: the user tells it by that from another of the same Runbook). A Runbook added by mistake, or one that no longer fits your work, you remove; tell the user what you changed and why. ${stepForm()}`;
    },
    short: "your current Step: read or close it",
    body: {
      close: { type: "boolean", description: "true: your current Step is done (optional)" },
      note: { type: "string", description: "with close, what to say about it (optional)" },
      result: { type: "string", description: "with close, the value it produced, which a later Step names as {its id.result} (optional)" },
      change: { type: "object", description: "a change to your Runbook, by a Step's address: { use: a Runbook's name, goal: what it's for in a few words }, { add: { kind, text }, after? }, { remove }, { skip, why }, { move, after }, { edit, step: its new fields }, { reapply: a Runbook's address }, or { choose, option, value, why } (optional)" },
    },
  },
};
