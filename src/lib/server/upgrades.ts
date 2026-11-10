/** Upgrade Steps: the ordered changes that take a coordinator's stored files from one format to the next. Each file records
 * its format; at start every step from the files' format to this code's runs once, in order, on copies, and the files are
 * written only once all pass. A file of a newer format than this code knows is refused, never loaded leniently. */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_VAR } from '../schemas/anchored';
import { CORE } from '../schemas/profiles';
import { LandScript } from '../schemas/repoSettings';
import { anchor, resolve, type Anchors } from './anchors';
import { attachedSkills, installedGroups, userSkills } from './userSkills';
import { BUS, FORMER_USER, USER } from './model';

/** The stored files as plain data: bus.json and config.toml, and the records a step takes out of bus.json for the Home's
 * record files. */
export interface Files {
	bus: Record<string, unknown>;
	config: Record<string, unknown>;
	records?: Record<string, unknown>;
}

export interface Step {
	/** The format the files are in once this step has run. */
	to: number;
	/** What it does, for the log. */
	what: string;
	run(files: Files, anchors: Anchors): void;
}

export class Unconverted extends Error {
	readonly refusal = true;
}

type Records = Record<string, Record<string, unknown>>;

const records = (value: unknown): Records => (value && typeof value === 'object' ? (value as Records) : {});

export const STEPS: Step[] = [
	{
		to: 1,
		what: 'refuse a bus from before tracks and slots',
		run({ bus }) {
			if (Object.values(records(bus.sessions)).some((s) => s && 'key' in s && !('track' in s)))
				throw new Unconverted('the bus names Sessions\' tracks "key", from before tracks and slots; convert it before serving it');
		}
	},
	{
		to: 2,
		what: 'drop Sessions the user started themselves, from before every Session was an agent',
		run({ bus }) {
			bus.sessions = Object.fromEntries(Object.entries(records(bus.sessions)).filter(([, s]) => !(s && s.kind === 'user')));
		}
	},
	{
		to: 3,
		what: "carry each repo's old landing into its settings",
		run({ bus }) {
			if (!bus.repos) return;
			bus.repos = Object.fromEntries(
				Object.entries(records(bus.repos)).map(([name, { landing, ...rest }]) =>
					[name, landing === undefined ? rest : { ...rest, settings: { landing, ...records(rest.settings) } }])
			);
		}
	},
	{
		to: 4,
		what: 'move the server settings out of bus.json into config.toml',
		run({ bus, config }) {
			// Remote Control's setting was removed before Homes; it has no place in config.toml.
			const { remote_control_for_sean: _, ...kept } = records(bus.settings);
			config.settings = { ...kept, ...records(config.settings) };
			delete bus.settings;
		}
	},
	{
		to: 5,
		what: 'store paths anchored, never absolute',
		run({ bus }, anchors) {
			for (const s of Object.values(records(bus.sessions))) if (typeof s.cwd === 'string') s.cwd = anchor(s.cwd, anchors);
			if (bus.repos) for (const r of Object.values(records(bus.repos))) if (typeof r.path === 'string') r.path = anchor(r.path, anchors);
		}
	},
	{
		to: 6,
		what: "keep loading the checkout's harness, which agents loaded before the Agent plugins setting",
		run({ config }, anchors) {
			const settings = records(config.settings) as Record<string, unknown>;
			if (anchors.root && !('agent_plugins' in settings) && existsSync(join(anchors.root, 'harness', '.claude-plugin', 'plugin.json')))
				config.settings = { ...settings, agent_plugins: `${ROOT_VAR}/harness` };
		}
	},
	{
		to: 7,
		what: "address the user as user, no longer user",
		run({ bus }) {
			const walk = (value: unknown): unknown =>
				value === FORMER_USER ? USER : Array.isArray(value) ? value.map(walk) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)])) : value;
			for (const key of Object.keys(bus)) bus[key] = walk(bus[key]);
		}
	},
	{
		to: 8,
		what: 'load User Skills from skills/ by kind: drop the harness from Agent plugins, and give an untouched core group the Default Skills',
		run({ bus, config }) {
			const settings = records(config.settings) as Record<string, unknown>;
			if (typeof settings.agent_plugins === 'string') {
				const kept = settings.agent_plugins.split(',').map((p) => p.trim()).filter((p) => p && p.replace(/\/+$/, '') !== `${ROOT_VAR}/harness`);
				config.settings = { ...settings, agent_plugins: kept.join(',') };
			}
			const core = records(records(bus.skills).skill_groups).core;
			if (core && JSON.stringify(core.skills) === JSON.stringify(OLD_CORE) && core.description === OLD_CORE_DESCRIPTION)
				Object.assign(core, { skills: CORE.skills, description: CORE.description });
		}
	},
	{
		to: 9,
		what: 'GitHub logins are kept on the bus: an older bus has none, so its first start imports them from the global setup',
		run() {
			// Nothing to change: no logins recorded loads as null, which the first start's import fills.
		}
	},
	{
		to: 10,
		what: "each repo's issues are grouped on the user's ask and the groups kept: an older bus has none until then",
		run() {
			// Nothing to change: no groupings recorded loads as none.
		}
	},
	{
		to: 11,
		what: 'agents hear the bus through Messages and a hook, not typed queues: drop each Session\'s queues and the Wake-Up retry setting',
		run({ bus, config }) {
			for (const s of Object.values(records(bus.sessions))) {
				delete s.prompts;
				delete s.events;
			}
			const { wake_retry_seconds: _, ...kept } = records(config.settings) as Record<string, unknown>;
			if (config.settings) config.settings = kept;
		}
	},
	{
		to: 12,
		what: 'Reminders: each Session counts its turns, and a turn_ended handler says how often it is given',
		run() {
			// Nothing to change: a Session with no count loads as 0 turns, and a handler with none as every 10.
		}
	},
	{
		to: 13,
		what: 'actions: buttons kept on the bus beside profiles, and a Session may carry a profile on top of its repo\'s',
		run() {
			// Nothing to change: an older bus has no actions, and a Session with no profile loads as having none.
		}
	},
	{
		to: 14,
		what: "records: actions, profiles, skill groups, and handlers move out of bus.json into the Home's own files, to commit",
		run(files) {
			files.records = records(files.bus.skills);
			delete files.bus.skills;
		}
	},
	{
		to: 15,
		what: "skills by source: each profile chooses from each source all of it or some skills, the user's own skill groups folded into the " +
			"profiles that took them, and a repo lists its profiles in order",
		run(files, anchors) {
			const recs = (files.records ??= {}) as Record<string, Records>;
			const sourceOf = skillSources(records(recs.attachments), anchors);
			const groups = records(recs.skill_groups);
			for (const p of Object.values(records(recs.profiles))) {
				const chosen: Record<string, 'all' | string[]> = {};
				const take = (skill: string) => {
					const source = sourceOf(skill);
					if (!source || source === 'base') return;
					const now = chosen[source];
					if (now !== 'all') chosen[source] = [...new Set([...(now ?? []), skill])];
				};
				for (const g of Array.isArray(p.skill_groups) ? (p.skill_groups as string[]) : []) {
					const group = groups[g];
					if (group && g !== 'core') for (const s of Array.isArray(group.skills) ? (group.skills as string[]) : []) take(s);
					else if (group && g === 'core' && JSON.stringify(group.skills) !== JSON.stringify(CORE.skills)) for (const s of group.skills as string[]) take(s);
					else if (!group && g !== 'core' && g !== 'available' && g !== 'base') chosen[g] = 'all';
				}
				for (const s of Array.isArray(p.skills) ? (p.skills as string[]) : []) take(s);
				delete p.skill_groups;
				p.skills = chosen;
			}
			delete recs.skill_groups;
			for (const r of Object.values(records(files.bus.repos))) {
				const settings = records(r.settings) as unknown as Record<string, unknown>;
				if (!('profile' in settings)) continue;
				const { profile, ...rest } = settings;
				r.settings = { ...rest, profiles: typeof profile === 'string' && profile ? [profile] : [] };
			}
		}
	},
	{
		to: 16,
		what: "Profiles kept in Repos: each of the Home's profiles takes in the shared handlers it used and the actions that named it, is on for " +
			"the repos that listed it, and waits on the bus for the user to move it into a Repo; a repo's profiles become its order",
		run(files) {
			const recs = (files.records ??= {}) as Record<string, Records>;
			const profiles = records(recs.profiles);
			const handlers = records(recs.handlers);
			const repos = records(files.bus.repos);
			const moving: Record<string, Record<string, unknown>> = {};
			const named = (taken: string[], want: string) => {
				let n = want;
				for (let i = 2; taken.includes(n); i++) n = `${want}-${i}`;
				return n;
			};
			for (const [name, p] of Object.entries(profiles)) {
				const own: Record<string, unknown>[] = [];
				for (const h of Array.isArray(p.handlers) ? (p.handlers as Record<string, unknown>[]) : []) {
					const shared = typeof h.handler === 'string' ? handlers[h.handler] : null;
					const from = shared ?? h;
					if (typeof from.event !== 'string' || typeof from.text !== 'string') continue;
					own.push({ name: named(own.map((x) => x.name as string), String(shared ? h.handler : from.event).replace(/_/g, '-')), event: from.event, text: from.text,
						...(typeof from.every === 'number' ? { every: from.every } : {}) });
				}
				const on = Object.entries(repos).filter(([, r]) => (records(r.settings) as unknown as { profiles?: string[] }).profiles?.includes(name)).map(([r]) => r);
				moving[name] = { name, description: p.description ?? '', skills: p.skills ?? {}, on_for: on, handlers: own, actions: [] };
			}
			for (const [name, a] of Object.entries(records(recs.actions))) {
				const action = { name, description: a.description ?? '', label: a.label, view: a.view, task: a.task };
				const into = typeof a.profile === 'string' ? moving[a.profile] : undefined;
				const target = into ?? (moving[named(Object.keys(moving), name)] = { name: named(Object.keys(moving), name), description: `The ${name} Action, from before.`, skills: {}, on_for: [], handlers: [], actions: [] });
				(target.actions as unknown[]).push(action);
				target.on_for = [...new Set([...(target.on_for as string[]), ...(Array.isArray(a.repos) ? (a.repos as string[]) : [])])];
			}
			files.bus.moving_profiles = Object.values(moving);
			for (const r of Object.values(repos)) {
				const { profiles: order, ...rest } = records(r.settings) as unknown as Record<string, unknown>;
				r.settings = { ...rest, order: Array.isArray(order) ? order : [], defaults: 'on' } as never;
			}
			delete recs.profiles;
			delete recs.handlers;
			delete recs.actions;
		}
	},
	{
		to: 17,
		what: 'Landing Commands become Landing Scripts: `node <path>.mjs` becomes `<path>.mjs`, any other shell line is cleared, and the user is told',
		run(files) {
			const lost: string[] = [];
			for (const [name, r] of Object.entries(records(files.bus.repos))) {
				const settings = records(r.settings) as unknown as Record<string, unknown>;
				for (const key of ['pre_land', 'post_land']) {
					const line = settings[key];
					if (typeof line !== 'string' || !line.trim()) continue;
					const script = /^node\s+(\S+\.mjs)$/.exec(line.trim())?.[1];
					settings[key] = script && LandScript.safeParse(script).success ? script : null;
					if (!settings[key]) lost.push(`${name}'s ${key === 'pre_land' ? 'Before' : 'After'} landing (\`${line.trim()}\`)`);
				}
				r.settings = settings as never;
			}
			if (!lost.length) return;
			const bus = files.bus as { seq?: number; messages?: unknown[] };
			bus.seq = (bus.seq ?? 0) + 1;
			bus.messages = [...(bus.messages ?? []), {
				id: bus.seq, at: new Date().toISOString(), from: BUS, to: USER, type: 'message', delivered: null, started: null,
				body: { text: `Landing Commands are now Landing Scripts, each a .mjs file in the repo, and these shell lines were cleared: ${lost.join('; ')}. Set each again on its repo's Settings, under Landing scripts.` }
			}];
		}
	}
];

/** For upgrade 15: the source a skill named by name alone came from, as the page had them: shipped base or extra first, then
 * each attached folder, then each installed group; none for a skill no longer anywhere, which is dropped. */
function skillSources(attachments: Records, anchors: Anchors): (skill: string) => string | null {
	const order: [string, string[]][] = [
		...(['default', 'extra'] as const).map((kind): [string, string[]] => [kind === 'default' ? 'base' : 'extra', userSkills().filter((k) => k.kind === kind).map((k) => k.name)]),
		...Object.values(attachments).map((a): [string, string[]] => [String(a.name), attachedSkills(resolve(String(a.path), anchors)).map((k) => k.name)]),
		...(anchors.home ? installedGroups(anchors.home) : []).map((g): [string, string[]] => [g.name, g.skills.map((k) => k.name)])
	];
	return (skill) => order.find(([, names]) => names.includes(skill))?.[0] ?? null;
}

/** The core group a bus started with before User Skills were read by kind. */
const OLD_CORE = ['plan', 'git-workflow', 'github', 'writing-style', 'code-quality', 'codebase-design'];
const OLD_CORE_DESCRIPTION = 'What the brief leans on: planning, git, GitHub, and writing.';

export const FORMAT = STEPS[STEPS.length - 1].to;

/** The format stored files are in: what they record, else 0 for files from before formats, or this code's own for none. */
export function formatOf(files: Files, exists: boolean): number {
	if (!exists) return FORMAT;
	const n = files.bus.format;
	return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Copies of the files upgraded from their format to this code's, and the steps that ran; the files given are untouched. */
export function upgrade(files: Files, from: number, anchors: Anchors): { files: Files; ran: Step[] } {
	if (from > FORMAT) throw new Unconverted(`its files are format ${from}, newer than this coordinator's format ${FORMAT}`);
	const copy: Files = structuredClone(files);
	const ran = STEPS.filter((s) => s.to > from);
	for (const step of ran) step.run(copy, anchors);
	copy.bus.format = FORMAT;
	copy.config.format = FORMAT;
	return { files: copy, ran };
}
