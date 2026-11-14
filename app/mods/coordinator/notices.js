// What to tell the user when slots' stages move on: a PR opened, work landed. Only changes count, never what a
// stage was when the panel first saw it.

const SAID = { pr: (slot) => [`${slot}: PR open`, "info"], landed: (slot) => [`${slot} landed`, "success"] };

// From the stages last seen ({ address: stage }) and now ([{ address, slot, stage, pane }]): the notifications
// to post, and the stages to remember.
export function stageNotices(seen, now) {
  const next = {};
  const notes = [];
  for (const a of now) {
    const stage = a.stage ?? null;
    next[a.address] = stage;
    if (!(a.address in seen) || seen[a.address] === stage || !SAID[stage]) continue;
    const [title, level] = SAID[stage](a.slot);
    notes.push({ title, level, ...(a.pane ? { action: { name: "pane.focus", args: { pane: a.pane } } } : {}) });
  }
  return { next, notes };
}
