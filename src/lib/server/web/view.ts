/** What the Web Page shows, computed from the bus alone: every lane the bus still knows, grouped by their keys, every Message,
 * and the settings. */

import type { State } from '../bus';
import { addressOfIssue, BUS, cmp, isLive, issueOrder, SEAN, sessionAddress, type Issue, type Message, type Session } from '../model';
import * as settings from '../settings';
import type { System } from '../system';

const SHOW_MESSAGES = 300;

export interface KeyNode {
	name: string;
	path: string;
	sessions: string[];
	children: KeyNode[];
}

/** Sessions by key, each slash a level; Sessions sharing a key sit together under it, one per repo. */
export function keyTree(sessions: Session[]): KeyNode[] {
	type Node = { name: string; path: string; sessions: string[]; children: Map<string, Node> };
	const root: Node = { name: '', path: '', sessions: [], children: new Map() };
	const sorted = [...sessions].sort(
		(a, b) => cmp(a.key.toLowerCase(), b.key.toLowerCase()) || cmp(a.repo ?? '', b.repo ?? '') || cmp(a.started, b.started)
	);
	for (const s of sorted) {
		let node = root;
		const parts = s.key.split('/');
		parts.forEach((part, depth) => {
			if (!node.children.has(part)) node.children.set(part, { name: part, path: parts.slice(0, depth + 1).join('/'), sessions: [], children: new Map() });
			node = node.children.get(part)!;
		});
		node.sessions.push(s.id);
	}
	const view = (n: Node): KeyNode => ({
		name: n.name,
		path: n.path,
		sessions: n.sessions,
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
	if (m.type === 'catalog') return 'the catalog of Agent Types and Message Types changed';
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

function sessionView(s: Session, sessions: Session[]): Record<string, unknown> {
	const lane = sessionAddress(s);
	const started = sessions.filter((o) => lane && o.parent === lane && isLive(o)).sort((a, b) => cmp(a.started, b.started));
	const { token: _, ...shown } = s;
	return { ...shown, address: lane, started_ids: started.map((o) => o.id) };
}

function issueView(i: Issue): Record<string, unknown> {
	return { ...i, address: addressOfIssue(i) };
}

/** Every lane the bus still knows until it is forgotten: its live agent, else its latest. */
export function shown(sessions: Record<string, Session>): Session[] {
	const lanes = new Map<string, Session>();
	for (const s of Object.values(sessions)) {
		const lane = sessionAddress(s);
		if (!lane) continue;
		const other = lanes.get(lane);
		const later = (a: Session, b: Session) => Number(isLive(a)) - Number(isLive(b)) || cmp(a.started, b.started);
		if (!other || later(s, other) > 0) lanes.set(lane, s);
	}
	return [...lanes.values()];
}

export async function model(system: System): Promise<Record<string, unknown>> {
	const state: State = system.bus.snapshot();
	const all = Object.values(state.sessions);
	const live = shown(state.sessions);
	const msgs = state.messages.slice(-SHOW_MESSAGES).map((m) => ({
		id: m.id, at: m.at, from: m.from, to: m.to, type: m.type, text: textOf(m), about: m.body.about || m.body.issue || null, delivered: m.delivered
	}));
	return {
		tree: keyTree(live),
		sessions: Object.fromEntries(live.map((s) => [s.id, sessionView(s, all)])),
		addresses: Object.fromEntries(live.map((s) => [sessionAddress(s), s.id])),
		messages: msgs,
		inbox: msgs.filter((m) => m.to === SEAN),
		bus: BUS,
		issues: Object.values(state.issues).sort(issueOrder).map(issueView),
		types: Object.values(system.types).map((t) => ({ name: t.name, description: t.description })),
		repos: await system.catalogs.repoList(),
		settings: settings.describe(system.config.current())
	};
}
