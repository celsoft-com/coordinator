// Questions, its data side (shared/features.js): an agent's question to the user, a kind of Wait of its own
// (shared/waits.js) in its slot's Runbook. The Step's text is the question; the user's answer, one of its choices or
// their own words, is the Step's result. It keeps nothing else, so the Feature has no data of its own. Pure: loaded by
// Node and by the mod.

const text = (v) => typeof v === "string" && v.trim() !== "";

export default {
  name: "questions",
  fields: [],
  empty: () => ({}),
  change: (data) => data,
  writers: "user",
  wait: {
    for: "answer",
    form: '{ for: "answer", choices?: [the answers to pick from, each a few words], document? } (a question to the user, the Step\'s text saying everything they need to answer it, or a document of the issue; they pick a choice or answer in their own words, choices or none, and the answer is its result)',
    check: (w) =>
      Object.keys(w).every((k) => ["for", "choices", "document"].includes(k)) &&
      (w.choices === undefined || (Array.isArray(w.choices) && w.choices.length > 0 && w.choices.every(text))) &&
      (w.document === undefined || text(w.document)),
    says: () => "answer its question",
    refuses: (_state, _slot, _step, { result }) => (text(result) ? null : "A question closes with its answer: a choice, or the user's own words."),
  },
};
