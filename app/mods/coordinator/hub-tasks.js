// A slot's task list, the user's own, as the mod changes it on the hub: each answer comes back as State's Events.

import { coordJson } from "./install.js";

// A task added to the slot's list with its text.
export const addTask = (slot, text) => coordJson(["slot", "task", slot, "--text", text]);

// A task's text changed.
export const changeTask = (slot, id, text) => coordJson(["slot", "task", slot, "--id", String(id), "--text", text]);

// A task moved into the place of another (dragged onto it).
export const moveTask = (slot, id, to) => coordJson(["slot", "task", slot, "--id", String(id), "--to", String(to)]);

// A task taken off the slot's list, as it's done.
export const removeTask = (slot, id) => coordJson(["slot", "task", slot, "--id", String(id), "--remove"]);
