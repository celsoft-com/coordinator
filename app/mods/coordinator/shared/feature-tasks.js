// Tasks, its data side (shared/features.js): a slot's task list, the user's and its agent's own, kept as
// { next, items: [{ id, text, at }] } and shown as T1, T2...; a task isn't kept once done: it's removed, never ticked.
// Pure: loaded by Node and by the mod.

const EMPTY = { next: 1, items: [] };

// A task for an issue: a hint of up to three words from its title, then its name ("Issue details popup: issue-popup").
export const taskFor = (i) => `${(i.title ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(" ").replace(/[.,:;]+$/, "")}: ${i.slug}`;

// Text alone adds a task, its id the list's next (the first 1, none given twice); with an id, that task's text
// changed, or it removed (as it's done), or moved into the place of task `to` (dragged onto it). `done` is only in
// Events from before a task done was removed, replayed as they were applied.
function change(tasks, { id, text, done, remove, to }, { at, slot, refuse }) {
  const words = typeof text === "string" ? text.trim() : undefined;
  if ((id == null || words !== undefined) && !words) refuse("A task needs its text.");
  if (id == null) return { next: tasks.next + 1, items: [...tasks.items, { id: tasks.next, text: words, at }] };
  const there = (n) => tasks.items.some((x) => x.id === n) || refuse(`${slot} has no task T${n}.`);
  there(id);
  if (remove) return { ...tasks, items: tasks.items.filter((x) => x.id !== id) };
  if (to != null) {
    there(to);
    const items = tasks.items.filter((x) => x.id !== id);
    items.splice(tasks.items.findIndex((x) => x.id === to), 0, tasks.items.find((x) => x.id === id));
    return { ...tasks, items };
  }
  return { ...tasks, items: tasks.items.map((x) => (x.id === id ? { ...x, ...(words !== undefined ? { text: words } : {}), ...(done !== undefined ? { done: Boolean(done) } : {}), at } : x)) };
}

export default {
  name: "tasks",
  fields: ["next", "items.[].id", "items.[].text", "items.[].at"],
  empty: () => EMPTY,
  change: (tasks, { id, text, remove, to }, ctx) => change(tasks, { id, text, remove, to }, ctx),
  writers: "own",
  // A task added by anyone but the slot's own agent is told to its agent by its id alone.
  tell: ({ id }, _before, after) => (id == null ? `Task T${after.next - 1} was added to your task list.` : null),
  bus: {
    type: "task",
    about: "Your slot's task list (the user's and yours, shown as T1, T2... in its Slot view): text alone adds a task; id with text changes one, id with to moves it into that task's place, and id with remove takes it off, as it's done (a task isn't kept once done). A task for an issue reads as a hint of up to three words, then the issue's name, such as \"Issue details popup: issue-popup\".",
    short: "add, change or remove a task on your slot's task list",
    body: {
      text: { type: "string", description: "the task's text (optional)" },
      id: { type: "integer", description: "the task's number, such as 3 for T3 (optional)" },
      to: { type: "integer", description: "the task whose place it moves into (optional)" },
      remove: { type: "boolean", description: "take it off, as it's done (optional)" },
    },
  },
  // Kept as the slot record's `tasks` before Tasks was a Feature, changed by `slot.task`; a task ticked done then is
  // done, so it isn't moved.
  from: "tasks",
  moved: (tasks) => ({ next: tasks.next, items: tasks.items.filter((x) => !x.done).map(({ id, text, at }) => ({ id, text, at })) }),
  replays: { "slot.task": (tasks, event, ctx) => change(tasks ?? EMPTY, event, ctx) },
};
