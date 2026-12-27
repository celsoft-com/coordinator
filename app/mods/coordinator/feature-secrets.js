// Secrets, a Feature with a UI side alone: a key in the panel's header opening a popup with the hub's secrets, one list
// for every repo (secrets-view.js's SecretsEditor).

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { dialogFrame, dialogHeader, iconAction } from "./ui.js";
import { SecretsEditor } from "./secrets-view.js";

const open = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 620, height: 0.7, props: { dialog: "secrets" } });

export class SecretsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.secrets = new SecretsEditor("secrets");
    this.secrets.load(cx);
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
      .child(dialogHeader(t, "Secrets", () => this.close()))
      .child(v_flex().id("secrets-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).child(this.secrets.render(t)));
  }
}

export default {
  headerButtons: (t) => [iconAction(t, "co-secrets", "mods/coordinator/key.svg", "Secrets", () => open())],
  dialogs: { secrets: SecretsDialog },
};
