// A group, new or open: the user names a new one and picks its icon's color and icon; an open one is renamed and
// recolored here (its id never changing) and shows its lead's asks to bring a repo in; Remove takes the group out. A
// group holds slots, never repos or a branch: its slots come in by its +, Move to group and start, and show in the
// panel and the issue popup, not here. The default group always exists, so it has no Remove.

import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, openOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { groupOf, groupNameTaken } from "./shared/derive.js";
import { groupNameError, GROUP_COLORS, GROUP_ICONS, DEFAULT_GROUP } from "./shared/shared.js";
import { createGroup, editGroup, removeGroup, answerFollower } from "./hub-groups.js";
import { words, button, field, swatches, iconPicks } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, warning, callout, groupIcon } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

// The colors a group's icon takes, its plain color first.
const COLORS = [[null, "Plain"], ...Object.entries(GROUP_COLORS)];
// The icons it takes, its plain people icon first.
const ICONS = [[null, "People"], ...Object.entries(GROUP_ICONS)].map(([key, name]) => [key, name, groupIcon(key)]);

// `id`: an open group, by its id; none: a new one.
export const openGroup = (id = null) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: id ? 0.8 : 360, props: { dialog: "group", ...(id ? { id } : {}) } });

export class GroupDialog {
  constructor(_view, cx) {
    follow(cx);
    const p = props() ?? {};
    this.id = p.id ?? null;
    // A new group's icon color, picked before it's made.
    this.color = null;
    // And its icon.
    this.icon = null;
    this.error = null;
    this.busy = null;
    this.focused = null;
    this.nameInput = InputState.new({ value: this.group?.name ?? "", placeholder: "Web team" });
    this.nameInput.on("change", (_e, cx) => cx.notify());
    this.nameInput.on("focus", (_e, cx) => { this.focused = "name"; cx.notify(); });
    this.nameInput.on("blur", (_e, cx) => { if (this.focused === "name") this.focused = null; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  get group() {
    return this.id && hubState() ? groupOf(hubState(), this.id) : null;
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Runs one action, showing what it's doing and any refusal in the dialog.
  act(cx, what, work) {
    if (this.busy) return;
    this.busy = what;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("group dialog", e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  // What's wrong with the name typed: its form, or another group answering to it; null when it's fine.
  nameWrong() {
    const typed = this.nameInput.value().trim();
    if (!typed) return null;
    const taken = hubState() ? groupNameTaken(hubState(), typed, this.id) : null;
    return groupNameError(typed) ?? (taken ? `${groupOf(hubState(), taken)?.loose ? "A slot of the default group" : "Another group"} answers to ${typed} already.` : null);
  }

  // The new group made with its name and color; the dialog closes, the group showing in the panel.
  async create() {
    const name = this.nameInput.value().trim();
    const wrong = groupNameError(name) ?? this.nameWrong();
    if (wrong) throw new Error(wrong);
    await createGroup(name, { color: this.color, icon: this.icon });
    post({ title: `Group ${name} made`, level: "info" });
    this.close();
  }

  // The open group renamed to what's typed.
  async rename() {
    const name = this.nameInput.value().trim();
    const wrong = groupNameError(name) ?? this.nameWrong();
    if (wrong) throw new Error(wrong);
    await editGroup(this.id, { name });
  }

  async remove() {
    const name = this.group?.name ?? this.id;
    await removeGroup(this.id);
    post({ title: `Group ${name} removed`, level: "info" });
    this.close();
  }

  // A group's name, its icon's color and its icon: typed and picked for a new one, changed at once for an open one.
  look(t, g) {
    const typed = this.nameInput.value().trim();
    const wrong = this.nameWrong();
    const renamed = g && typed && typed !== g.name && !wrong;
    return v_flex()
      .child(label(t, "Name"))
      .child(h_flex().gap(8).items_center()
        .child(v_flex().flex_1().min_w(0).child(field(t, Input.new(this.nameInput), this.focused === "name")))
        .when(Boolean(renamed), (el) => el.child(button(t, "gd-rename", this.busy === "rename" ? "Renaming…" : "Rename", (cx) => this.act(cx, "rename", () => this.rename()), { size: "dialog" }))))
      .when(Boolean(wrong), (el) => el.child(warning(t, wrong)))
      .child(label(t, "Color"))
      .child(swatches(t, "gd-color", COLORS, g ? g.color : this.color, (color, cx) => {
        if (!g) {
          this.color = color;
          return cx.notify();
        }
        if (color !== g.color) this.act(cx, "color", () => editGroup(g.id, { color }));
      }))
      .child(label(t, "Icon"))
      .child(iconPicks(t, "gd-icon", ICONS, g ? g.icon : this.icon, g ? g.color : this.color, (icon, cx) => {
        if (!g) {
          this.icon = icon;
          return cx.notify();
        }
        if (icon !== g.icon) this.act(cx, "icon", () => editGroup(g.id, { icon }));
      }));
  }

  // An open group: its look and its lead's asks.
  openBody(t, g) {
    return v_flex()
      .child(this.look(t, g))
      .children(g.follower_requests.map((r, n) => callout(t, `gd-follow-${n}`, `${r.by} asks to bring ${r.repo} in, following it${r.issue ? ` on ${r.issue}` : ""}.`, [
        button(t, `gd-follow-no-${n}`, "Decline", (cx) => this.act(cx, "follower", () => answerFollower(g.id, r.repo, false))),
        button(t, `gd-follow-yes-${n}`, "Approve", (cx) => this.act(cx, "follower", () => answerFollower(g.id, r.repo, true)), { kind: "primary" }),
      ])));
  }

  render(t) {
    const g = this.group;
    const typed = this.nameInput.value().trim();
    const making = !this.id;
    // An open group's name shows once State has it, until the user types another.
    if (g && !this.named) {
      this.named = true;
      if (!typed) this.nameInput.set_value(g.name);
    }
    return dialogFrame(v_flex().id("group").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, making ? "New group" : `Group ${g?.name ?? this.id}`, () => this.close()))
      .child(intro(t, making
        ? "A group holds slots that work on things together, each on a branch of its own. Its + makes a slot in it, and Move to group moves one in; make one of its slots lead, and the rest follow it."
        : !g ? "Reading the group…"
        : g.id === DEFAULT_GROUP ? `${g.slots.length} slot${g.slots.length === 1 ? "" : "s"}${g.lead ? `, led by ${g.lead}` : ""}: every slot not put in another group, any number of one repo, each on its own worktree.`
        : `${g.slots.length} slot${g.slots.length === 1 ? "" : "s"}${g.lead ? `, led by ${g.lead}` : ", no lead yet"}.`))
      .child(v_flex().id("gd-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(making, (el) => el.child(this.look(t, null)))
        .when(!making && Boolean(g), (el) => el.child(this.openBody(t, g))))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .when(!making && g?.id !== DEFAULT_GROUP, (el) => el.child(button(t, "gd-remove", this.busy === "remove" ? "Removing…" : "Remove group", (cx) => this.act(cx, "remove", () => this.remove()), { size: "dialog" })))
        .when(making, (el) => el.child(button(t, "gd-create", this.busy === "create" ? "Making…" : "Make group", (cx) => this.act(cx, "create", () => this.create()), { size: "dialog", kind: "primary", disabled: !typed || Boolean(groupNameError(typed)) || Boolean(this.nameWrong()) }))));
  }
}
