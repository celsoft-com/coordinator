// The hub's groups, as the mod asks for them through its API: each made and named by the user, its repos (each slot
// on a branch of its own), its lead, its lead's asks, and the issues it takes on. Their answers come back as State.

import { coordJson } from "./install.js";
import { groupsOf } from "./shared/derive.js";
import { parseSlot } from "./shared/shared.js";
import { post } from "./notices.js";

// A group made and named, its icon's color (a GROUP_COLORS key, or null), with its repos (`branches`: { repo: branch }
// for any not on the group's id). The group as made, its id with it.
export const createGroup = (name, { repos = [], branches = {}, color = null } = {}) => coordJson(["group", "new", name, ...(color ? ["--color", color] : []),
  ...(repos.length ? ["--repos", repos.join(",")] : []),
  ...(Object.keys(branches).length ? ["--branches", Object.entries(branches).map(([r, b]) => `${r}=${b}`).join(",")] : [])]);
// A group renamed (`name`) or its icon's color changed (`color`: a GROUP_COLORS key, or null for its plain color).
export const editGroup = (id, { name, color } = {}) => coordJson(["group", "edit", id, ...(name !== undefined ? ["--name", name] : []), ...(color !== undefined ? ["--color", color ?? "none"] : [])]);
// A new slot of `repo` (short) on `branch` in the group `id` (the default group: a loose group of its own), its agent
// started on machine `on`: { slot, said }.
export const newSlot = (repo, id, branch, on) => coordJson(["slot", "new", repo, "--group", id, "--branch", branch, ...(on ? ["--on", on] : [])], { timeout: 300000 });
// A repo put in a group, its slot on `branch` (else the group's name); one already in it gets the branch while it hasn't started.
export const addToGroup = (name, repo, branch = null) => coordJson(["group", "add", name, repo, ...(branch ? ["--branch", branch] : [])]);
// A repo taken out of a group, its slot with it (refused while it's on a machine).
export const dropFromGroup = (name, repo) => coordJson(["group", "drop", name, repo]);
// A group removed (refused while any of its slots is on a machine).
export const removeGroup = (name) => coordJson(["group", "rm", name]);
// The slot (its address, or its repo) that leads the group's others, or null for none; its started slots are told.
export const setLead = (name, slot) => coordJson(["group", "lead", name, slot ?? "none"]);
// The user's answer to the lead's ask to bring a repo in (yes adds it, following the lead).
export const answerFollower = (name, repo, yes) => coordJson(["group", "follower-answer", name, repo, yes ? "yes" : "no"]);
// An issue taken on by a group: its repos put in the group (a new slot's branch the issue's name, or `branch`).
export const takeOnIssue = (slug, name, branch = null) => coordJson(["issue", "take-on", slug, name, ...(branch ? ["--branch", branch] : [])]);

// A group moved to just before another in the panel (null: the end), as the user dragged it.
export const orderGroup = (id, before) => coordJson(["group", "order", id, ...(before ? [before] : [])]).catch((e) => post({ title: `Couldn't move ${id}`, body: String(e?.message ?? e), level: "error" }));

// A slot (its address) moved into the group `id`, running or not: only its group changes; its agent is told.
export const moveToGroup = (slot, id) => coordJson(["group", "move", slot, id]);
// The same from the panel (a slot's row dropped on a group, or Move to group): a refusal told as an error notice.
export const moveSlotTo = (slot, id) => moveToGroup(slot, id).catch((e) => post({ title: `Couldn't move ${slot}`, body: String(e?.message ?? e), level: "error" }));

// The groups the panel shows, a slot can be moved into: the default group first, then the rest by name, but the
// default group's loose groups (their slots its) and the Error Watcher's (its own row).
export function shownGroups(state) {
  const watcher = parseSlot(state?.errorWatch?.slot ?? "")?.group ?? null;
  return groupsOf(state ?? {}).filter((g) => !g.loose && g.id !== watcher);
}
