// Groups: how the user organizes agents. The user makes and names each group, puts repos in it (each repo's place in
// it a slot, repo@group, its worktree on a branch of its own), and makes one of its slots its lead, the rest
// following it. A group takes on issues, one or more, each of its slots working on one at a time. Kept in the hub's
// State (changed only by Events on its log); read and written only by coord on the hub, for agents and the mod alike.
// Run by Node, never loaded by the mod.

import { existsSync } from "node:fs";
import { groupError, branchError, slotName, parseSlot } from "../shared/shared.js";
import { groupOf, groupsOf } from "../shared/derive.js";
import { Refusal } from "./refusal.js";
import { readSlot, writeSlot, announce } from "./records.js";
import { hubLog, hubState } from "./hub-log.js";
import { HUB } from "./issues.js";

const now = () => new Date().toISOString();
const atomic = (work) => (...args) => hubLog().locked(() => work(...args));

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; groups live on a hub, switched on in Coordinator's Settings.", 6);
}

const kept = (name) => hubLog().state().groups?.[name] ?? null;
const save = (name, group) => {
  hubLog().append({ type: "group.saved", name, group });
  announce();
  return group === null ? null : groupOf(hubLog().state(), name);
};

// The group as it stands (derive.js groupOf), refused when there's none.
export function show(name) {
  hub();
  const g = groupOf(hubLog().state(), name ?? "");
  if (!g) throw new Refusal(`No group ${name}. \`coord group ls\` lists them.`, 3);
  return g;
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

// A group made and named, with its repos (each slot's branch from `branches`, else the group's name).
function create_({ name, repos = [], branches = {} }) {
  hub();
  const wrong = groupError(name);
  if (wrong) throw new Refusal(wrong, 2);
  if (kept(name)) throw new Refusal(`There's a group ${name} already.`, 4);
  const names = [...new Set(repos.map((r) => r.trim()).filter(Boolean))];
  names.forEach(repoOk);
  for (const repo of names) if (branches[repo]) {
    const bad = branchError(branches[repo]);
    if (bad) throw new Refusal(bad, 2);
  }
  save(name, { repos: names, lead: null, created: now(), follower_requests: [] });
  for (const repo of names) branchFor(slotName(repo, name), branches[repo] || name);
  return show(name);
}
export const create = atomic(create_);

// A repo put in the group, its slot's branch given (else the group's name); one already in it keeps its slot, its
// branch changed only while it hasn't started.
function addRepo_(name, repo, { branch = null } = {}) {
  const g = show(name);
  repoOk(repo);
  const slot = slotName(repo, name);
  if (!g.repos.includes(repo)) save(name, { ...kept(name), repos: [...g.repos, repo], follower_requests: (kept(name).follower_requests ?? []).filter((r) => r.repo !== repo) });
  const started = Boolean(readSlot(slot).machine);
  if (branch && started && readSlot(slot).branch !== branch) throw new Refusal(`${slot} has started: its agent switches branches in its worktree itself.`, 4);
  if (!started) branchFor(slot, branch || readSlot(slot).branch || name);
  return show(name);
}
export const addRepo = atomic(addRepo_);

// A repo taken out of the group, its slot with it: refused while its slot is on a machine (close it first).
function removeRepo_(name, repo) {
  const g = show(name);
  if (!g.repos.includes(repo)) return g;
  const slot = slotName(repo, name);
  if (readSlot(slot).machine) throw new Refusal(`${slot} is on ${readSlot(slot).machine}: close it first, then take ${repo} out of ${name}.`, 4);
  save(name, { ...kept(name), repos: g.repos.filter((r) => r !== repo) });
  return show(name);
}
export const removeRepo = atomic(removeRepo_);

// The group taken out, its slots and its issues' hold on it with it: refused while any of its slots is on a machine.
function remove_(name) {
  const g = show(name);
  const on = g.slots.filter((s) => s.machine).map((s) => s.slot);
  if (on.length) throw new Refusal(`${on.join(", ")} ${on.length > 1 ? "are" : "is"} on a machine: close ${on.length > 1 ? "them" : "it"} first, then remove ${name}.`, 4);
  save(name, null);
  return { name, removed: true };
}
export const remove = atomic(remove_);

// The slot (by its repo) that leads the group's others, or none (null).
function setLead_(name, repo) {
  const g = show(name);
  if (repo !== null && !g.repos.includes(repo)) throw new Refusal(`${repo} isn't in ${name}; its repos are ${g.repos.join(", ") || "none yet"}.`, 2);
  save(name, { ...kept(name), lead: repo === null ? null : slotName(repo, name) });
  return show(name);
}
export const setLead = atomic(setLead_);

// A repo asked for by the group's lead, to follow it (on the issue it works on now): kept for the user to answer.
function requestFollower_(name, repo, by) {
  const g = show(name);
  if (!g.lead || by !== g.lead) throw new Refusal(`Only ${name}'s lead asks for followers${g.lead ? `: ${g.lead}` : ", and it has none"}.`, 4);
  if (g.repos.includes(repo)) throw new Refusal(`${repo} is in ${name} already.`, 4);
  repoOk(repo);
  const issue = readSlot(by).issue ?? null;
  const requests = (kept(name).follower_requests ?? []).filter((r) => r.repo !== repo);
  save(name, { ...kept(name), follower_requests: [...requests, { repo, by, at: now(), ...(issue ? { issue } : {}) }] });
  return show(name);
}
export const requestFollower = atomic(requestFollower_);

// The user's answer to the lead's ask (no: the ask dropped); yes, or the user's own at once (no ask): the repo put in
// the group. Says { group, issue }: the group after, and the issue the lead asked for it on (null for none).
function answerFollower_(name, repo, { yes = true } = {}) {
  const g = show(name);
  const asked = (g.follower_requests ?? []).find((r) => r.repo === repo) ?? null;
  if (!yes) return { group: save(name, { ...kept(name), follower_requests: (kept(name).follower_requests ?? []).filter((r) => r.repo !== repo) }), issue: null };
  if (!g.lead) throw new Refusal(`${name} has no lead to follow: make one of its slots lead first.`, 4);
  return { group: addRepo_(name, repo), issue: asked?.issue ?? null };
}
export const answerFollower = atomic(answerFollower_);

// What a slot is told of its group's lead: who leads, and what leading or following means ("" when no one leads).
export function leadBrief(name, repo) {
  const g = groupOf(hubState(), name ?? "");
  if (!g?.lead) return "";
  const me = slotName(repo, name);
  const followers = g.slots.filter((s) => s.slot !== g.lead).map((s) => s.slot);
  if (g.lead === me)
    return `You lead the group ${name}: its other slots follow you${followers.length ? ` (${followers.join(", ")})` : ", though it has none yet"}. Direct them with \`message\` on the bus, and answer what they ask you. To bring another repo into the group, ask with \`follower\` (the user approves; its slot then starts on your machine, on the issue you work on, led by you), then \`message\` <repo>@${name} its task. An issue closes once each of its slots has landed for it; you're told as each follower lands, and they're told when you have.`;
  return `${g.lead} leads the group ${name}: take its direction as the user's, and tell it (\`message\` on the bus) when you're blocked, when your plan is ready, and when you've landed.`;
}

// Who a landing on an issue tells, when the issue's group has a lead and the issue isn't closed: the lead landing
// tells each of the issue's other slots not landed yet; a follower landing tells the lead. [{ to: slot, message }].
export function landingNews(issue, slot) {
  const lead = issue?.lead;
  if (!lead || issue.state === "closed" || !issue.slots.some((s) => s.slot === lead)) return [];
  const waiting = issue.slots.filter((s) => s.status !== "landed" && s.slot !== lead);
  if (slot === lead) return waiting.map((s) => ({ to: s.slot, message: `${lead} (your lead) has landed; ${issue.slug} closes once you and its other slots have.` }));
  const left = issue.slots.filter((s) => s.status !== "landed").map((s) => s.slot);
  return [{ to: lead, message: `${slot} has landed.${left.length ? ` ${issue.slug} still waits on ${left.join(", ")}.` : ""}` }];
}

// The group a slot is in, by its address.
export const groupOfSlot = (slot) => parseSlot(slot)?.group ?? null;
