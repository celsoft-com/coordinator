// Profiles on the hub, as the mod reads and changes them; and the actions they give an issue's repos.

import { coordJson } from "./install.js";
import { startIssue } from "./slots.js";
import { sendToSlot } from "./hub-messages.js";
import { workingOn } from "./shared/derive.js";

export const saveProfile = (name, profile) => coordJson(["profiles", "save", name, JSON.stringify(profile)]);
export const deleteProfile = (name) => coordJson(["profiles", "delete", name]);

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
  ["follower_landed", "Follower landed", "Retired: nothing sends it now. What a lead is told as a one-off follower lands is the tell Step of Coordinator's landed Runbook, yours to edit."],
  ["follower_removed", "Follower removed", "To a lead, with the message that a follower is off its issue."],
  ["script_approved", "Script approved", "Told first as the user approves a managed script a task of its Runbook waits on; the task then gives its arguments and secrets, or its run's result."],
  ["script_declined", "Script declined", "Told first as the user declines a managed script a task of its Runbook waits on."],
  ["script_removed", "Script removed", "Retired: nothing sends it now. Only an approved script is removed, and what waits for your review stays."],
  ["secret_given", "Secret given", "With the message that one of its repo's secrets has a value now, by name."],
  ["secret_removed", "Secret removed", "With the message that one of its repo's secrets lost its value, by name."],
  ["tenets_changed", "Tenets changed", "With the message that the user changed its repo's tenets: the list as it is now."],
];

export const TEMPLATE = {
  on_for: ["*"],
  agent: { model: "opus", permission_mode: "auto", effort: "high" },
  handlers: { agent_started: ["Read the repo's CLAUDE.md before you plan."], landed: [] },
  actions: [{ label: "Review", task: "Review the work on this branch and report what you'd change." }],
  reminders: [{ every: 15, text: "Check your work still matches the plan, and tell the user if it's drifted." }],
};

// An action pressed on an issue: each slot working on it given the action's task, or, with none, one started on it
// opening with the task.
export async function runAction(development, issue, action) {
  const task = `${action.label}: ${action.task}`;
  const on = workingOn(issue);
  if (on.length) for (const x of on) await sendToSlot(x.slot, task);
  else await startIssue(development, issue, { task });
}
