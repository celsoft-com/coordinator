// Coordinator's own Templates (shared/runbook.js has their form), kept in State by the Templates Feature as the hub
// starts, so every Runbook resolves from State alone. The user's own inherit from these, never edit them.

export const SHIPPED = {
  change: {
    items: [
      { id: "read", kind: "work", text: "Read your issue (`issue`) and the code it names, and check it still holds against the code as it is now and what landed since (`changes`). If it no longer holds, message the user why, then close this Step with a note saying so." },
      { id: "plan", kind: "work", text: "Plan the change: publish its plan page with `doc` and record it with `plan`, as your plan skill says. Then close this Step; the next waits for the user to approve it." },
      { id: "approve", kind: "wait", text: "Waits for the user to approve your plan.", with: { for: "plan" } },
      { id: "test", kind: "work", text: "Write the test your issue's Tests line names. Run only that test, and see it fail without your change." },
      { id: "build", kind: "work", text: "Make the change, running that test until it passes. Commit each finished change as you go, staging only your own files." },
      { id: "check", kind: "work", text: "Rebase onto origin's default branch, then run the repo's whole test suite once and fix what fails." },
      { id: "errors", kind: "work", text: "Read `errors` since you started building, and fix each error your change made." },
      { id: "land", kind: "work", text: "Land your work with a summary of what changed: `ask_land` when your issue is gated, `land` when it's free. Then end your turn." },
    ],
  },
};
