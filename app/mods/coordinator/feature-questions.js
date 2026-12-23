// Questions, its UI side (its data side is shared/feature-questions.js): an agent's question to the user, answered in
// its slot's Runbook. Its row has a button per choice while they fit, and Answer, which opens the task's popup; there
// every choice is a button, and Answer sends what the user wrote.

import { v_flex, TextareaState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { textArea } from "./ui-controls.js";
import { formRow } from "./ui.js";
import { changeFeature } from "./hub-features.js";
import { openTask } from "./feature-runbook.js";

// The most characters of choices a row holds beside its question; past it they're in the popup alone.
const ROW_CHARS = 30;

// The user's own words, in the task's popup.
class Answer {
  constructor({ slot, step }) {
    this.words = fieldState(`questions.answer:${slot}:${step.address}`, TextareaState, { rows: 5 });
    this.words.focus();
  }

  render(t, { step }) {
    return v_flex().w_full().child(formRow(t, step.with.choices ? "Or answer in your own words" : "Your answer", textArea(t, this.words, true, "slot-task-words")));
  }
}

// The buttons, in the row, or in the popup when `popup` is given ({ fields, close }).
function buttons(_t, { slot, step, popup = null }) {
  const answer = async (result) => {
    await changeFeature("runbook", slot, { close: step.address, result });
    popup?.close();
  };
  const choices = step.with.choices ?? [];
  const shown = popup || choices.join("").length <= ROW_CHARS ? choices : [];
  return [
    ...shown.map((choice, n) => ({ id: `choice-${n}`, label: choice, busy: "Answering…", tooltip: `Answer: ${choice}`, run: () => answer(choice) })),
    popup
      ? {
          id: "answer", label: "Answer", busy: "Answering…", primary: true, tooltip: "Answer with what you wrote",
          run: async () => {
            const words = popup.fields.words.value().trim();
            if (!words) throw new Error("Write your answer first, or pick a choice.");
            await answer(words);
          },
        }
      : { id: "answer", label: "Answer", primary: true, tooltip: "Read the whole question, and answer it", run: () => openTask(slot, step.address) },
  ];
}

export default { name: "questions", wait: { for: "answer", fields: Answer, buttons } };
