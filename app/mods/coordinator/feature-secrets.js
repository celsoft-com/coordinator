// Secrets, a Feature with a UI side alone: a key in the Slot view's row of buttons opening a popup with its repo's
// Repo Secrets (secrets-view.js's SecretsEditor, as its repo's Configure shows them).

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { dialogFrame, dialogHeader, iconAction } from "./ui.js";
import { SecretsEditor } from "./secrets-view.js";
import { follow } from "./hub-state.js";

const open = (repo) => openOverlay({ mod: "coordinator", kind: "dialog", width: 620, height: 0.7, props: { dialog: "secrets", repo } });

export class SecretsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.secrets = new SecretsEditor("slot-secrets");
    this.secrets.load(cx, props().repo);
    // Its managed scripts are drawn from State as it changes.
    follow(cx);
  }

  close() {
    closeOverlay(this.overlay);
  }

  render(t) {
    return dialogFrame(v_flex().id("secrets").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Secrets of ${props().repo}`, () => this.close()))
      .child(v_flex().id("secrets-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).child(this.secrets.render(t, { heading: false })));
  }
}

export default {
  slotButtons: (t, slot) => [iconAction(t, "slot-secrets", "mods/coordinator/key.svg", "Secrets", () => open(slot.repo))],
  dialogs: { secrets: SecretsDialog },
};
