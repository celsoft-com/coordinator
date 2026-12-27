// Settings, Profiles: the user's profiles on the hub, each opened to edit in place, and a new one.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { saveProfile, deleteProfile, TEMPLATE } from "./hub-profiles.js";
import { hubState } from "./hub-state.js";
import { ProfileForm } from "./profile-form.js";
import { SettingsSection } from "./settings-section.js";
import { words, button, field, surface } from "./ui-controls.js";
import { listRow, sectionHeading, about, progress, note } from "./ui.js";

export class ProfilesSettings extends SettingsSection {
  // groups(): the skill groups a profile picks from, as Settings, Skills has read them.
  constructor({ groups }) {
    super();
    this.groups = groups;
    this.openProfile = null;
  }

  // The user's profiles and the hub's repos, from this copy's State (null before it has State).
  get profileList() {
    const kept = hubState()?.profiles;
    return kept ? Object.keys(kept).sort().map((name) => ({ name, from: "yours", ...kept[name] })) : null;
  }
  get repos() {
    return hubState()?.repos ?? null;
  }

  // A profile opened in an editor (made now, never while drawing); a new one starts from the template.
  pickProfile(cx, p) {
    if (p && this.openProfile?.name === p.name) {
      this.openProfile = null;
      return cx.notify();
    }
    const { name, from, ...body } = p ?? { name: "", ...TEMPLATE };
    this.openProfile = { name, isNew: !p, form: new ProfileForm(body, this.groups(), undefined, { repos: this.repos ?? [], scope: `profile:${name}` }) };
    if (!p) this.profileName = this.input("", "profile-name", "profile-name", () => {});
    cx.notify();
  }

  saveProfile(cx) {
    const o = this.openProfile;
    const name = o.isNew ? this.profileName.value().trim() : o.name;
    let body;
    try {
      body = o.form.value();
    } catch {
      this.notes.profiles = { ok: false, message: "That isn't valid JSON." };
      return cx.notify();
    }
    this.act(cx, "profiles", "Saving…", async () => {
      await saveProfile(name, body);
      if (o.isNew) this.openProfile = null;
    }, "Saved: agents started from now on get it.");
  }

  deleteProfile(cx) {
    const o = this.openProfile;
    this.act(cx, "profiles", "Deleting…", async () => {
      await deleteProfile(o.name);
      this.openProfile = null;
    }, `Deleted ${o.name}.`);
  }

  profileEditor(t) {
    const o = this.openProfile;
    return v_flex().pl(17).pb(12).gap(8)
      .when(o.isNew, (el) => el.child(h_flex().gap(12).items_center()
        .child(words(t, "Name", { width: 90, fixed: true, size: "body" }))
        .child(field(t, Input.new(this.profileName), this.focused === "profile-name").w(240))))
      .child(o.form.render(t, "st-pf"))
      .child(h_flex().gap(8)
        .child(button(t, "st-profile-save", "Save", (cx) => this.saveProfile(cx), { kind: "primary" }))
        .when(!o.isNew, (el) => el.child(button(t, "st-profile-delete", "Delete", (cx) => this.deleteProfile(cx)))));
  }

  render(t) {
    const what = (p) => [p.on_for?.includes("*") ? "every repo" : (p.on_for ?? []).join(", ") || "no repo", Object.keys(p.skills ?? {}).length ? `skills from ${Object.keys(p.skills).length} group${Object.keys(p.skills).length > 1 ? "s" : ""}` : null, Object.keys(p.handlers ?? {}).length ? "handlers" : null, (p.actions ?? []).length ? `${p.actions.length} action${p.actions.length > 1 ? "s" : ""}` : null, (p.reminders ?? []).length ? "reminders" : null].filter(Boolean).join(" · ");
    return v_flex().w_full()
      .child(sectionHeading(t, "Profiles"))
      .child(about(t, "What agents get: skills, their setup (model, permission mode, effort), what they're told at each event (agent_started, plan_approved, land_refused, pr_feedback, landed), actions that start work, and reminders every so many turns. Yours live on the hub; a team's live in its repo's .coordinator/profiles/. Agents started from now on get changes."))
      .children((this.profileList ?? []).map((p) => surface(v_flex(), t, "line")
        .child(listRow(t, `st-profile-${p.name}`, { icon: "frame/settings/shield.svg", name: p.name, detail: what(p), selected: this.openProfile?.name === p.name, onClick: (cx) => this.pickProfile(cx, p) }))
        .when(this.openProfile?.name === p.name && !this.openProfile.isNew, (el) => el.child(this.profileEditor(t)))))
      .when(this.profileList?.length === 0, (el) => el.child(note(t, "No profiles of yours on this hub yet.")))
      .child(h_flex().pt(10).child(button(t, "st-profile-new", "New profile", (cx) => this.pickProfile(cx, null))))
      .when(Boolean(this.openProfile?.isNew), (el) => el.child(div().pt(8).child(this.profileEditor(t))))
      .when(Boolean(progress(t, this.busy.profiles, this.notes.profiles)), (el) => el.child(div().pt(8).child(progress(t, this.busy.profiles, this.notes.profiles))));
  }
}
