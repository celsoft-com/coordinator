// Coordinator's own Templates (shared/runbook.js has their form), kept in State by the Templates Feature as the hub
// starts, so every Runbook resolves from State alone. The user's own inherit from these, never edit them.

// Runbooks always drive a slot's work: change runs as an issue starts and orient as an agent starts, in every repo,
// unless a repo or the user binds another Runbook to the event in its place.
export const SHIPPED = {
  orient: {
    on: ["agent"],
    items: [
      { id: "look", kind: "work", text: "You're this slot's agent now: see where its work stands before going on. Read your issue (`issue`), your slot's latest messages (`read`) and your branch (`git status`, `git log` against origin's default branch), then close this Step with a note of where things stand. Your next Step carries the work on." },
    ],
  },
  change: {
    on: ["start"],
    items: [
      { id: "read", kind: "work", text: "Read your issue (`issue`) and the code it names, and check it still holds against the code as it is now and what landed since (`changes`). If it no longer holds, message the user why, then close this Step with a note saying so." },
      { id: "plan", include: ["plan"] },
      { id: "test", kind: "work", text: "Write the test your issue's Tests line names. Run only that test, and see it fail without your change." },
      { id: "build", kind: "work", text: "Make the change, running that test until it passes. Commit each finished change as you go, staging only your own files." },
      { id: "check", kind: "work", text: "Rebase onto origin's default branch, then run the repo's whole test suite once and fix what fails. While building you ran only the tests for what you changed; a rebase the Landing Queue asks for later reruns only those, unless it had conflicts." },
      { id: "errors", kind: "work", text: "Read `errors` since you started building (Coordinator's error logs: the user's mod, the hub, coord on each machine), fix each error your change made and read them again; log one that isn't yours as a problem outside your task." },
      { id: "land", include: ["land"] },
    ],
  },
  // An issue created from a slot (Feedback): the work to do it, in that slot.
  created: {
    on: ["created"],
    items: [
      { id: "do", kind: "work", text: "Work on {issue}, {issue_title}, created from this slot: read it (`issue` with its name), do what it asks, and land it with the land Runbook for it (`step` with change { use: \"land\", for: \"{issue}\" }). Close this Step once it's landed or handed on." },
    ],
  },
  plan: {
    items: [
      { id: "write", kind: "work", text: "Plan the change as your plan skill says, and publish its plan page with `doc`. Close this Step with the document's name as its result." },
      { id: "approve", kind: "wait", text: "Waits for the user to approve the plan, {write.result}.", with: { for: "document", document: "{write.result}" }, if: "{leash}=gated" },
    ],
  },
  land: {
    items: [
      { id: "summary", kind: "work", text: "Say what this landing changes, for the user and the repo's history: commit everything first, then close this Step with that summary as its result (`step` with close true and result). When your issue has more to do after this landing, first choose go's Option more true (`step` with change { choose: go's address, option: \"more\", value: \"true\", why }), so landing leaves it open. Coordinator lands your branch next; don't land it yourself." },
      { id: "approve", kind: "wait", text: "Land {branch}: {summary.result}", with: { for: "user", label: "Land" }, if: "{leash}=gated" },
      { id: "go", kind: "action", text: "Land {branch}.", options: { more: { choices: [false, true], default: false } }, with: { action: "land", summary: "{summary.result}", more: "{more}" } },
      { id: "landed", include: ["landed"], if: "{go.more}=false" },
    ],
  },
  // What follows a landing for good: its issue closed once every slot on it has landed, and a one-off follower's lead
  // told and the follower closed.
  landed: {
    items: [
      { id: "settle", kind: "action", text: "Close {issue} once every slot on it has landed.", with: { action: "settle", issue: "{issue}" } },
      { id: "tell", kind: "action", text: "Tell {lead} this follower landed.", if: "{role}=follower", with: { action: "message", to: "{lead}", text: "{slot} landed {issue}: {settle.result} It closes now: a one-off follower is done once it lands." } },
      { id: "finish", kind: "action", text: "Close this slot: a one-off follower is done once it lands.", if: "{role}=follower", with: { action: "finish" } },
    ],
  },
};
