// Profiles on the hub, as the mod reads and changes them; and the actions they give an issue's repos.

import { coordJson } from "./install.js";
import { startIssue } from "./slots.js";
import { sendToSlot } from "./hub-messages.js";

export const saveProfile = (machine, name, profile) => coordJson(machine, ["profiles", "save", name, JSON.stringify(profile)]);
export const deleteProfile = (machine, name) => coordJson(machine, ["profiles", "delete", name]);

// A new profile to start from: every field, as an example.
// The moments a profile's handlers are told at, as the user reads them (profiles.js on the hub has the same names).
export const EVENTS = [
  ["agent_started", "When it starts", "Added to what it's told at its start."],
  ["plan_approved", "Plan approved", "With the message that its plan is approved."],
  ["land_refused", "Landing refused", "With what was wrong when its landing is refused."],
  ["pr_feedback", "PR feedback", "With a review, comment, failed check or conflict on its PR."],
  ["landed", "Landed", "With the message that its work has landed."],
  ["lead_given", "Lead set", "With the message that its issue has a lead: who leads, who follows."],
  ["lead_cleared", "Lead cleared", "With the message that no one leads its issue now."],
  ["follower_added", "Follower added", "To a lead, with the message that a repo follows it now."],
  ["follower_removed", "Follower removed", "To a lead, with the message that a follower is off its issue."],
];

export const TEMPLATE = {
  on_for: ["*"],
  agent: { model: "opus", permission_mode: "auto", effort: "high" },
  handlers: { agent_started: ["Read the repo's CLAUDE.md before you plan."], landed: [] },
  actions: [{ label: "Review", task: "Review the work on this track and report what you'd change." }],
  reminders: [{ every: 15, text: "Check your work still matches the plan, and tell the user if it's drifted." }],
};

// An action pressed on an issue: its repos' slots started where they aren't, then each given the action's task
// (kept for an agent still starting, which begins with it).
export async function runAction(machine, development, issue, action) {
  if (issue.slots.some((s) => s.status === "not started")) await startIssue(machine, development, { ...issue, repos: issue.slots.filter((s) => s.status === "not started").map((s) => s.repo) });
  for (const s of issue.slots.filter((s) => s.status !== "landed")) await sendToSlot(machine, s.slot, `${action.label}: ${action.task}`);
}
