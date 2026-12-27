// Coordinator's Settings, drawn and behaving as Herdr's own: sections on the left, every change written at once (no
// Save), Esc closes. Each section is a view of its own (settings-*-view.js, skills-view.js); data and saving are
// store.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { closeOverlay, props } from "herdr";
import { ownVersion } from "./sync.js";
import { follow } from "./hub-state.js";
import { HubSettings } from "./settings-hub-view.js";
import { GithubSettings } from "./settings-github-view.js";
import { SkillsSettings } from "./skills-view.js";
import { ProfilesSettings } from "./settings-profiles-view.js";
import { SidebarSettings } from "./settings-sidebar-view.js";
import { SyncSettings } from "./settings-sync-view.js";
import { words, surface } from "./ui-controls.js";
import { dialogFrame, navItem } from "./ui.js";

const I = (name) => `frame/settings/${name}.svg`;
const SECTIONS = [
  { id: "hub", title: "Hub", icon: I("server") },
  { id: "github", title: "GitHub", icon: "mods/coordinator/github.svg" },
  { id: "skills", title: "Skills", icon: "mods/coordinator/skills.svg" },
  { id: "profiles", title: "Profiles", icon: I("shield") },
  { id: "sidebar", title: "Sidebar", icon: I("palette") },
  { id: "sync", title: "Mod sync", icon: I("refresh") },
];

export class SettingsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.github = new GithubSettings();
    follow(cx, () => this.onState(cx));
    this.handle = cx.focus_handle();
    this.section = SECTIONS.some((x) => x.id === props()?.section) ? props().section : "hub";
    // This app's own mod's version.json, which the code the hub and each machine run is shown against.
    this.version = null;
    const mine = () => this.version;
    this.sync = new SyncSettings({ mine });
    this.hub = new HubSettings({ mine, openGithub: (cx) => { this.section = "github"; cx.notify(); } });
    this.skills = new SkillsSettings(cx);
    this.profiles = new ProfilesSettings({ groups: () => this.skills.groups() });
    this.sidebar = new SidebarSettings();
    if (this.section === "hub") this.hub.probe(cx);
    cx.spawn(async (cx) => {
      this.version = await ownVersion();
      cx.notify();
    });
    this.handle.focus();
  }

  // State changed: a GitHub sign-in seen waiting said done or failed, and Skills' groups read again.
  onState(cx) {
    this.github.onState();
    if (this.section === "skills") this.skills.onState(cx);
  }

  close() {
    closeOverlay(this.overlay);
  }

  render(t) {
    const nav = surface(v_flex().flex_none().w(190).p(10).gap(2), t, "divider")
      .child(div().px(10).pt(6).pb(12).child(words(t, "Coordinator", { size: "title", weight: "bold" })))
      .children(SECTIONS.map((x) => {
        const on = x.id === this.section;
        return navItem(t, `st-s-${x.id}`, x.icon, x.title, on, (cx) => {
            this.section = x.id;
            // Read again each time it's shown, so what changed meanwhile (a machine switched off, a failure since
            // fixed) is never shown stale.
            if (x.id === "skills") this.skills.read(cx);
            if (x.id === "hub") this.hub.probe(cx);
            this.handle.focus();
            cx.notify();
          });
      }));
    return dialogFrame(h_flex().id("co-settings").track_focus(this.handle).size_full().min_h(0).items_start(), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          this.close();
        }
      })
      .child(nav.h_full())
      .child(div().relative().flex_1().min_w(0).h_full()
        .child(div().id("co-st-body").size_full().overflow_y_scroll()
          .child(div().px(28).py(22).child(this[this.section].render(t))))
        .child(Scrollbar.vertical("co-st-body").mode("always").absolute().inset_0()));
  }
}
