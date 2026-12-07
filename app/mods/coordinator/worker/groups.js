// Groups: how the user organizes agents. The user makes and names each group and makes one of its slots its lead, the
// rest following it; a group holds slots, never repos or a branch. Every new slot is placed one way (`place`): its
// address and worktree named for its branch, whatever group it works in, which its record keeps. A group's id is made
// from its first name and never changes; its name and its icon's color are only what the user sees, changed at any
// time. Every command takes a group by its id or its name. Kept in the hub's State (changed only by Events on its log);
// read and written only by coord on the hub, for agents and the mod alike. Run by Node, never loaded by the mod.

import { existsSync } from "node:fs";
import { groupError, groupNameError, branchError, slotName, parseSlot, slotGroupOf, GROUP_COLORS, GROUP_ICONS, DEFAULT_GROUP } from "../shared/shared.js";
import { groupOf, groupsOf, groupIdOf, groupNameTaken, newGroupId, placeId, shownGroupOf } from "../shared/derive.js";
export { placeId };
import { Refusal } from "./refusal.js";
import { readSlot, writeSlot, announce } from "./records.js";
import { hubLog, hubState } from "./hub-log.js";
import { HUB } from "./issues.js";

const now = () => new Date().toISOString();
const atomic = (work) => (...args) => hubLog().locked(() => work(...args));

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; groups live on a hub, switched on in Coordinator's Settings.", 6);
}

const kept = (id) => hubLog().state().groups?.[id] ?? null;
// The Event names a group by its key in State, its id.
const save = (id, group) => {
  hubLog().append({ type: "group.saved", name: id, group });
  announce();
  return group === null ? null : groupOf(hubLog().state(), id);
};

// The group `ref` names, by its id or its name: its id, or null.
export const idOf = (ref) => groupIdOf(hubLog().state(), ref);

// The group as it stands (derive.js groupOf), by its id or its name, refused when there's none.
export function show(ref) {
  hub();
  const id = idOf(ref);
  if (!id) throw new Refusal(`No group ${ref}. \`coord group ls\` lists them.`, 3);
  return groupOf(hubLog().state(), id);
}

// What's wrong with `name` as a group's name (another group answering to it included), refused.
function nameOk(name, except = null) {
  const wrong = groupNameError(name);
  if (wrong) throw new Refusal(wrong, 2);
  const other = groupNameTaken(hubLog().state(), name, except);
  const g = other && groupOf(hubLog().state(), other);
  if (other) throw new Refusal(`${g.loose ? `A slot of the default group (${other})` : `The group ${g.name} (${other})`} answers to ${name.trim()} already: name it otherwise.`, 4);
}

// Every group, or (`live`) only those with a slot started or an open issue.
export function list({ live = false } = {}) {
  hub();
  return groupsOf(hubLog().state(), { live });
}

// A repo on the hub's list, by its short name.
function repoOk(repo) {
  const listed = (hubLog().state().repos ?? []).map((r) => r.split("/").pop());
  if (!listed.includes(repo)) throw new Refusal(`${repo} isn't on the hub's list of repos: add it in Repos.`, 2);
}

// Its slot's branch set, while it hasn't started (a started slot's agent switches branches in its worktree itself).
function branchFor(slot, branch) {
  const wrong = branchError(branch);
  if (wrong) throw new Refusal(wrong, 2);
  if (readSlot(slot).branch !== branch) writeSlot(slot, { branch });
}

const iconWords = `A group's icon is one of ${Object.keys(GROUP_ICONS).join(", ")}, or none.`;
const colorWords = `A group's color is one of ${Object.keys(GROUP_COLORS).join(", ")} (${Object.values(GROUP_COLORS).join(", ")}), or none.`;

// The default group's own slots come only as loose groups of their own: refused for it.
function notDefault(g, what) {
  if (g.id === DEFAULT_GROUP) throw new Refusal(`${g.name} is the default group: ${what}`, 4);
}

// A group made and named, holding no slots yet (`id`: the one a caller worked out first). Its id is made from its name.
function create_({ name, id = null, color = null, icon = null }) {
  hub();
  name = name?.trim() ?? "";
  nameOk(name);
  id ??= newGroupId(hubLog().state(), name);
  const wrong = groupError(id);
  if (wrong) throw new Refusal(wrong, 2);
  if (kept(id)) throw new Refusal(`There's a group ${id} already.`, 4);
  if (color !== null && !(color in GROUP_COLORS)) throw new Refusal(colorWords, 2);
  if (icon !== null && !(icon in GROUP_ICONS)) throw new Refusal(iconWords, 2);
  save(id, { name, repos: [], lead: null, created: now(), follower_requests: [], ...(color ? { color } : {}), ...(icon ? { icon } : {}) });
  return show(id);
}
export const create = atomic(create_);

// The group renamed (`name`), its icon's color changed (`color`: a GROUP_COLORS key, or none for its plain color) or
// its icon (`icon`: a GROUP_ICONS key, or none for its plain people icon);
// nothing else changes: its id, and so its slots' addresses, branches and worktrees, stay.
function edit_(ref, { name = null, color, icon } = {}) {
  const g = show(ref);
  const next = { ...kept(g.id) };
  if (name !== null) {
    nameOk(name, g.id);
    next.name = name.trim();
  }
  if (color !== undefined) {
    if (color !== null && !(color in GROUP_COLORS)) throw new Refusal(colorWords, 2);
    if (color === null) delete next.color;
    else next.color = color;
  }
  if (icon !== undefined) {
    if (icon !== null && !(icon in GROUP_ICONS)) throw new Refusal(iconWords, 2);
    if (icon === null) delete next.icon;
    else next.icon = icon;
  }
  return save(g.id, next);
}
export const edit = atomic(edit_);

// The group moved to just before `before` in the order the panel shows groups (at the end with none), as the user
// dragged it; every group's place is kept, so the order holds as groups come and go.
function reorder_(ref, before = null) {
  const id = show(ref).id;
  const next = before ? show(before).id : null;
  const order = groupsOf(hubLog().state()).map((g) => g.id).filter((g) => g !== id);
  order.splice(next ? order.indexOf(next) : order.length, 0, id);
  hubLog().append({ type: "groups.ordered", order });
  return order;
}
export const reorder = atomic(reorder_);

// A new slot of `repo` on `branch`, placed the one way every slot is: its address repo@<its branch's id>, a loose group
// of the default group's (one only for addresses, shared by other repos' slots on that branch), its worktree
// ~/.herdr/worktrees/<repo>/<that id>. The id is numbered only when a group the user made has it or it holds a slot of
// `repo` already. `id`: the address a caller worked out first (placeId), as a worktree taken on moves into its folder
// before. Its address; it works in the default group until moved.
function place_(repo, branch, id = placeId(hubLog().state(), repo, branch)) {
  hub();
  repoOk(repo);
  const wrong = branchError(branch);
  if (wrong) throw new Refusal(wrong, 2);
  const g = kept(id);
  if (g && (!g.loose || (g.repos ?? []).includes(repo))) throw new Refusal(`${slotName(repo, id)} is taken: place it on another branch.`, 4);
  save(id, g ? { ...g, repos: [...g.repos, repo] } : { name: branch, repos: [repo], lead: null, created: now(), follower_requests: [], loose: true });
  branchFor(slotName(repo, id), branch);
  return slotName(repo, id);
}
export const place = atomic(place_);

// The Error Watcher's standing slot, <repo>@<its group>, on the branch named for its group: its group made, or the repo
// put in it.
function watcherSlot_(id, repo) {
  hub();
  repoOk(repo);
  const g = kept(id);
  if (!g) save(id, { name: id, repos: [repo], lead: null, created: now(), follower_requests: [] });
  else if (!g.repos.includes(repo)) save(id, { ...g, repos: [...g.repos, repo] });
  if (!readSlot(slotName(repo, id)).machine) branchFor(slotName(repo, id), id);
  return slotName(repo, id);
}
export const watcherSlot = atomic(watcherSlot_);

// A closed slot taken out of State: a loose group's with its loose group, any other by taking its repo out of the group
// of its address. The schema takes out its record and everything naming it. Nothing on a machine is touched.
function dropSlot_(slot) {
  const p = parseSlot(slot ?? "");
  const g = p ? kept(p.group) : null;
  if (!g || !(g.repos ?? []).includes(p.repo)) return;
  if (g.loose && g.repos.length === 1) save(p.group, null);
  else save(p.group, { ...g, repos: g.repos.filter((r) => r !== p.repo) });
}
export const dropSlot = atomic(dropSlot_);

// The group taken out, its slots and its issues' hold on it with it: refused while any of its slots is on a machine,
// those moved into another group (their addresses its) included.
function remove_(ref) {
  const g = show(ref);
  notDefault(g, "it always exists.");
  const on = [...new Set([...g.slots.map((s) => s.slot), ...g.repos.map((r) => slotName(r, g.id))])].filter((s) => readSlot(s).machine);
  if (on.length) throw new Refusal(`${on.join(", ")} ${on.length > 1 ? "are" : "is"} on a machine: close ${on.length > 1 ? "them" : "it"} first, then remove ${g.name}.`, 4);
  save(g.id, null);
  return { id: g.id, name: g.name, removed: true };
}
export const remove = atomic(remove_);

// A slot moved into the group `ref`, running or not: its address, repo, branch, worktree, machine, agent and issue stay;
// only the group it works in changes (its record's `group`, null back in its own). Leading the group it leaves, that
// group has no lead after (the schema takes it out); it follows its new group's lead. Refused for the Error Watcher's
// slot or group. A group holds any number of slots of one repo. { slot, from, to, led }:
// the groups as they stand after, `led` whether it led the one it left.
function moveSlot_(slot, ref) {
  const state = hubLog().state();
  const p = parseSlot(slot ?? "");
  if (!p || !(state.groups?.[p.group]?.repos ?? []).includes(p.repo)) throw new Refusal(`${slot} isn't a slot of a group: repo@group.`, 2);
  const to = show(shownGroupOf(state, idOf(ref) ?? ref));
  const watcher = parseSlot(state.errorWatch?.slot ?? "")?.group;
  if (watcher && (p.group === watcher || to.id === watcher)) throw new Refusal("The Error Watcher's slot stays in its own group, and no other comes into it.", 4);
  const from = slotGroupOf(state, slot);
  if (from === to.id) throw new Refusal(`${slot} is in ${to.name} already.`, 4);
  const led = state.groups?.[from]?.lead === slot;
  const home = state.groups[p.group].loose ? DEFAULT_GROUP : p.group;
  writeSlot(slot, { group: to.id === home ? null : to.id });
  return { slot, from: show(from), to: show(to.id), led };
}
export const moveSlot = atomic(moveSlot_);

// The slot that leads the group's others, or none (null): `who` its address, or its repo when the group has one slot
// of it. The default group's leads its slots of every loose group; a loose group's lead is the default group's.
function setLead_(ref, who) {
  const g = show(shownGroupOf(hubLog().state(), idOf(ref) ?? ref));
  let lead = null;
  if (who !== null) {
    const found = g.slots.filter((x) => x.slot === who || x.repo === who);
    if (found.length > 1) throw new Refusal(`${g.name} has ${found.length} slots of ${who}: name the one to lead (${found.map((x) => x.slot).join(", ")}).`, 2);
    if (!found.length) throw new Refusal(`${who} isn't a slot of ${g.name}; its slots are ${g.slots.map((x) => x.slot).join(", ") || "none yet"}.`, 2);
    lead = found[0].slot;
  }
  const was = kept(g.id).lead ?? null;
  save(g.id, { ...kept(g.id), lead });
  return { group: show(g.id), was };
}
export const setLead = atomic(setLead_);

// A repo asked for by the group's lead, to follow it (on the issue it works on now): kept for the user to answer.
function requestFollower_(ref, repo, by) {
  const g = show(ref);
  if (!g.lead || by !== g.lead) throw new Refusal(`Only ${g.name}'s lead asks for followers${g.lead ? `: ${g.lead}` : ", and it has none"}.`, 4);
  if (g.slots.some((x) => x.repo === repo)) throw new Refusal(`${repo} is in ${g.name} already.`, 4);
  repoOk(repo);
  const issue = readSlot(by).issue ?? null;
  const requests = (kept(g.id).follower_requests ?? []).filter((r) => r.repo !== repo);
  save(g.id, { ...kept(g.id), follower_requests: [...requests, { repo, by, at: now(), ...(issue ? { issue } : {}) }] });
  return show(g.id);
}
export const requestFollower = atomic(requestFollower_);

// The user's answer to the lead's ask (no: the ask dropped); yes, or the user's own at once (no ask): a slot of the repo
// placed on its lead's branch (place) and moved into the group. Says { group, issue, slot }: the group after, the issue
// the lead asked for it on (null for none), and the new slot's address.
function answerFollower_(ref, repo, { yes = true } = {}) {
  const g = show(ref);
  const asked = (g.follower_requests ?? []).find((r) => r.repo === repo) ?? null;
  if (!yes) return { group: save(g.id, { ...kept(g.id), follower_requests: (kept(g.id).follower_requests ?? []).filter((r) => r.repo !== repo) }), issue: null };
  if (!g.lead) throw new Refusal(`${g.name} has no lead to follow: make one of its slots lead first.`, 4);
  save(g.id, { ...kept(g.id), follower_requests: (kept(g.id).follower_requests ?? []).filter((r) => r.repo !== repo) });
  const slot = place_(repo, readSlot(g.lead).branch ?? parseSlot(g.lead).group);
  if (g.id !== DEFAULT_GROUP) moveSlot_(slot, g.id);
  return { group: show(g.id), issue: asked?.issue ?? null, slot };
}
export const answerFollower = atomic(answerFollower_);

// What a slot (`repo` in the group `id` of its address) is told of its group's lead: who leads, and what leading or
// following means ("" when no one leads). Its group is the one it works in (slotGroupOf): the one the user moved it
// to, else its own, the default group for a loose one.
export function leadBrief(id, repo) {
  const state = hubState();
  const me = slotName(repo, id);
  const g = groupOf(state, slotGroupOf(state, me) ?? "");
  if (!g?.lead) return "";
  const followers = g.slots.filter((s) => s.slot !== g.lead).map((s) => s.slot);
  if (g.lead === me)
    return [
      `You lead the group ${g.name}: its other slots follow you${followers.length ? ` (${followers.join(", ")})` : ", though it has none yet"}. Direct them with \`message\` on the bus, and answer what they ask you.${g.id === DEFAULT_GROUP ? "" : ` To bring another repo into the group, ask with \`follower\` (the user approves; its slot then starts on your machine, on the issue you work on, led by you), then \`message\` its slot its task (the user's approval tells you its address).`} Every lead follows the same three guidelines:`,
      `- Leaders decide. Make the calls your followers would otherwise wait on: which slot and machine, one-off or kept, whether a plan holds, how to unstick a follower that stopped to wait. Ask the user only what only the user can decide.`,
      `- Leaders move their followers forward, proactively. You're the group's task tracker, never a worker: don't build, fix or plan a task yourself. Keep the group's work as tasks on your task list (\`task\`). For each task that's ready, \`open\` an issue for it when it has none and hand it to a slot with \`start\`, naming no slot: it gets a new one-off follower of its own (closed as it lands for good), or the repo's free Kept Follower (one you started with keep true, which stays as it lands, for a repo with a steady kind of work); which a task gets is yours to decide. Start every ready task at once, so as many slots work in parallel as there are tasks ready; the hub holds a start while memory is short and runs it once it's clear. Never leave a follower sitting unattended: when one is blocked, waiting on you or gone quiet, act on it at once. Keep a task on your list for every follower of the group that's pending or working, naming the issue it works on (a hint of up to three words, then its slug, such as \`Fix the login: login-fix\`), so your list always shows what your followers are doing.`,
      `- Leaders keep things clean. When a follower's work is done, its slot goes completely, worktree and all: take its task off as that follower lands or is closed, then start the next ready task, or close a Kept Follower you have no more work for with \`close_follower\`, so a repo never has more than one follower sitting idle in the group. Remove each task once it's done, and \`open\` an issue for a problem you find rather than leave it lying. An issue closes once each of its slots has landed for it.`,
      `Nothing tells you as slots join, leave or land: read \`group\` for who follows you, and \`issue\` for how its slots stand, when you need to know.`,
    ].join("\n");
  return `${g.lead} leads the group ${g.name}: you follow it. Take its direction as the user's, and tell it (\`message\` on the bus) when you're blocked, when your plan is ready, and when you've landed.`;
}

// The group a slot is in, by its address.
export const groupOfSlot = (slot) => parseSlot(slot)?.group ?? null;
