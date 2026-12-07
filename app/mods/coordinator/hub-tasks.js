// A slot's task list, the user's own, as the mod changes it on the hub: each answer comes back as State's Events.

import { coordJson } from "./install.js";

// A task added to the slot's list with its text.
export const addTask = (slot, text) => coordJson(["slot", "task", slot, "--text", text]);

// A task's text changed, or whether it's done.
export const changeTask = (slot, id, { text, done }) =>
  coordJson(["slot", "task", slot, "--id", String(id), ...(text !== undefined ? ["--text", text] : []), ...(done !== undefined ? ["--done", done ? "yes" : "no"] : [])]);

// A task taken off the slot's list.
export const removeTask = (slot, id) => coordJson(["slot", "task", slot, "--id", String(id), "--remove"]);
