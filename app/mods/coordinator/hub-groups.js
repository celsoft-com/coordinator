// The hub's groups, as the mod asks for them through its API: each made and named by the user, its repos (each slot
// on a branch of its own), its lead, its lead's asks, and the issues it takes on. Their answers come back as State.

import { coordJson } from "./install.js";

// A group made and named, with its repos (`branches`: { repo: branch } for any not on the group's name).
export const createGroup = (name, { repos = [], branches = {} } = {}) => coordJson(["group", "new", name,
  ...(repos.length ? ["--repos", repos.join(",")] : []),
  ...(Object.keys(branches).length ? ["--branches", Object.entries(branches).map(([r, b]) => `${r}=${b}`).join(",")] : [])]);
// A repo put in a group, its slot on `branch` (else the group's name); one already in it gets the branch while it hasn't started.
export const addToGroup = (name, repo, branch = null) => coordJson(["group", "add", name, repo, ...(branch ? ["--branch", branch] : [])]);
// A repo taken out of a group, its slot with it (refused while it's on a machine).
export const dropFromGroup = (name, repo) => coordJson(["group", "drop", name, repo]);
// A group removed (refused while any of its slots is on a machine).
export const removeGroup = (name) => coordJson(["group", "rm", name]);
// The repo whose slot leads the group's others, or null for none; its started slots are told.
export const setLead = (name, repo) => coordJson(["group", "lead", name, repo ?? "none"]);
// The user's answer to the lead's ask to bring a repo in (yes adds it, following the lead).
export const answerFollower = (name, repo, yes) => coordJson(["group", "follower-answer", name, repo, yes ? "yes" : "no"]);
// An issue taken on by a group: its repos put in the group (a new slot's branch the issue's name, or `branch`).
export const takeOnIssue = (slug, name, branch = null) => coordJson(["issue", "take-on", slug, name, ...(branch ? ["--branch", branch] : [])]);
