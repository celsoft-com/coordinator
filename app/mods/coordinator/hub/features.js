// The Features' hub sides (CLAUDE.md, Features as plugins; shared/features.js has their data, features.js their UI):
// each a `hub/feature-<name>.js` module whose default export declares the actions only the hub runs for it, each in a
// process of its own unless it declares `quick`: { name, on?, actions: { <action>: { writers, quick?, run(key, input, { change, send }) } } }, `on` the records
// it runs for as a Feature's data says them ("slots", the default, or "groups"), `writers` as a Feature's data says
// them (a group's own agent being its lead), `run` given the record's key (the slot, or the group's id), its input
// (JSON), `change(feature, change, at?)`, which changes a Feature's data on that record (or the one `at` names) as `--change`
// does (told as that Feature says), `changes([{ feature, change, at? }])`, several on records of their own made together
// or none, `bus(slot, type, body, issue)`, a bus type run as that slot (for the slot's issue, unless one is given), `send(to, message)`, a message from whoever runs it, `message(to, text)`, one sent as `coord send` sends it
// (a slot with no agent started or resumed for it, answering { m, wake }), `tell(to, message)`, the same from the
// coordinator itself, whoever runs it, and `by`, the agent's slot running it (null for
// the user), and answering what it did (JSON). Run by `coord feature <name> <slot | group> --action <action>`, its
// input on stdin. Optionally `bus`, a bus type (or a list of them) for agents running one of its actions for their own slot (or their
// group, `on: "groups"`): `{ type, action, about, short, body, required }`, the body its input (bus.js). Optionally
// `watchAgents()`, made once per hub server, giving a function called after each read of the slots' agents (every 10
// seconds, and soon after herdr-core reports a change) with { state, deliver(address, text, { only, sent, failed }),
// change(change), tell(message), now }: State as it is (its `agents` just read), the hub's delivery into a terminal (hc
// send, never waiting; `only` a status it must still have, `sent` and `failed` called once it's typed in or refused), a
// change to its Feature's data on the hub's record (one kept `on: "hub"`), and a message to the user. It keeps its own memory
// and runs quick, in the server, writing nothing unless it must.
// Optionally `changed(key, change, before, after, { state, by, change, send, message, tell })`, run on the hub after its
// Feature's data on a record changed by `coord feature --change` (or an action's change): what follows from it on other
// records (`change`, as an action's, as whoever changed it) and what to tell whom, sent with `send(to, message, { step })`
// (from the user when the user changed it; `step`, the Work Step it hands over, for which a slot with no agent is
// started, and `given`, the Steps it tells of), or with `message(to, text)`, which starts a slot's agent when none runs,
// as an action's does, or with `tell(to, message)`, from Coordinator itself, State as it is after. A hub side whose
// `changed` reaches machines declares `slow: true`, so the API runs its Feature's `--change` in a process of its own,
// never in the server.
// Optionally `answered(key, { state, by })`, run once `by` (an agent's slot, or null for the user) was answered with its
// Feature's data, read or changed, from the State that answer was made from. Run by Node on the hub, never loaded by
// the mod.

import feedback from "./feature-feedback.js";
import planFeedback from "./feature-plan-feedback.js";
import followers from "./feature-followers.js";
import scripts from "./feature-scripts.js";
import scriptRemoval from "./feature-script-removal.js";
import wake from "./feature-wake.js";
import tenets from "./feature-tenets.js";
import runbook from "./feature-runbook.js";
import repoRunbooks from "./feature-repo-runbooks.js";
import rest from "./feature-rest.js";
import prUpdate from "./feature-pr-update.js";
import prReady from "./feature-pr-ready.js";
import led from "./feature-led.js";
import limit from "./feature-limit.js";

export const HUB_FEATURES = [feedback, planFeedback, followers, scripts, scriptRemoval, wake, rest, tenets, runbook, repoRunbooks, prUpdate, prReady, led, limit];

const hubFeatureOf = (name) => HUB_FEATURES.find((f) => f.name === name) ?? null;

// The hub side's hook on its data changing, or null.
export const changedOf = (name) => hubFeatureOf(name)?.changed ?? null;

// The hub side's hook on its data given in an answer, or null.
export const answeredOf = (name) => hubFeatureOf(name)?.answered ?? null;

// Whether its Feature's `--change` runs in a process of its own.
export const slowOf = (name) => Boolean(hubFeatureOf(name)?.slow);

// Whether an action is answered inside the hub's server, as its quick commands are (one declaring `quick`: light work
// on the hub's own files and its delivery, never a machine, Claude or a wait).
export const quickOf = (name, action) => Boolean(actionOf(name, action)?.quick);

export const actionOf = (name, action) => hubFeatureOf(name)?.actions?.[action] ?? null;

// The records a hub side's actions run for, or one action's when it names its own (`on`).
export const recordsOfHub = (name, action = null) => actionOf(name, action)?.on ?? hubFeatureOf(name)?.on ?? "slots";
