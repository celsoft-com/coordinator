/** What the Web Page shows, computed from the bus alone: every slot the bus still knows, grouped by their tracks, every
 * Message, and the settings. */

import { latest, updatedAt, type DocRecord, type Docs } from '../docs';
import { docAddress, docPath } from '../../schemas/doc';
import { startable } from '../agentTypes';
import type { State } from '../bus';
import { addressOfIssue, BUS, cmp, followersOf, unfinishedFollowers, isLive, issueOrder, latestPerSlot, openAsk, USER, slotOf, type Issue, type Message, type Session, waitingOn } from '../model';
import type { Settings } from '../settings';
import { quiet } from '../system/waker';
import * as settings from '../settings';
import type { System } from '../system';

const SHOW_MESSAGES = 300;

export interface TrackNode {
	name: string;
	path: string;
	sessions: string[];
	children: TrackNode[];
}

/** Sessions by track, each slash a level; the slots on one track sit together under it, one per repo, a slot that leads
 * another on its track first. */
export function trackTree(sessions: Session[]): TrackNode[] {
	type Node = { name: string; path: string; sessions: string[]; children: Map<string, Node> };
	const root: Node = { name: '', path: '', sessions: [], children: new Map() };
	const sorted = [...sessions].sort(
		(a, b) => cmp(a.track.toLowerCase(), b.track.toLowerCase()) || cmp(a.repo ?? '', b.repo ?? '') || cmp(a.started, b.started)
	);
	for (const s of sorted) {
		let node = root;
		const parts = s.track.split('/');
		parts.forEach((part, depth) => {
			if (!node.children.has(part)) node.children.set(part, { name: part, path: parts.slice(0, depth + 1).join('/'), sessions: [], children: new Map() });
			node = node.children.get(part)!;
		});
		node.sessions.push(s.id);
	}
	const byId = new Map(sessions.map((s) => [s.id, s]));
	const leadFirst = (ids: string[]) => {
		const leads = new Set(ids.map((id) => byId.get(id)!.lead));
		const rank = (id: string) => Number(!leads.has(slotOf(byId.get(id)!)));
		return [...ids].sort((a, b) => rank(a) - rank(b));
	};
	const view = (n: Node): TrackNode => ({
		name: n.name,
		path: n.path,
		sessions: leadFirst(n.sessions),
		children: [...n.children.values()].sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase())).map(view)
	});
	return view(root).children;
}

export function textOf(m: Message): string {
	const body = m.body;
	if (m.type === 'message' || m.type === 'status') return body.text ?? '';
	if (m.type === 'start') return `start ${body.type} at ${m.started ?? '?'}: ${body.task ?? ''}`;
	if (m.type === 'stop' || m.type === 'resume') return `${m.type} ${body.to ?? ''}`;
	if (m.type === 'issue') return `${body.issue} ${body.event}` + (body.text ? `: ${body.text}` : '');
	if (m.type === 'event') {
		const n = (body.handlers ?? []).length;
		return `${body.name} fired` + (n ? `: ${n} handler${n === 1 ? '' : 's'} from its profile given` : '');
	}
	if (m.type === 'catalog') return 'the catalog of Agent Types and Message Types changed';
	if (m.type === 'ask') return `asks you (${body.kind}): ${body.text}`;
	if (m.type === 'landed')
		return `landed: ${body.link ?? 'nothing to push'}` + (body.note ? `. ${body.note}` : '') + (body.waiting ? `; waits on ${body.waiting.join(', ')} before closing` : '');
	return pythonish(body);
}

/** A body as Python's str() of a dict printed it, so the page reads as before. */
function pythonish(value: unknown): string {
	if (value === null || value === undefined) return 'None';
	if (typeof value === 'string') return `'${value}'`;
	if (typeof value === 'boolean') return value ? 'True' : 'False';
	if (Array.isArray(value)) return `[${value.map(pythonish).join(', ')}]`;
	if (typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `'${k}': ${pythonish(v)}`).join(', ')}}`;
	return String(value);
}

function sessionView(
	s: Session, sessions: Session[], messages: Message[], settings: Settings, landings: State['landings'] = {}, workPrs: State['work_prs'] = [],
	requests: State['follower_requests'] = []
): Record<string, unknown> {
	const slot = slotOf(s);
	const started = sessions.filter((o) => slot && o.parent === slot && isLive(o)).sort((a, b) => cmp(a.started, b.started));
	const { token: _, ...shown } = s;
	const asked = slot && isLive(s) ? openAsk(messages, slot) : null;
	const ask = asked ? { id: asked.id, at: asked.at, kind: asked.body.kind, text: asked.body.text, about: asked.body.about ?? null } : null;
	const followers = slot ? followersOf(sessions, slot) : [];
	const l = slot ? landings[slot] : undefined;
	const landing = l ? { state: l.state, method: l.method, title: l.title, reason: l.reason, link: l.link, pr: l.pr, commits: l.commits, summary: l.summary, revised: l.revised, change: l.change, repo: l.repo, during: l.during, updated_at: l.updated_at } : null;
	const work_prs = workPrs.filter((w) => w.slot === slot).reverse()
		.map((w) => ({ repo: w.repo, head: w.head, base: w.base, title: w.title, about: w.about, number: w.number, link: w.link, state: w.state, reason: w.reason, at: w.at }));
	const follower_requests = requests.filter((r) => r.lead === slot && r.state === 'pending')
		.map((r) => ({ id: r.id, repo: r.repo, type: r.type, task: r.task, existing: r.existing, at: r.at }));
	const waits_on = slot && s.finishing ? unfinishedFollowers(sessions, slot) : [];
	return { ...shown, slot, started_ids: started.map((o) => o.id), followers, ask, quiet: quiet(s, messages, settings), landing, work_prs, follower_requests, waits_on };
}

function issueView(i: Issue, all: Record<string, Issue>, docs: Docs): Record<string, unknown> {
	const address = addressOfIssue(i);
	return { ...i, address, blocked: waitingOn(i, (a) => all[a]).length > 0, docs: docs.of(address).map((d) => docView(d, docs)) };
}

/** One of an issue's documents as the page shows it: what it is, its newest version, and where its page and frame are. */
function docView(d: DocRecord, docs: Docs): Record<string, unknown> {
	return {
		address: docAddress(d), name: d.name, title: d.title, by: d.by, version: latest(d), versions: d.versions.map((v) => v.n),
		created_at: d.created_at, updated_at: updatedAt(d), path: docPath(d), link: docs.link(d), frame: docs.frame(d)
	};
}

/** Every slot the bus still knows until it is forgotten: its live agent, else its latest. */
export function shown(sessions: Record<string, Session>): Session[] {
	return latestPerSlot(Object.values(sessions));
}

/** The user's console as the sidebar shows it: its latest Session, live or not, while the setting keeps it. */
function consoleView(system: System, all: Session[]): Record<string, unknown> | null {
	const latest = system.console.latest();
	return latest && system.config.current().console ? sessionView(latest, all, system.bus.messages(), system.config.current()) : null;
}

export async function model(system: System): Promise<Record<string, unknown>> {
	const state: State = system.bus.snapshot();
	const all = Object.values(state.sessions);
	const live = shown(state.sessions).filter((s) => !system.cleanup.cleaning(s.id));
	const msgs = state.messages.slice(-SHOW_MESSAGES).map((m) => ({
		id: m.id, at: m.at, from: m.from, to: m.to, type: m.type, text: textOf(m), about: m.body.about || m.body.issue || null, delivered: m.delivered
	}));
	return {
		tree: trackTree(live),
		sessions: Object.fromEntries(live.map((s) => [s.id, sessionView(s, all, state.messages, system.config.current(), state.landings, state.work_prs, state.follower_requests)])),
		slots: Object.fromEntries(live.map((s) => [slotOf(s), s.id])),
		messages: msgs,
		inbox: msgs.filter((m) => m.to === USER),
		bus: BUS,
		issues: Object.values(state.issues).sort(issueOrder).map((i) => issueView(i, state.issues, system.docs)),
		groupings: Object.fromEntries(Object.entries(state.groupings).map(([repo, g]) => {
			const address = (slug: string) => `${repo}#${slug}`;
			return [repo, { at: g.at, weighed: g.weighed.map(address), groups: g.groups.map((x) => ({ issues: x.issues.map(address), why: x.why })) }];
		})),
		types: Object.values(system.types).filter(startable).map((t) => ({ name: t.name, description: t.description })),
		repos: await system.repos.summaries(),
		...system.logins.view(),
		profiles: system.skills.view(),
		settings: settings.describe(system.config.current()),
		console: consoleView(system, all)
	};
}
