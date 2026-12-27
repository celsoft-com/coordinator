// Settings, Hub: which machine is the hub (set up, moved or shut down behind a prompt), its own settings, and the
// machines agents run on, each switched on or off (what's on it decided first).

import { v_flex, h_flex, Input } from "gpui-base";
import { machines } from "herdr";
import { settings, hubOf, load, hub as chosenHub } from "./store.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { writeHubSettings } from "./hub.js";
import { switchHub, shutDownHub } from "./bootstrap.js";
import { machineLabel, machineKey, sameMachine } from "./machine.js";
import { machinesStatus, upkeep, selfOf } from "./upkeep.js";
import { whatsTied, hasWork, removeMachine, worktreeLines } from "./removal.js";
import { codeLine } from "./shared/derive.js";
import { REST_AFTER, WAKE_LIMIT } from "./shared/feature-rest.js";
import { hubState } from "./hub-state.js";
import { pairBrowser } from "./hub-issues.js";
import { SettingsSection, saveLocal } from "./settings-section.js";
import { ghLine } from "./settings-github-view.js";
import { words, button, link, field, toggle, segmented, surface } from "./ui-controls.js";
import { sectionHeading, about, settingRow, decision } from "./ui.js";

export class HubSettings extends SettingsSection {
  // mine(): this app's own mod's version.json (null until read); openGithub(cx): shows Settings, GitHub.
  constructor({ mine, openGithub }) {
    super();
    this.mine = mine;
    this.openGithub = openGithub;
    this.devs = {}; // by hub: its development folder input
    this.limits = {}; // by setting and hub: its input (rest_after, wake_limit)
    // Inputs can't be made while drawing: one per machine now, and for a machine added later, when it's switched on.
    for (const m of machines()) this.dev(m.name ?? null);
    for (const m of machines()) this.restLimits(m.name ?? null);
  }

  // As Settings, Hub is shown with no hub reached (none chosen, or out of reach), the machines probed for one again;
  // a hub reached now kept working.
  probe(cx) {
    if (chosenHub()?.online) return;
    cx.spawn(async (cx) => {
      await load().catch(() => null);
      if (chosenHub()?.online) await upkeep(chosenHub()).catch(() => null);
      cx.notify();
    });
  }

  dev(machine) {
    const k = machine ?? "";
    this.devs[k] ??= this.input(hubOf(machine)?.development ?? "~/Development", "~/Development", `dev-${k}`, (cx) => this.saveDev(machine, cx));
    return this.devs[k];
  }

  // The hub's rest_after and wake_limit as its State has them, each a whole number (0 turns it off), saved as it loses
  // focus or on Enter.
  restLimits(machine) {
    for (const [name, dflt] of [["rest_after", REST_AFTER], ["wake_limit", WAKE_LIMIT]]) {
      const k = `${name}-${machine ?? ""}`;
      this.limits[k] ??= this.input(String(hubState()?.hub?.[name] ?? dflt), String(dflt), k, (cx) => this.saveLimit(machine, name, dflt, cx));
    }
  }

  saveLimit(machine, name, dflt, cx) {
    const id = `${name}-${machine ?? ""}`;
    const raw = this.limits[id]?.value().trim() ?? "";
    // What isn't a whole number is sent as typed, for the hub to refuse saying why.
    const value = raw === "" ? dflt : /^\d+$/.test(raw) ? Number(raw) : raw;
    if (!hubOf(machine)) return;
    // Put back to what the hub has: nothing to save, and a refusal said before is over.
    if (value === (hubState()?.hub?.[name] ?? dflt)) return this.settled(cx, id);
    this.act(cx, id, "Saving…", async () => {
      await writeHubSettings({ [name]: value });
      await load();
    }, "Saved.");
  }

  // A machine picked as the hub: nothing changes until the prompt below the choice is answered.
  pickHub(machine, cx) {
    const hub = chosenHub();
    this.pending = hub && sameMachine(hub.machine, machine) ? null : { machine };
    if (this.pending) this.dev(machine);
    if (this.pending) this.restLimits(machine);
    cx.notify();
  }

  // The picked machine made the hub (a hub it was before comes back whole); the old one shut down, or left running.
  setUpHub(cx, machine, { shutDown = false } = {}) {
    const was = chosenHub();
    this.act(cx, "hub", "Setting up the hub…", async () => {
      const kept = await switchHub(machine, true);
      if (was && shutDown) await shutDownHub(was.machine);
      await saveLocal({ hub: machineKey(machine) });
      await load();
      if (!kept) await writeHubSettings({ development: this.dev(machine).value().trim() || "~/Development" });
      this.pending = null;
      this.changingHub = false;
    }, `${machineLabel(machine)} is the hub.${was ? shutDown ? ` ${machineLabel(was.machine)} is shut down; its issues and settings are kept there.` : ` ${machineLabel(was.machine)} is still running a hub.` : ""}`);
  }

  // The prompt for a machine picked as the hub: set it up, and say what becomes of the one before.
  hubPrompt(t, machine) {
    const was = chosenHub();
    const back = settings().running.some((m) => sameMachine(m, machine));
    const key = machineKey(machine);
    const cancel = button(t, "st-hub-cancel", "Cancel", (cx) => { this.pending = null; cx.notify(); });
    return surface(v_flex().w_full().gap(10).mt(10).p(14), t, "card")
      .child(words(t, was ? `Move the hub to ${machineLabel(machine)}?` : `Set up ${machineLabel(machine)} as the hub?`, { size: "heading" }))
      .child(words(t, back
        ? `It's running a hub already: its issues, plans and settings become Coordinator's.`
        : `It keeps your issues, plans, settings and logins, and runs every agent. It starts empty, or as it was if it was a hub before.`, { tone: "dim" }))
      .when(!back && Boolean(this.devs[key]), (el) => el.child(h_flex().gap(12).items_center()
        .child(words(t, "Development folder", { width: 130, fixed: true, size: "body" }))
        .child(field(t, Input.new(this.devs[key]), this.focused === `dev-${key}`).flex_1())))
      .when(Boolean(was), (el) => el.child(words(t, 
        `${machineLabel(was.machine)} is the hub now. Shut it down to keep one hub: its server stops and its issues and settings are kept there, switched off. Left running, it carries on apart from Coordinator.`, { tone: "dim" })))
      .child(h_flex().gap(8).pt(4)
        .when(!was, (el) => el.child(button(t, "st-hub-setup", "Set up", (cx) => this.setUpHub(cx, machine), { kind: "primary" })))
        .when(Boolean(was), (el) => el
          .child(button(t, "st-hub-move", `Shut down ${machineLabel(was?.machine)}`, (cx) => this.setUpHub(cx, machine, { shutDown: true }), { kind: "primary" }))
          .child(button(t, "st-hub-leave", "Leave it running", (cx) => this.setUpHub(cx, machine))))
        .child(cancel));
  }

  // A machine switched off: what's on it read first; with nothing to decide it goes at once, else the prompt below
  // its row asks (refused while agents run there).
  switchOff(cx, hub, machine, self) {
    this.act(cx, "machines", `Looking at what's on ${machine}…`, async () => {
      const found = await whatsTied({ machine });
      if (found.live.length) throw new Error(`${machine} still has agents running: ${found.live.join(", ")}. Stop them first.`);
      if (!hasWork(found)) return this.finishRemoval(hub, machine, found, { self });
      this.removal = { machine, self, found };
    });
  }

  async finishRemoval(hub, machine, found, { self, remove = false }) {
    await removeMachine(machine, found, { self, remove });
    this.removal = null;
    await load();
  }

  // What switching a machine off would leave or remove, decided here: its worktrees removed or left there.
  removalPrompt(t, hub) {
    const { machine, self, found } = this.removal;
    const reachable = !found.unreachable.length;
    const go = (remove) => (cx) => this.act(cx, "machines", remove ? "Removing its worktrees…" : "Switching it off…", () => this.finishRemoval(hub, machine, found, { self, remove }));
    const cancel = button(t, "st-off-cancel", "Cancel", (cx) => { this.removal = null; cx.notify(); });
    return decision(t, "st-off", {
      title: `Switch ${machine} off?`,
      lines: worktreeLines(found),
      about: reachable
        ? `Remove these worktrees (uncommitted files are lost; each branch stays in its repo on ${machine}), or leave them there. Either way its slots will be on no machine, to start on another.`
        : `${machine} is out of reach, so what's on it can't be read: its worktrees stay there as they are. Its slots will be on no machine, to start on another.`,
      buttons: reachable
        ? [button(t, "st-off-remove", "Remove worktrees", go(true), { kind: "primary" }), button(t, "st-off-leave", "Leave them there", go(false)), cancel]
        : [button(t, "st-off-go", "Switch off", go(false), { kind: "primary" }), cancel],
    });
  }

  // Machines still running a hub that isn't the chosen one, each with Shut down.
  runningHubs(t) {
    const running = settings().running;
    if (!running.length) return null;
    return v_flex().w_full().pt(6)
      .children(running.map((m) => settingRow(t, machineLabel(m), "Still running a hub, apart from Coordinator.",
        button(t, `st-hub-down-${machineKey(m)}`, "Shut down", (cx) => this.act(cx, "hub", "Shutting it down…", async () => {
          await shutDownHub(m);
          await load();
        }, `${machineLabel(m)} is shut down; its issues and settings are kept there.`)))));
  }

  // A refusal on row `id` taken away.
  settled(cx, id) {
    if (this.busy[id] || !this.notes[id] || this.notes[id].ok) return;
    delete this.notes[id];
    cx.notify();
  }

  saveDev(machine, cx) {
    const development = this.devs[machine ?? ""]?.value().trim() || "~/Development";
    const id = `dev-${machine ?? ""}`;
    if (!hubOf(machine)) return;
    if (development === hubOf(machine).development) return this.settled(cx, id);
    this.act(cx, id, "Saving…", async () => {
      await writeHubSettings({ development });
      await load();
    }, "Saved.");
  }

  // The hub's own settings: how it is, its development folder, throttle and GitHub.
  hubSettings(t, hub) {
    const machine = hub.machine;
    const id = `hub-${machineKey(machine)}`;
    const c = checksOf(machine);
    const errors = (c?.problems ?? []).filter((p) => p.level === "error");
    const gh = c?.problems?.find((p) => p.id === "gh");
    const ghMissing = gh && /installed/.test(gh.say);
    const state = !hub.online ? "Out of reach now." : !c ? "Checking…" : errors.length ? "Needs setup." : "Ready.";
    return v_flex().w_full()
      .child(settingRow(t, "Status", state, hub.online && errors.length ? button(t, `st-setup-${id}`, "Set up", () => openCheck(machine)) : null))
      .when(hub.online, (el) => el
        .child(settingRow(t, "Development folder", "Its repos are cloned into repos/<org>/<repo> there, as they're needed.",
          this.devs[machineKey(machine)] ? field(t, Input.new(this.devs[machineKey(machine)]), this.focused === `dev-${machineKey(machine)}`).w(240) : null))
        .when(...this.ended(t, `dev-${machine ?? ""}`))
        .child(settingRow(t, "Throttle", "When memory runs short on a machine: hold new starts and close idle agents; when it nearly runs out, ask working ones to stop. All come back once it's clear.",
          toggle(t, `st-throttle-${id}`, hub.throttle !== false, (_e, cx) => this.act(cx, "hub", "Saving…", async () => {
            await writeHubSettings({ throttle: hub.throttle === false });
            await load();
          }))))
        .child(settingRow(t, "Rest after", "Minutes an agent may rest before it's asked for its handoff and shut down, while its prompt cache is still warm; its next start is fresh, from that handoff. 0 never rests one.",
          this.limit(t, machine, "rest_after")))
        .when(...this.ended(t, `rest_after-${machine ?? ""}`))
        .child(settingRow(t, "Wake-up limit", "Wake-ups in a row with nothing new between them before the next one rests the agent instead. 0 sets no limit.",
          this.limit(t, machine, "wake_limit")))
        .when(...this.ended(t, `wake_limit-${machine ?? ""}`))
        .child(settingRow(t, "GitHub", ghMissing ? "gh isn't installed there yet: Set up says how." : ghLine(),
          link(t, `st-gh-${id}`, "GitHub settings", (_e, cx) => this.openGithub(cx))))
        // Plans and documents are pages on the hub, read in a browser paired once with a code typed there.
        .child(settingRow(t, "Browser", "Pair your browser once to read plans and documents on the hub: its page asks, and a notification offers a code.",
          button(t, `st-pair-${id}`, "Pair a browser", (cx) => this.act(cx, "pair", "Opening…", () => pairBrowser()))))
        .when(...this.ended(t, "pair")));
  }

  limit(t, machine, name) {
    const k = `${name}-${machine ?? ""}`;
    return this.limits[k] ? field(t, Input.new(this.limits[k]), this.focused === k).w(80) : null;
  }

  // The machines agents run on: every machine in the user's Herdr, the hub's own computer among them like any
  // other (being the hub has nothing to do with running agents), each switched on or off. This computer, localhost,
  // is always listed, but runs agents only while it's the hub: no other machine is ever given a way into it.
  machinesUnder(t, hub) {
    const here = !hub.machine;
    const all = machines();
    const self = (m) => sameMachine(m.name ?? null, hub.machine);
    // Its name in the hub's State: Herdr's, or this computer's as the hub has it (none until it's the hub).
    const nameOf = (m) => m.name ?? (here ? hubState()?.hub?.self ?? null : null);
    const on = new Set(hub.machines ?? []);
    const st = machinesStatus()?.machines ?? {};
    const ready = (m) => ["Ready.", codeLine(hubState()?.stats?.[nameOf(m)]?.code, this.mine())].filter(Boolean).join(" ");
    const line = (m) => {
      if (!m.name && !here) return "Runs agents only while it's the hub.";
      if (!on.has(nameOf(m))) return "Not used.";
      if (self(m)) return ready(m);
      if (m.layout !== "ready") return "Out of reach now.";
      const v = st[m.name];
      return !v ? "Getting ready…" : v.error ? v.error : ready(m);
    };
    const flip = (m) => (_e, cx) => {
      const name = nameOf(m);
      if (on.has(name)) return this.switchOff(cx, hub, name, self(m));
      this.act(cx, "machines", "Getting it ready…", async () => {
        const me = await selfOf(hub);
        await writeHubSettings({ machines: [...on, self(m) ? me : name], self: me });
        await load();
        await upkeep(hubOf(hub.machine));
      });
    };
    return v_flex().w_full().pt(18)
      .child(sectionHeading(t, "Machines"))
      .child(about(t, "Where agents run, each switched on here: Coordinator's agent server is installed there and kept current. Machines come from Herdr's Settings, Machines."))
      .children(all.map((m) => v_flex().w_full()
        .child(settingRow(t, machineLabel(m.name ?? null), line(m), toggle(t, `st-m-${machineLabel(m.name ?? null)}`, Boolean(nameOf(m)) && on.has(nameOf(m)), flip(m), hub.online && !this.busy.machines && !this.removal && (Boolean(m.name) || here))))
        .when(this.removal?.machine === nameOf(m) && Boolean(this.removal?.found), (el) => el.child(this.removalPrompt(t, hub)))))
      .when(...this.ended(t, "machines"));
  }

  render(t) {
    const hub = chosenHub();
    const choices = machines().filter((m) => m.layout === "ready" || (hub && sameMachine(m.name ?? null, hub.machine))).map((m) => [machineKey(m.name ?? null), machineLabel(m.name ?? null)]);
    return v_flex().w_full()
      .child(sectionHeading(t, "Hub"))
      .child(about(t, "Coordinator's one central place: it keeps your issues, plans, settings and logins, and prepares the work on the machines agents run on."))
      // Which machine is the hub is a big decision: with one chosen, the choice is shown only after Change hub.
      .child(hub && !this.changingHub
        ? settingRow(t, "Hub", machineLabel(hub.machine), link(t, "st-hub-change", "Change hub", (_e, cx) => { this.changingHub = true; cx.notify(); }))
        : settingRow(t, "Hub", hub ? "Pick the machine to move the hub to." : "None yet: pick the machine that keeps everything.",
          h_flex().gap(12).items_center()
            .child(segmented(t, "st-hub", choices, this.pending ? machineKey(this.pending.machine) : hub ? machineKey(hub.machine) : null, (key, cx) => this.pickHub(key || null, cx)))
            .when(Boolean(hub), (el) => el.child(link(t, "st-hub-keep", "Keep it", (_e, cx) => { this.changingHub = false; this.pending = null; cx.notify(); })))))
      .when(Boolean(this.pending), (el) => el.child(this.hubPrompt(t, this.pending?.machine ?? null)))
      .when(...this.ended(t, "hub"))
      .when(Boolean(this.runningHubs(t)), (el) => el.child(this.runningHubs(t)))
      .when(Boolean(hub), (el) => el.child(this.hubSettings(t, hub)).child(this.machinesUnder(t, hub)));
  }
}
