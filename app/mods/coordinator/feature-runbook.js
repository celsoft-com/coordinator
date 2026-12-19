// Runbook, its UI side: the Slot view's Runbook section (its data side is shared/feature-runbook.js). With none, or
// one done, a Start button per Template; otherwise its Steps in order, each Section and Lanes labelled, the Step its
// agent is on selected, each unfinished Step with Done and each unstarted one with Skip, the header's Approve while
// it's held and Hold otherwise, and the Overrides its Templates' edits set aside. A Step waiting for the user has
// Approve in place of Done, and is posted as a notice.

import { h_flex } from "gpui-base";
import { hubState } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { button } from "./ui-controls.js";
import { panelSection, panelRow, label } from "./ui.js";
import { resolve, next } from "./shared/runbook.js";
import { libraryOf } from "./shared/feature-templates.js";

const STATE = { running: "now", done: "done", skipped: "skipped" };
const FINISHED = ["done", "skipped"];
const idOf = (address) => `slot-step-${address.split("/").join("-")}`;

class RunbookSection {
  constructor(host) {
    this.host = host;
  }

  ask(cx, slot, change) {
    cx.spawn(async (cx) => {
      await changeFeature("runbook", slot, change).catch((e) => this.host.fail(e));
      cx.notify();
    });
  }

  // Every Template the slot can start from, the user's then Coordinator's.
  starts(t, slot) {
    const templates = hubState()?.hubPlugins?.hub?.plugins?.templates ?? {};
    const names = [...new Set([...Object.keys(templates.yours ?? {}), ...Object.keys(templates.shipped ?? {})])];
    return h_flex().id("slot-runbook-start").gap(6).flex_wrap().pt(4)
      .children(names.map((name) => button(t, `slot-runbook-start-${name}`, `Start ${name}`, (cx) => this.ask(cx, slot, { use: name }), { kind: "quiet", tooltip: `Start this slot's Runbook from the Template ${name}` })));
  }

  // A resolved Runbook's items in order, each Section and Lanes a label before what it holds.
  rows(t, slot, items) {
    return items.flatMap((x) => {
      if (x.kind === "section") return [label(t, `${x.address}: ${x.template}`), ...this.rows(t, slot, x.items)];
      if (x.kind === "lanes") return [label(t, `${x.address}: side by side`), ...this.rows(t, slot, x.lanes)];
      const open = !FINISHED.includes(x.state);
      const yours = x.kind === "wait" && x.with?.for === "user";
      return [panelRow(t, idOf(x.address), {
        name: x.address,
        detail: [STATE[x.state], x.text].filter(Boolean).join(" · "),
        selected: x.state === "running",
        right: [
          open ? button(t, `${idOf(x.address)}-done`, yours ? "Approve" : "Done", (cx) => this.ask(cx, slot, { close: x.address }), { kind: yours && x.state === "running" ? "primary" : "quiet", tooltip: yours ? "Approve, so the Runbook goes on" : "Mark this Step done" }) : null,
          open && x.state !== "running" ? button(t, `${idOf(x.address)}-skip`, "Skip", (cx) => this.ask(cx, slot, { skip: x.address }), { kind: "quiet", tooltip: "Skip this Step" }) : null,
        ],
      })];
    });
  }

  render(t, { name, data }) {
    if (!data?.template) return [panelSection(t, "Runbook"), this.starts(t, name)];
    let tree;
    try {
      tree = resolve(data, libraryOf(hubState()));
    } catch (e) {
      return [panelSection(t, "Runbook"), panelRow(t, "slot-runbook-failed", { name: data.template, detail: e.message })];
    }
    const done = next(tree).done;
    const header = done ? null
      : data.held ? button(t, "slot-runbook-release", "Approve", (cx) => this.ask(cx, name, { release: true }), { kind: "primary", tooltip: "Approve this Runbook, so its Steps start" })
      : button(t, "slot-runbook-hold", "Hold", (cx) => this.ask(cx, name, { hold: true }), { kind: "quiet", tooltip: "Hold this Runbook: nothing more starts until you approve it" });
    return [
      panelSection(t, `Runbook: ${data.template}${done ? ", done" : data.held ? ", waiting for your approval" : ""}`, header),
      ...this.rows(t, name, tree.items),
      ...(tree.orphans.length ? [label(t, "Set aside: their Step or place is gone"), ...tree.orphans.map((o, i) => panelRow(t, `slot-runbook-orphan-${i}`, { name: o.section || o.template || "top", detail: JSON.stringify(o.op) }))] : []),
      done ? this.starts(t, name) : null,
    ].filter(Boolean);
  }
}

// A notice for each Step that waits for the user, once per time it began.
function notices(state) {
  const lib = libraryOf(state);
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!runbook?.template) return [];
    try {
      return next(resolve(runbook, lib)).running
        .filter((x) => x.kind === "wait" && x.with?.for === "user")
        .map((x) => ({ key: `runbook-wait:${slot}:${x.address}:${x.at}`, title: `${slot} waits for you`, body: `${x.text} Approve it in its Slot view's Runbook.` }));
    } catch {
      return [];
    }
  });
}

export default { name: "runbook", slotSection: RunbookSection, notices };
