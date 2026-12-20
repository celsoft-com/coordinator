// Coordinator's Settings, drawn and behaving as Herdr's own: sections on the left,
// every change written at once (no Save), Esc closes. Data and saving are store.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { fieldState } from "./drafts.js";
import { machines, closeOverlay, props, settings as appSettings } from "herdr";
import { settings, hubOf, load, writeLocal, publish, applyPanels, hub as chosenHub } from "./store.js";
import { syncer, syncStatus, ownVersion } from "./sync.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { githubStatus, startSignIn, signOut, missingSays, DEVICE } from "./github.js";
import { writeHubSettings } from "./hub.js";
import { switchHub, shutDownHub } from "./bootstrap.js";
import { machineLabel, machineKey, openLink, sameMachine } from "./machine.js";
import { machinesStatus, upkeep, tellModSync, selfOf } from "./upkeep.js";
import { whatsTied, hasWork, removeMachine, worktreeLines } from "./removal.js";
import { setGithubOrg } from "./hub-repos.js";
import { githubOf, codeLine } from "./shared/derive.js";
import { REST_AFTER, WAKE_LIMIT } from "./shared/feature-rest.js";
import { saveProfile, deleteProfile, TEMPLATE } from "./hub-profiles.js";
import { hubState, follow } from "./hub-state.js";
import { pairBrowser } from "./hub-issues.js";
import { ProfileForm } from "./profile-form.js";
import { SkillsSettings } from "./skills-view.js";
import { words, button, link, field, toggle, segmented, surface } from "./ui-controls.js";
import { dialogFrame, listRow, sectionHeading, about, settingRow, progress, navItem, note, decision, warning } from "./ui.js";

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
    this.signIn = githubStatus().signIn;
    follow(cx, () => this.onState(cx));
    this.handle = cx.focus_handle();
    this.section = SECTIONS.some((x) => x.id === props()?.section) ? props().section : "hub";
    this.busy = {}; // by row id: what it's doing
    this.notes = {}; // by row id: { ok, message }
    this.devs = {}; // by hub: its development folder input
    this.limits = {}; // by setting and hub: its input (rest_after, wake_limit)
    this.focused = null;
    this.folder = this.input(settings().sync.folder, "~/path/to/app/mods", "sync", (cx) => this.saveSync(cx));
    // Inputs can't be made while drawing: one per machine now, and for a machine added later, when it's switched on.
    for (const m of machines()) this.dev(m.name ?? null);
    for (const m of machines()) this.restLimits(m.name ?? null);
    this.skillsView = new SkillsSettings(cx);
    if (this.section === "profiles") this.readProfiles(cx, (chosenHub()?.online ? chosenHub().machine : null));
    if (this.section === "hub") this.probe(cx);
    // This app's own mod's version.json, which the code the hub and each machine run is shown against.
    this.mine = null;
    cx.spawn(async (cx) => {
      this.mine = await ownVersion();
      cx.notify();
    });
    this.handle.focus();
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

  // State changed: a GitHub sign-in this dialog saw waiting said done or failed, and Skills' groups read again.
  onState(cx) {
    const signIn = githubStatus().signIn;
    if (this.signIn?.state === "waiting" && signIn?.state === "done") this.notes.github = { ok: true, message: signIn.for ? `${signIn.for} has every scope it needs now; every machine gets its new token.` : `Signed in${signIn.login ? ` as ${signIn.login}` : ""}.` };
    if (this.signIn?.state === "waiting" && signIn?.state === "failed") this.notes.github = { ok: false, message: signIn.error ?? "GitHub's sign-in didn't finish." };
    this.signIn = signIn;
    if (this.section === "skills") this.skillsView.onState(cx);
  }

  // The user's profiles and the hub's repos, from this copy's State (null before it has State).
  get profileList() {
    const kept = hubState()?.profiles;
    return kept ? Object.keys(kept).sort().map((name) => ({ name, from: "yours", ...kept[name] })) : null;
  }
  get repos() {
    return hubState()?.repos ?? null;
  }


  close() {
    closeOverlay(this.overlay);
  }

  // A text field that saves when it loses focus or on Enter.
  input(value, placeholder, id, save, name = id) {
    const state = fieldState(name, InputState, { value: value ?? "", placeholder });
    state.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; save(cx); cx.notify(); });
    state.on("submit", (_e, cx) => save(cx));
    return state;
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
    const raw = this.limits[`${name}-${machine ?? ""}`]?.value().trim() ?? "";
    // What isn't a whole number is sent as typed, for the hub to refuse saying why.
    const value = raw === "" ? dflt : /^\d+$/.test(raw) ? Number(raw) : raw;
    if (!hubOf(machine) || value === (hubState()?.hub?.[name] ?? dflt)) return;
    this.act(cx, `hub-${machine ?? ""}`, "Saving…", async () => {
      await writeHubSettings({ [name]: value });
      await load();
    }, "Saved.");
  }

  // Runs one change, showing it as busy on its row and any refusal under it.
  act(cx, id, label, work, done) {
    if (this.busy[id]) return;
    this.busy[id] = label;
    delete this.notes[id];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await work(cx);
        const message = typeof done === "function" ? done(r) : done;
        if (message) this.notes[id] = { ok: true, message };
      } catch (e) {
        this.notes[id] = { ok: false, message: String(e?.message ?? e) };
      }
      delete this.busy[id];
      cx.notify();
    });
  }

  async saveLocal(change) {
    const next = { ...settings(), ...change };
    await writeLocal(next);
    publish(next);
    applyPanels(next);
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
      await this.saveLocal({ hub: machineKey(machine) });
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

  saveDev(machine, cx) {
    const development = this.devs[machine ?? ""]?.value().trim() || "~/Development";
    if (!hubOf(machine) || development === hubOf(machine).development) return;
    this.act(cx, `hub-${machine ?? ""}`, "Saving…", async () => {
      await writeHubSettings({ development });
      await load();
    }, "Saved.");
  }

  saveSync(cx) {
    const sync = { ...settings().sync, folder: this.folder.value().trim() };
    if (JSON.stringify(sync) === JSON.stringify(settings().sync)) return;
    this.act(cx, "sync", "Saving…", async () => {
      await this.saveLocal({ sync });
      if (chosenHub()) await tellModSync();
    }, sync.machine && sync.folder ? "Syncing from there." : null);
  }

  // Pieces, as Herdr's settings draws them --------------------------------

  // Hubs ------------------------------------------------------------------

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
        .child(settingRow(t, "Throttle", "When memory runs short on a machine: hold new starts and close idle agents; when it nearly runs out, ask working ones to stop. All come back once it's clear.",
          toggle(t, `st-throttle-${id}`, hub.throttle !== false, (_e, cx) => this.act(cx, "hub", "Saving…", async () => {
            await writeHubSettings({ throttle: hub.throttle === false });
            await load();
          }))))
        .child(settingRow(t, "Rest after", "Minutes an agent may rest before it's asked for its handoff and shut down, while its prompt cache is still warm; its next start is fresh, from that handoff. 0 never rests one.",
          this.limit(t, machine, "rest_after")))
        .child(settingRow(t, "Wake-up limit", "Wake-ups in a row with nothing new between them before the next one rests the agent instead. 0 sets no limit.",
          this.limit(t, machine, "wake_limit")))
        .child(settingRow(t, "GitHub", ghMissing ? "gh isn't installed there yet: Set up says how." : this.ghLine(),
          link(t, `st-gh-${id}`, "GitHub settings", (_e, cx) => { this.section = "github"; cx.notify(); })))
        // Plans and documents are pages on the hub, read in a browser paired once with a code typed there.
        .child(settingRow(t, "Browser", "Pair your browser once to read plans and documents on the hub: its page asks, and a notification offers a code.",
          button(t, `st-pair-${id}`, "Pair a browser", (cx) => this.act(cx, "pair", "Opening…", () => pairBrowser())))));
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
    const ready = (m) => ["Ready.", codeLine(hubState()?.stats?.[nameOf(m)]?.code, this.mine)].filter(Boolean).join(" ");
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
      .when(Boolean(progress(t, this.busy.machines, this.notes.machines)), (el) => el.child(div().pt(8).child(progress(t, this.busy.machines, this.notes.machines))));
  }

  hubSection(t) {
    const hub = chosenHub();
    const choices = machines().filter((m) => m.layout === "ready" || (hub && sameMachine(m.name ?? null, hub.machine))).map((m) => [machineKey(m.name ?? null), machineLabel(m.name ?? null)]);
    const note = progress(t, this.busy.hub, this.notes.hub);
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
      .when(Boolean(note), (el) => el.child(div().pt(8).child(note)))
      .when(Boolean(this.runningHubs(t)), (el) => el.child(this.runningHubs(t)))
      .when(Boolean(hub), (el) => el.child(this.hubSettings(t, hub)).child(this.machinesUnder(t, hub)));
  }

  // Repos ----------------------------------------------------------------

  // Who acts for each org on the hub, and gh's accounts there, as the hub's State has them.
  get orgInfo() {
    return hubState() ? githubOf(hubState()) : null;
  }

  // An org opened to who acts for it: gh's account, the commit name and email; fields made now, never while drawing.
  pickOrg(cx, org) {
    if (this.openOrg?.org === org) {
      this.openOrg = null;
      return cx.notify();
    }
    const o = this.orgInfo?.orgs?.[org] ?? {};
    this.openOrg = { org, login: o.login ?? null, name: this.input(o.name ?? "", "Your Name", "org-name", () => {}, `org-name:${org}`), email: this.input(o.email ?? "", "you@example.com", "org-email", () => {}, `org-email:${org}`) };
    cx.notify();
  }

  saveOrg(cx) {
    const o = this.openOrg;
    this.act(cx, "github", "Saving…", async () => {
      await setGithubOrg(o.org, { login: o.login, name: o.name.value().trim(), email: o.email.value().trim() });
      this.openOrg = null;
    }, `${o.org}'s repos act as ${o.login ?? "gh's active account"} from now on.`);
  }

  orgDetail(t, o) {
    const accounts = this.orgInfo?.accounts ?? [];
    const row = (title, control) => h_flex().gap(12).items_center()
      .child(words(t, title, { width: 130, fixed: true, size: "body" }))
      .child(control);
    return v_flex().pl(17).pb(12).gap(8)
      .child(row("Account", accounts.length ? segmented(t, "st-org-login", accounts.map((a) => [a, a]), o.login, (v, cx) => { o.login = v; cx.notify(); }) : words(t, "gh has no account there yet: sign in in Settings, GitHub.", { size: "small", tone: "dim" })))
      .child(row("Commit name", field(t, Input.new(o.name), this.focused === "org-name").flex_1()))
      .child(row("Commit email", field(t, Input.new(o.email), this.focused === "org-email").flex_1()))
      .child(h_flex().pl(142).child(button(t, "st-org-save", "Save", (cx) => this.saveOrg(cx), { kind: "primary" })));
  }

  // Who acts for each org: learned from its repos, or the user's choice; one opened to change it.
  orgs(t) {
    const orgs = Object.entries(this.orgInfo?.orgs ?? {});
    if (!orgs.length) return null;
    return v_flex().w_full().pt(18)
      .child(sectionHeading(t, "GitHub by org"))
      .children(orgs.map(([org, o]) => surface(v_flex(), t, "line")
        .child(listRow(t, `st-org-${org}`, { icon: "mods/workspace-chrome/branch.svg", name: org, detail: [o.login ?? "gh's active account", o.email, o.from === "yours" ? "yours" : "from its repos"].filter(Boolean).join(" · "), selected: this.openOrg?.org === org, onClick: (cx) => this.pickOrg(cx, org) }))
        .when(this.openOrg?.org === org, (el) => el.child(this.orgDetail(t, this.openOrg)))));
  }

  // Profiles -------------------------------------------------------------

  readProfiles(cx, machine) {
    this.profilesHub = machine;
    this.openProfile = null;
    cx.notify();
  }

  // A profile opened in an editor (made now, never while drawing); a new one starts from the template.
  pickProfile(cx, p) {
    if (p && this.openProfile?.name === p.name) {
      this.openProfile = null;
      return cx.notify();
    }
    const { name, from, ...body } = p ?? { name: "", ...TEMPLATE };
    this.openProfile = { name, isNew: !p, form: new ProfileForm(body, this.skillsView.groups(), undefined, { repos: this.repos ?? [], scope: `profile:${name}` }) };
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

  skillsSection(t) {
    return v_flex().w_full().child(sectionHeading(t, "Skills")).child(this.skillsView.render(t));
  }

  profiles(t) {
    const what = (p) => [p.on_for?.includes("*") ? "every repo" : (p.on_for ?? []).join(", ") || "no repo", Object.keys(p.skills ?? {}).length ? `skills from ${Object.keys(p.skills).length} group${Object.keys(p.skills).length > 1 ? "s" : ""}` : null, Object.keys(p.handlers ?? {}).length ? "handlers" : null, (p.actions ?? []).length ? `${p.actions.length} action${p.actions.length > 1 ? "s" : ""}` : null, (p.reminders ?? []).length ? "reminders" : null].filter(Boolean).join(" · ");
    return v_flex().w_full()
      .child(sectionHeading(t, "Profiles"))
      .child(about(t, "What agents get: skills, their setup (model, permission mode, effort), what they're told at each event (agent_started, plan_approved, land_refused, pr_feedback, landed), actions that start work, and reminders every so many turns. Yours live on the hub; a team's live in its repo's .coordinator/profiles/. Agents started from now on get changes."))
      .children((this.profileList ?? []).map((p) => surface(v_flex(), t, "line")
        .child(listRow(t, `st-profile-${p.name}`, { icon: I("shield"), name: p.name, detail: what(p), selected: this.openProfile?.name === p.name, onClick: (cx) => this.pickProfile(cx, p) }))
        .when(this.openProfile?.name === p.name && !this.openProfile.isNew, (el) => el.child(this.profileEditor(t)))))
      .when(this.profileList?.length === 0, (el) => el.child(note(t, "No profiles of yours on this hub yet.")))
      .child(h_flex().pt(10).child(button(t, "st-profile-new", "New profile", (cx) => this.pickProfile(cx, null))))
      .when(Boolean(this.openProfile?.isNew), (el) => el.child(div().pt(8).child(this.profileEditor(t))))
      .when(Boolean(progress(t, this.busy.profiles, this.notes.profiles)), (el) => el.child(div().pt(8).child(progress(t, this.busy.profiles, this.notes.profiles))));
  }

  // GitHub ----------------------------------------------------------------

  // The hub's GitHub accounts, in a line.
  ghLine() {
    const g = githubStatus();
    if (!g?.accounts?.length) return "Not signed in yet: sign in in Settings, GitHub.";
    const lacking = g.accounts.filter((a) => a.missing.length);
    return `Signed in: ${g.accounts.map((a) => a.login).join(", ")}.${lacking.length ? ` ${lacking.map((a) => `${a.login} lacks ${a.missing.join(" and ")}`).join("; ")}: grant it in GitHub settings.` : ""}`;
  }

  github(t) {
    const g = githubStatus();
    const hub = chosenHub();
    const wait = g?.signIn?.state === "waiting" ? g.signIn.code : null;
    const accounts = g?.accounts ?? [];
    const start = (cx, login = null) => this.act(cx, "github", login ? `Starting GitHub's sign-in for ${login}…` : "Starting GitHub's sign-in…", async (cx) => {
      const r = await startSignIn(login);
      cx.write_to_clipboard(r.code);
      await openLink(r.url ?? DEVICE);
    });
    return v_flex().w_full()
      .child(sectionHeading(t, "GitHub"))
      .child(about(t, `Your GitHub accounts, kept by gh on the hub${hub ? `, ${machineLabel(hub.machine)}` : ""}, so agents can clone, push and open pull requests, each org's repos as the account GitHub by org picks. Coordinator never sees or keeps them.`))
      .when(Boolean(g?.error), (el) => el.child(div().pb(8).child(words(t, g.error, { tone: "blocked" }))))
      .when(Boolean(wait), (el) => el.child(surface(v_flex().w_full().mb(12).p(12).gap(8), t, "info")
        .child(words(t, g.signIn.for ? `Paste this code on GitHub's page, signed in there as ${g.signIn.for}, then approve:` : "Paste this code on GitHub's page, then approve:", { size: "body" }))
        .child(h_flex().gap(12).items_center()
          .child(words(t, wait ?? "", { mono: true, size: "display", weight: "bold" }))
          .child(button(t, "st-gh-copy", "Copy", (cx) => cx.write_to_clipboard(wait)))
          .child(button(t, "st-gh-open", "Open GitHub", () => openLink(DEVICE))))
        .child(words(t, "It's on your clipboard, and GitHub's page is open in your browser. This finishes by itself once you approve.", { size: "small", tone: "muted" }))))
      // Each account with its token's scopes; one lacking a scope Coordinator needs says what that stops, and Grant
      // signs it in again asking for them.
      .children(accounts.map((a) => v_flex().w_full()
        .child(listRow(t, `st-gh-acct-${a.login}`, {
          icon: "mods/coordinator/github.svg",
          name: a.login,
          detail: a.scopes ? a.scopes.join(", ") : "",
          right: h_flex().gap(12)
            .when(a.missing.length > 0, (el) => el.child(link(t, `st-gh-grant-${a.login}`, "Grant", (_e, cx) => start(cx, a.login))))
            .child(link(t, `st-gh-out-${a.login}`, "Sign out", (_e, cx) => this.act(cx, "github", `Signing out ${a.login}…`, () => signOut(a.login), `Signed out ${a.login}.`))),
        }))
        .when(a.missing.length > 0, (el) => el.child(div().px(10).pb(6).child(warning(t, missingSays(a.missing)))))))
      // Each machine agents run on, given these accounts by the hub.
      .when(accounts.length > 0, (el) => el.children(Object.entries(g?.machines ?? {}).map(([m, x]) => {
        const failed = Object.entries(x.accounts ?? {}).filter(([, a]) => a.state === "failed");
        return note(t, x.error ? `${m}: couldn't give it your accounts: ${x.error}` : failed.length ? `${m}: ${failed.map(([l, a]) => `${l} failed: ${a.error}`).join("; ")}` : `${m} has your accounts.`, x.error || failed.length ? "blocked" : "dim");
      })))
      .when(!hub?.online, (el) => el.child(note(t, hub ? "The hub is out of reach." : "No hub yet: pick one in Settings, Hub.")))
      .when(Boolean(hub?.online) && !accounts.length && !wait, (el) => el.child(note(t, "Not signed in yet.")))
      .when(Boolean(hub?.online), (el) => el.child(h_flex().pt(10).gap(8)
        .child(button(t, "st-gh-signin", accounts.length ? "Add another account" : "Sign in to GitHub", start, { kind: !accounts.length ? "primary" : "secondary" }))))
      .when(Boolean(progress(t, this.busy.github, this.notes.github)), (el) => el.child(div().pt(8).child(progress(t, this.busy.github, this.notes.github))))
      .when(Boolean(this.orgs(t)), (el) => el.child(this.orgs(t)));
  }

  // Sidebar ---------------------------------------------------------------

  sidebar(t) {
    const s = settings();
    const flip = (key) => (_e, cx) => this.act(cx, `side-${key}`, "Saving…", () => this.saveLocal({ [key]: !s[key] }));
    return v_flex().w_full()
      .child(sectionHeading(t, "Sidebar"))
      .child(settingRow(t, "Herdr's Spaces list", "Coordinator lists every slot's space; show Herdr's own list too.", toggle(t, "st-spaces", s.spaces, flip("spaces"))))
      .child(settingRow(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", toggle(t, "st-agents", s.agents, flip("agents"))));
  }

  // Mod sync --------------------------------------------------------------

  sync(t) {
    const s = settings();
    const others = machines().filter((m) => m.name);
    const pickMachine = (name) => (_e, cx) => this.act(cx, "sync", "Saving…", async () => {
      await this.saveLocal({ sync: { ...s.sync, machine: name } });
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
      .when(Boolean(chosenHub()), (el) => el.child(settingRow(t, "Hub", !chosenHub()?.online ? "Out of reach now." : codeLine(hubState()?.server?.code, this.mine) ?? "Not known yet.", null)))
      .child(h_flex().pt(8).gap(12).items_center()
        .child(button(t, "st-sync-now", "Sync now", (cx) => this.act(cx, "sync", "Syncing…", async () => {
          const was = syncStatus()?.at ?? null;
          const r = await syncer.tick(settings().sync);
          if (r?.error) throw new Error(r.error);
          return r?.at !== was;
        }, (pulled) => (pulled ? "Updated." : "Already current."))))
        .when(Boolean(st?.at), (el) => el.child(words(t, `Updated ${time(st.at)}`, { size: "small", tone: "dim" }))));
  }

  render(t) {
    const nav = surface(v_flex().flex_none().w(190).p(10).gap(2), t, "divider")
      .child(div().px(10).pt(6).pb(12).child(words(t, "Coordinator", { size: "title", weight: "bold" })))
      .children(SECTIONS.map((x) => {
        const on = x.id === this.section;
        return navItem(t, `st-s-${x.id}`, x.icon, x.title, on, (cx) => {
            this.section = x.id;
            if (x.id === "profiles" && this.profilesHub === undefined) this.readProfiles(cx, (chosenHub()?.online ? chosenHub().machine : null));
            // Read again each time it's shown, so what changed meanwhile (a machine switched off, a failure since
            // fixed) is never shown stale.
            if (x.id === "skills") this.skillsView.read(cx);
            if (x.id === "hub") this.probe(cx);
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
          .child(div().px(28).py(22).child(this.section === "hub" ? this.hubSection(t) : this.section === "github" ? this.github(t) : this.section === "skills" ? this.skillsSection(t) : this.section === "profiles" ? this.profiles(t) : this.section === "sidebar" ? this.sidebar(t) : this.sync(t))))
        .child(Scrollbar.vertical("co-st-body").mode("always").absolute().inset_0()));
  }
}
