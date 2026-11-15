// The hub's skills: what ships with Coordinator, each install with how every machine has it, and the groups
// profiles pick from (skills.js on the hub).

import { coordJson } from "./install.js";

// { shipped: [{ name, title, skills }], installs: [{ kind, source, group, skills, machines: { [m]: { state, error } } }],
// groups: [{ name, title, kind, skills }] }.
export const skillsOf = () => coordJson(["skills"]);

// Added to the hub's list, then installed everywhere in the background.
export const addSkills = (source) => coordJson(["skills", "add", source]);

// Taken off the list, then uninstalled everywhere in the background.
export const removeSkills = (source) => coordJson(["skills", "rm", source]);
