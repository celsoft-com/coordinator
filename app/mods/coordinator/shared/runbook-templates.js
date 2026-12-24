// Coordinator's own Templates (shared/runbook.js has their form), kept in State by the Templates Feature as the hub
// starts, so every Runbook resolves from State alone. The user's own inherit from these, never edit them.

// Runbooks always drive a slot's work: change runs as an issue starts and orient as an agent starts, error for each
// error the Error Watcher hands its slot and rescue for a stuck main checkout, in every repo, unless a repo or the user
// binds another Runbook to the event in its place.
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
  // A slot made its group's lead: how it hands out the group's work.
  lead: {
    on: ["lead"],
    items: [
      { id: "tasks", kind: "work", text: "You lead {group}. Read your group (`group`) and its repos' open issues (`issues`), and put the group's work in your Runbooks as tasks (`step` with change { add: { kind: \"work\", text } }): one for each piece of work, and one for each follower pending or working, naming its issue (a hint of up to three words, then its slug, such as `Fix the login: login-fix`). Close this Step once your Runbooks show the group's work." },
      { id: "hand", kind: "work", text: "Start every ready task at once with `start`, naming no slot and no group: each gets a one-off follower of its own in your group, closed as it lands for good; or with keep true the repo's Kept Follower, kept for the repo's next issue. `open` an issue first for a task with none. You keep the group's work: never build, fix or plan a task yourself. Close each task once its follower lands or is closed, and this Step once every ready task has a follower." },
      { id: "wake", kind: "action", text: "Turn your wake-up on while followers work.", with: { action: "wake", every: 15, note: "Check each follower with group and issue: unstick any that stalled, close the task of each that landed or was closed (close_follower a Kept Follower you have no more work for), start the next ready task, and turn this off (wake with off true) once nothing is in flight." } },
    ],
  },
  // An issue the Error Watcher opened for an error, in its slot: each handed in turn, the conversation cleared between.
  error: {
    on: ["error"],
    items: [
      { id: "fix", kind: "work", text: "A new error from Coordinator's error logs is yours: {issue}, {issue_title}. Its issue has what it said, where and when, its stack and its key. Bring your branch up to date with origin's default branch first: your last fix landed from it. Then fix its cause here, with a test that fails without the fix, put the land Runbook in for it (`step` with change { use: \"land\", for: \"{issue}\", next: true }) and close this Step, which hands you its first; or, when another slot's change caused it and that slot is still at work, hand it on (message that slot and comment on the issue) and close this Step." },
      { id: "clear", kind: "action", text: "Clear this agent's conversation once its turn ends, for the next error.", with: { action: "clear" } },
    ],
  },
  // A stuck main checkout's issue, in a slot of its own: its lead (or the user) told, the agent sorting it out.
  rescue: {
    on: ["rescue"],
    items: [
      { id: "tell-lead", kind: "action", text: "Tell {lead} the main checkout was left behind.", if: "{role}=follower", with: { action: "message", to: "{lead}", text: "{issue_title}: {slot} sorts it out in {issue}, which says what was moved." } },
      { id: "tell-user", kind: "action", text: "Tell the user the main checkout was left behind.", if: "{role}=alone", with: { action: "message", to: "user", text: "{issue_title}: {slot} sorts it out in {issue}, which says what was moved." } },
      { id: "sort", kind: "work", text: "Read {issue} (`issue`): the hub couldn't bring a main checkout up to date, and it says what was moved onto your branch. Decide what to do with what's there: land what's worth keeping, hand it to the issue it belongs to, or drop it; ask the user what only they can decide as a question in your Runbook. Close this Step once it's sorted." },
      { id: "land", include: ["land"] },
    ],
  },
  plan: {
    items: [
      { id: "write", kind: "work", text: "Plan the change as your plan skill says (the problem, how it works today, the solution, and pros and cons), no more than it needs, and publish the plan's page with `doc`; close this Step with the document's name as its result. When the change needs no plan, publish none: on a gated issue first skip the Wait for its approval (`step` with change { skip: this Step's address with approve for write, why }, why a line saying why it needs none), then close this Step with that line as its note." },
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
