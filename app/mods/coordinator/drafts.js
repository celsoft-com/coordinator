// Every text field the mod draws is made here, so what the user typed survives Mod sync's reload of the mod. Herdr
// reloads each copy in place (an overlay keeps its id and props) but makes it anew, its fields empty, and tells the old
// copy nothing first; so Mod sync, just before it copies the mod's new files in, keeps each field's typed text in
// Herdr's shared notes (keepDrafts), and the new load's copy sets it back into the field of the same name as it makes
// it. A copy is known by its props, an overlay's id among them. A masked field (a secret's value) is never kept.
import { props, shared, setShared } from "herdr";

const KEPT = "coordinator.drafts";

// The live fields, by copy, then name: { state, made: the text it was made with, masked }. One for every copy.
const live = new Map();
// The fields given their kept text in this load, by copy and name: each is given it once, as it's first made.
const given = new Set();
const restoredStates = new WeakSet();

const copyOf = (p) => JSON.stringify(p ?? {});

// A new field (Herdr's InputState, TextareaState or EditorState, its options as theirs), holding its kept text when
// the copy had some typed in it before the reload. `masked` is ours: Herdr's `InputState.new` takes no such option, so
// the field is masked once it's made.
export function fieldState(name, Kind, options = {}) {
  const state = Kind.new(options);
  const copy = copyOf(props());
  if (!live.has(copy)) live.set(copy, new Map());
  const masked = Boolean(options.masked);
  if (masked) state.set_masked(true);
  live.get(copy).set(name, { state, made: options.value ?? "", masked });
  const id = `${copy}\n${name}`;
  if (given.has(id)) return state;
  given.add(id);
  const text = shared(KEPT)?.[copy]?.[name];
  if (typeof text === "string" && !masked) {
    state.set_value(text);
    restoredStates.add(state);
  }
  return state;
}

// Whether a field holds text kept from before the reload: what the user typed, which a dialog filling it from State
// leaves as it is.
export const restored = (state) => restoredStates.has(state);

// Mod sync, just before it copies the coordinator mod in: every field's text that isn't what it was made with.
export function keepDrafts() {
  const kept = {};
  for (const [copy, fields] of live) {
    const typed = {};
    for (const [name, { state, made, masked }] of fields) {
      const text = masked ? made : state.value();
      if (text !== made) typed[name] = text;
    }
    if (Object.keys(typed).length) kept[copy] = typed;
  }
  const next = Object.keys(kept).length ? kept : null;
  if (JSON.stringify(next) !== JSON.stringify(shared(KEPT) ?? null)) setShared(KEPT, next);
}

// A copy closing (its overlay or block gone, or the app quitting): its fields and what was kept for it go.
export function forgetDrafts(p) {
  const copy = copyOf(p);
  live.delete(copy);
  const kept = shared(KEPT);
  if (!kept?.[copy]) return;
  const { [copy]: _, ...rest } = kept;
  setShared(KEPT, Object.keys(rest).length ? rest : null);
}
