// The Features' own kinds of Wait: what a Runbook waits for the user on, decided in the slot's Runbook with that kind's
// own buttons, without the Runbook Feature knowing any kind. A Feature's data side declares one as its `wait`
// (shared/features.js lists what it says, and declares each here as it loads); its UI side adds its buttons
// (features.js `wait`). Kept apart from features.js since the Runbook model and Features read it. Pure: loaded by Node
// and by the mod.

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// What a Wait names in `with.for` that's the Runbook Feature's own, `user` alone being an approval a landing takes.
const OWN = ["user", "document", "plan", "step"];

const kinds = new Map();

// Declares a Feature's kind of Wait; one named as another, or as one of the Runbook Feature's own, is a mistake in code.
export function declareWait(kind) {
  if (!NAME.test(kind.for ?? "") || OWN.includes(kind.for) || kinds.has(kind.for)) throw new Error(`A Feature's kind of Wait can't be named ${JSON.stringify(kind.for)}.`);
  kinds.set(kind.for, kind);
}

// The Feature's kind a Step waits on, or null for any other Step.
export const waitOf = (x) => (x?.kind === "wait" ? kinds.get(x.with?.for) ?? null : null);

// What agents are told of the kinds there are, after the Step form: nothing while there's none.
export const waitForms = () =>
  kinds.size
    ? ` A Wait's with may also be ${[...kinds.values()].map((k) => k.form).join(", or ")}; one of these added with now: true ({ add, now: true }) waits from that moment beside the Step you're on (or after \`after\`), holding up nothing after it, and without now it takes its place in the order.`
    : "";

// The Feature's kind a Step asks the user by: the one a Wait names, or the one a running Step of another kind waits on
// (its kind's `also`, such as a Script Step whose script waits for review), or null.
export const askOf = (x) => waitOf(x) ?? (x?.state === "running" ? [...kinds.values()].find((k) => k.also?.(x)) ?? null : null);

// Whether a Step asks the user by a Feature's kind now: running, not over, not decided yet (its kind's `asks`), nor
// taken up since to be carried out.
export const asksUser = (state, slot, x) => {
  const kind = askOf(x);
  return Boolean(kind) && x.state === "running" && x.waiting !== "run" && !waitOver(state, slot, x) && (kind.asks?.(state, slot, x) ?? true);
};

// How a running Step of a Feature's kind is over, from State: { note, result? } to close it with, or null while it waits
// (a kind with no `over` waits until it's closed).
export const waitOver = (state, slot, x) => waitOf(x)?.over?.(state, slot, x) ?? null;
