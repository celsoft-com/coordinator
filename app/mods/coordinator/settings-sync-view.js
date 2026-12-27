// Settings, Mod sync: the machine and folder the mods are copied from, what was copied and when, and the code the hub
// runs against this app's.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { machines } from "herdr";
import { settings, hub as chosenHub } from "./store.js";
import { syncer, syncStatus } from "./sync.js";
import { tellModSync } from "./upkeep.js";
import { codeLine } from "./shared/derive.js";
import { hubState } from "./hub-state.js";
import { SettingsSection, saveLocal } from "./settings-section.js";
import { words, button, field, segmented } from "./ui-controls.js";
import { sectionHeading, about, settingRow, progress, note } from "./ui.js";

export class SyncSettings extends SettingsSection {
  // mine(): this app's own mod's version.json (null until read).
  constructor({ mine }) {
    super();
    this.mine = mine;
    this.folder = this.input(settings().sync.folder, "~/path/to/app/mods", "sync", (cx) => this.saveSync(cx));
  }

  saveSync(cx) {
    const sync = { ...settings().sync, folder: this.folder.value().trim() };
    if (JSON.stringify(sync) === JSON.stringify(settings().sync)) return;
    this.act(cx, "sync", "Saving…", async () => {
      await saveLocal({ sync });
      if (chosenHub()) await tellModSync();
    }, sync.machine && sync.folder ? "Syncing from there." : null);
  }

  render(t) {
    const s = settings();
    const others = machines().filter((m) => m.name);
    const pickMachine = (name) => (_e, cx) => this.act(cx, "sync", "Saving…", async () => {
      await saveLocal({ sync: { ...s.sync, machine: name } });
      if (chosenHub()) await tellModSync();
    });
    return v_flex().w_full()
      .child(sectionHeading(t, "Mod sync"))
      .child(about(t, "For developing these mods on another machine: every mod in that folder is copied here and reloads within seconds of a save there."))
      .child(settingRow(t, "Machine", others.length ? null : "None yet; add one in Herdr's Settings, Machines.",
        segmented(t, "st-sm", others.map((m) => [m.name, m.name]), s.sync.machine, (name, cx) => pickMachine(name)(null, cx))))
      .child(settingRow(t, "Folder of mods", "On that machine; ~/ allowed.", field(t, Input.new(this.folder), this.focused === "sync").w(240)))
      .when(Boolean(s.sync.machine && s.sync.folder), (el) => el.child(this.syncState(t, syncStatus())))
      .when(Boolean(progress(t, this.busy.sync, this.notes.sync)), (el) => el.child(div().pt(8).child(progress(t, this.busy.sync, this.notes.sync))));
  }

  // Each mod there, and when it last changed here; the last sync's error, if it failed.
  syncState(t, st) {
    const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    const mods = Object.entries(st?.mods ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return v_flex().w_full().pt(14)
      .child(sectionHeading(t, "Synced"))
      .when(Boolean(st?.error), (el) => el.child(note(t, st.error, "blocked")))
      .children(mods.map(([mod, at]) => settingRow(t, mod, at ? `changed ${time(at)}` : "unchanged since this app started syncing", null)))
      // The code the hub's server runs, so the user sees when a change has reached it.
      .when(Boolean(chosenHub()), (el) => el.child(settingRow(t, "Hub", !chosenHub()?.online ? "Out of reach now." : codeLine(hubState()?.server?.code, this.mine()) ?? "Not known yet.", null)))
      .child(h_flex().pt(8).gap(12).items_center()
        .child(button(t, "st-sync-now", "Sync now", (cx) => this.act(cx, "sync", "Syncing…", async () => {
          const was = syncStatus()?.at ?? null;
          const r = await syncer.tick(settings().sync);
          if (r?.error) throw new Error(r.error);
          return r?.at !== was;
        }, (pulled) => (pulled ? "Updated." : "Already current."))))
        .when(Boolean(st?.at), (el) => el.child(words(t, `Updated ${time(st.at)}`, { size: "small", tone: "dim" }))));
  }
}
