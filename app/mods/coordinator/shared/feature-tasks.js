// Tasks, its data side (shared/features.js): a slot's task list, the user's and its agent's own, kept as
// { next, items: [{ id, text, at, by, history }], removed } and shown as T1, T2...; a task isn't kept on the list once
// done: it's removed, never ticked, and kept in `removed`; nothing anyone wrote is lost.
// Pure: loaded by Node and by the mod.

const EMPTY = { next: 1, items: [] };

// A task for an issue: a hint of up to three words from its title, then its name ("Issue details popup: issue-popup").
export const taskFor = (i) => `${(i.title ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(" ").replace(/[.,:;]+$/, "")}: ${i.slug}`;

// How many removed tasks a list keeps, newest last, so what was on it can be brought back.
export const KEPT = 100;

// Text alone adds a task, its id the list's next (the first 1, none given twice), kept with who wrote it (`by`: the
// agent's slot, null for the user); with an id, that task's text changed (its text before kept in its `history`,
// oldest first), or it removed (as it's done; kept in `removed`), or moved into the place of task `to` (dragged onto
// it), or brought back (`restore`): a removed one onto the end of the list, and with `version` (its number in the
// task's history, from 1) that earlier text in place of its text, the text it had kept in its history. No change at
// all only reads it, changing nothing. `done` is only in Events from before a task done was removed, replayed as they
// were applied, as are their adds, changes and removals (`kept` false: no history then).
function change(tasks, { id, text, done, remove, to, restore, version }, { at, slot, by = null, refuse }, kept = true) {
  const words = typeof text === "string" ? text.trim() : undefined;
  if (kept && id == null && words === undefined) return tasks;
  if ((id == null || words !== undefined) && !words) refuse("A task needs its text.");
  if (id == null) return { ...tasks, next: tasks.next + 1, items: [...tasks.items, { id: tasks.next, text: words, at, ...(kept ? { by } : {}) }] };
  const gone = kept && (tasks.removed ?? []).find((x) => x.id === id);
  if (restore && gone) {
    const { removed: _r, removedBy: _b, ...task } = gone;
    return change({ ...tasks, items: [...tasks.items, task], removed: tasks.removed.filter((x) => x !== gone) }, { id, ...(version != null ? { restore, version } : {}) }, { at, slot, by, refuse });
  }
  const there = (n) => tasks.items.some((x) => x.id === n) || refuse(`${slot} has no task T${n}.`);
  there(id);
  const task = tasks.items.find((x) => x.id === id);
  // Its text replaced: the one it had kept in its history first.
  const retext = (words) => ({ ...tasks, items: tasks.items.map((x) => (x.id === id ? { ...x, text: words, at, by, history: [...(x.history ?? []), { text: x.text, at: x.at, by: x.by ?? null }] } : x)) });
  if (restore) {
    if (version == null) return tasks;
    const earlier = (task.history ?? [])[version - 1] ?? refuse(`T${id} has no version ${version} of its text.`);
    return earlier.text === task.text ? tasks : retext(earlier.text);
  }
  if (remove) {
    const items = tasks.items.filter((x) => x.id !== id);
    return kept ? { ...tasks, items, removed: [...(tasks.removed ?? []), { ...task, removed: at, removedBy: by }].slice(-KEPT) } : { ...tasks, items };
  }
  if (to != null) {
    there(to);
    const items = tasks.items.filter((x) => x.id !== id);
    items.splice(tasks.items.findIndex((x) => x.id === to), 0, task);
    return { ...tasks, items };
  }
  if (!kept) return { ...tasks, items: tasks.items.map((x) => (x.id === id ? { ...x, ...(words !== undefined ? { text: words } : {}), ...(done !== undefined ? { done: Boolean(done) } : {}), at } : x)) };
  return words !== undefined && words !== task.text ? retext(words) : tasks;
}

// Who wrote a task, as its agent is told: the user, or the slot.
const who = (by) => (by ? by : "The user");

export default {
  name: "tasks",
  fields: [
    "next", "items.[].id", "items.[].text", "items.[].at", "items.[].by",
    "items.[].history.[].text", "items.[].history.[].at", "items.[].history.[].by",
    "removed.[].id", "removed.[].text", "removed.[].at", "removed.[].by", "removed.[].removed", "removed.[].removedBy",
    "removed.[].history.[].text", "removed.[].history.[].at", "removed.[].history.[].by",
  ],
  empty: () => EMPTY,
  change: (tasks, { id, text, remove, to, restore, version }, ctx) => change(tasks, { id, text, remove, to, restore, version }, ctx),
  writers: "own",
  // A task added, or brought back, by anyone but the slot's own agent is told to its agent with its text and who wrote
  // it, so it never has to ask for it.
  tell: ({ id, restore }, before, after, { by }) => {
    if (id == null) return `${who(by)} added T${after.next - 1} to your task list: ${after.items.at(-1).text}`;
    const back = restore && !before.items.some((x) => x.id === id) && after.items.find((x) => x.id === id);
    return back ? `${who(by)} brought back T${id} onto your task list: ${back.text}` : null;
  },
  bus: {
    type: "task",
    about: "Your slot's task list (the user's and yours, shown as T1, T2... in its Slot view), answered as it is after: no fields reads it, changing nothing; text alone adds a task; id with text changes one; id with to moves it into that task's place; id with remove takes it off, as it's done; id with restore brings a removed one back, and with version (its number in the task's history) puts that earlier text back. Nothing is lost: a task's earlier texts are kept in its history and removed tasks in removed (the newest 100), each with who wrote it (by: a slot, or null for the user). Never change a task's text to read it. A task for an issue reads as a hint of up to three words, then the issue's name, such as \"Issue details popup: issue-popup\".",
    short: "read, add, change, remove or restore a task on your slot's task list",
    body: {
      text: { type: "string", description: "the task's text (optional)" },
      id: { type: "integer", description: "the task's number, such as 3 for T3 (optional)" },
      to: { type: "integer", description: "the task whose place it moves into (optional)" },
      remove: { type: "boolean", description: "take it off, as it's done (optional)" },
      restore: { type: "boolean", description: "bring task id back: a removed one, or with version an earlier text (optional)" },
      version: { type: "integer", description: "with restore, the number of the earlier text in the task's history, from 1 (optional)" },
    },
  },
  // Kept as the slot record's `tasks` before Tasks was a Feature, changed by `slot.task`; a task ticked done then is
  // done, so it isn't moved.
  from: "tasks",
  moved: (tasks) => ({ next: tasks.next, items: tasks.items.filter((x) => !x.done).map(({ id, text, at }) => ({ id, text, at })) }),
  replays: { "slot.task": (tasks, event, ctx) => change(tasks ?? EMPTY, event, ctx, false) },
};
