/** Acting on typed Messages, sent by a slot or user: each Message Type's body is handled by the one method registered for it. */

import type { Bus } from '../bus';
import { leadsFollowers } from '../leads';
import { Repos } from '../repos';
import * as messages from '../messages';
import { allStages, BUILDING, FOLLOWERS, LAND_REVIEW, LANDED, LANDING, nameable, PLAN_REVIEW, PLANNING, registrable } from '../stages';
import {
	addressOfIssue, BUS, parseSlot, inboxOf, isLive, isReminder, latestPerSlot, leadsAtAnyDepth, now, openAsk, Refused, USER, slotOf, unclosed, unfinishedFollowers, type Held, type Issue, type IssueMove,
	type IssueState, type Message, type Repo, type Session
} from '../model';
import type { Catalogs } from './catalog';
import type { Followers, Outcome } from './followers';
import type { Skills } from './skills';
import type { Events } from './events';
import type { Logins } from './logins';
import type { Issues } from './issues';
import { latest, updatedAt, type DocRecord, type Docs } from '../docs';
import { anchor } from '../anchors';
import { docAddress, docOfPath, docPath } from '../../schemas/doc';
import { homedir } from 'node:os';
import type { Landings } from './landings';
import type { Slots } from './slots';
import type { Throttle } from './throttle';
import type { Launcher } from './launcher';
import type { Waker } from './waker';

export const CATALOG = 'catalog';

/** Where a commit of a repo is seen on GitHub. */
export function commitLink(repo: string, commit: string): string {
	return `https://github.com/${repo}/commit/${commit}`;
}

type Body = Record<string, any>;
type Answer = Record<string, unknown>;
/** The Message Types the sender may use; all of them when null. */
type Allowed = readonly string[] | null;

/** The task a start naming an issue gives its agent: the bus says it holds the issue, and any related ones, since the bus made it so. */
function withIssue(task: string, address: string, also: string[] = []): string {
	if (!also.length)
		return `${task}\n\nYou hold the issue ${address}. When your work is done, send land with about: the issue, which closes it once the work lands.`;
	return `${task}\n\nYou hold the issue ${address}, and with it the related issues ${also.join(', ')}, to work in the same branch. ` +
		`When your work is done, send land with about: ${address} and also: the related issues you finished, which closes them once the work lands.`;
}


export class Messaging {
	private handlers: Record<string, (sender: string, body: Body, allowed: Allowed) => Promise<Answer> | Answer>;
	/** The document store, set by the System. */
	docs!: Docs;

	constructor(
		readonly bus: Bus,
		readonly launcher: Launcher,
		readonly slots: Slots,
		readonly issues: Issues,
		readonly catalogs: Catalogs,
		readonly waker: Waker,
		readonly throttle: Throttle,
		readonly landings: Landings,
		readonly followers: Followers,
		readonly skills: Skills,
		readonly events: Events,
		readonly logins: Logins
	) {
		landings.hooks = {
			landed: (slot, link, note, about, end, commit, also) => this.finish(slot, link, note, about, end, commit, false, also),
			tell: async (slot, text, about) => void (await this.send(BUS, 'message', { to: slot, text, ...(about ? { about } : {}) })),
			fired: (slot, event, about) => void this.events.fire(slot, event, about)
		};
		followers.hooks = {
			start: (s, b) => this.launchOrHold(s, b),
			lead: (follower, lead) => this.grantLead(follower, lead),
			briefed: (lead, follower) => void this.events.fire(lead, 'follower_added', null, undefined, follower)
		};
		this.handlers = {
			message: (s, b) => this.message(s, b),
			start: (s, b) => this.start(s, b),
			stop: (s, b) => this.stop(s, b),
			resume: (s, b) => this.resume(s, b),
			adopt: (s, b) => this.adopt(s, b),
			status: (s, b) => this.status(s, b),
			stages: () => ({ stages: allStages(this.bus.registeredStages()) }),
			server: () => ({ ...this.launcher.config.info() }),
			stage_add: (s, b) => this.stageAdd(s, b),
			ask: (s, b) => this.ask(s, b),
			landed: (s, b) => this.landed(s, b),
			land: (s, b) => {
				for (const a of b.also ?? []) this.mayClose(s, a);
				return b.no_code ? this.landNoCode(s, b) : this.landings.land(s, b as never);
			},
			push: (s) => this.landings.push(s),
			pr: (s, b) => this.pr(s, b),
			pr_close: (s, b) => this.prClose(s, b),
			github: (s, b) => this.landings.read(s, b.what, b.number),
			repo_settings: async (s, b) => {
				this.skills.checkOrder(b.settings.order);
				return { ...(await this.catalogs.repos.setSettings(s, b.repo, b.settings)) };
			},
			secret_key: (s, b) => this.secretKey(s, b),
			profiles: () => ({ ...this.skills.view() }),
			profile_save: (s, b) => (b.kind === 'attachment' ? this.skills.saveAttachment(s, b.name, b.change) : this.skills.saveProfile(s, b.name, { change: b.change, repo: b.repo, seen: b.seen })),
			profile_delete: (s, b) => (b.kind === 'attachment' ? this.skills.removeAttachment(s, b.name) : this.skills.removeProfile(s, b.name)),
			profiles_move: (s, b) => this.skills.moveProfiles(s, b.repo),
			folders: (s, b) => this.skills.folders(s, b.path),
			leash: (s, b) => this.leash(s, b),
			lead: (s, b) => this.lead(s, b),
			follower: (s, b) => this.follower(s, b),
			follower_answer: async (s, b) => ({ ...(await this.followers.answer(s, b.request, b.approve, b.note)) }),
			issue_followers: async (s, b) => this.answer(await this.issues.setFollowers(s, b.issue, b.repos)),
			paused: (s) => this.throttle.pausedBy(s),
			throttle: () => ({ ...this.throttle.view(), last: this.bus.throttle().last, pausing: this.bus.throttle().pausing }),
			start_now: (s, b) => this.startHeld(s, b.held),
			read: (s, _b, allowed) => this.read(s, allowed),
			waiting: (s) => ({ newest: this.bus.pending(s).reduce<number | null>((n, m) => Math.max(n ?? 0, m.id), null) }),
			slot: (_s, b) => this.slotView(b.slot),
			slot_property: (s, b) => this.slotProperty(s, b),
			slot_badge: (s, b) => this.slotBadge(s, b),
			slots: async (_s, b) => this.slotList(b.repo ? { ...b, repo: (await this.catalogs.repos.known(b.repo)).repo } : b),
			history: (_s, b) => this.history(b),
			repos: async (_s, b) => (b.repo ? { ...(await this.catalogs.repos.detail(b.repo, !!b.fresh)) } : { repos: await this.catalogs.repos.summaries() }),
			changes: async (_s, b) => {
				const repo = await this.catalogs.repos.known(b.repo);
				if (b.from || b.to) return this.changesBetween(repo, b.from, b.to);
				return { ...this.landings.changes.page(repo.repo, b.before ?? null) };
			},
			repo_add: async (s, b) => {
				const out = await this.catalogs.repos.add(s, b.repo);
				void this.skills.reread(out.repo.repo);
				return out;
			},
			login_set: async (s, b) => ({ ...(await this.logins.set(s, b)) }),
			login_remove: (s, b) => ({ removed: this.logins.remove(s, b.login).login }),
			org_login: async (s, b) => ({ ...(await this.logins.orgLogin(s, b.org, b.login)) }),
			github_sign_in: async (s, b) => ({ sign_in: await this.logins.signInTo(s, b.action) }),
			repo_forget: async (s, b) => {
				const forgot = (await this.catalogs.repos.forget(s, b.repo)).repo;
				void this.skills.reread(forgot);
				return { forgot };
			},
			issue_open: async (s, b) => this.answer(await this.issues.open(s, b.slug, b.title, b.description, b.repo, b.holder, b.type, b.blocked_by, b.links)),
			issue_assign: (s, b) => this.assign(s, b),
			issue_take: (s, b) => this.answer(this.issues.take(s, b.issue)),
			issue_move: (s, b) => this.answer(this.issues.move(s, b.issue, b.to as IssueMove)),
			issue_ask: (s, b) => this.answer(this.issues.ask(s, b.issue, b.reason)),
			issue_hand_over: (s, b) => this.answer(this.issues.handOver(s, b.issue)),
			issue_keep: (s, b) => this.answer(this.issues.keep(s, b.issue, b.reason)),
			issue_release: (s, b) => this.answer(this.issues.release(s, b.issue)),
			issue_block: (s, b) => this.answer(this.issues.block(s, b.issue, b.on)),
			issue_unblock: (s, b) => this.answer(this.issues.unblock(s, b.issue, b.on)),
			issue_comment: (s, b) => this.answer(this.issues.comment(s, b.issue, b.text)),
			issue_link: (s, b) => this.answer(this.issues.link(s, b.issue, b.label, b.url, b.remove)),
			issue_plan: (s, b) => this.plan(s, b),
			issue_plan_delete: (s, b) => {
				const doc = docOfPath(b.link);
				return this.answer(this.issues.unplan(s, b.issue, doc ? docPath(doc) : b.link));
			},
			doc_publish: (s, b) => this.docPublish(s, b),
			issue_close: (s, b) => this.answer(this.issues.close(s, b.issue, b.note)),
			issues: async (_s, b) => {
				if (b.repo) await this.catalogs.repos.known(b.repo);
				return { issues: this.issues.find(b.repo, b.state as IssueState, b.holder).map((i) => this.answer(i)) };
			}
		};
	}

	/** Act on one typed Message from a slot (or user) and return the bus's answer. */
	async send(sender: string, typeName: unknown, body: unknown, allowed: Allowed = null): Promise<Answer> {
		if (allowed && !allowed.includes(String(typeName)))
			throw new Refused(`'${String(typeName)}' is not yours to send; you may send ${allowed.join(', ')}`);
		const parsed = messages.parse(typeName, body ?? {});
		this.carriedOn(sender, parsed.type);
		return this.handlers[parsed.type](sender, parsed.body, allowed);
	}

	/** The user answered a landing ask once the agent sends anything after it: its work is landing. */
	private carriedOn(sender: string, type: string): void {
		const me = sender !== USER && type !== 'waiting' ? this.bus.liveAt(sender) : null;
		if (me?.stage === LAND_REVIEW && type !== 'ask' && openAsk(this.bus.messages(), sender)?.body.kind === 'done')
			this.bus.updateSession(me.id, { stage: LANDING });
	}

	/** A Message from a Session's Port: from its slot, or as user for the console, within its Agent Type's Message Types. */
	sendFrom(session: Session, typeName: unknown, body: unknown): Promise<Answer> {
		const sender = inboxOf(session);
		if (!sender) throw new Refused('this Session has no slot, so it cannot use the bus');
		return this.send(sender, typeName, body, this.launcher.types[session.type ?? '']?.messages ?? null);
	}

	/** Tell every Session with an agent running that the catalog changed; each hears of it with its next read. */
	announceCatalog(): void {
		for (const s of this.bus.sessions()) {
			const inbox = inboxOf(s);
			if (isLive(s) && inbox) this.bus.record(BUS, inbox, CATALOG, {});
		}
	}

	/** Tell every agent running on a slot, from the bus. */
	tellLive(text: string): void {
		for (const s of this.bus.sessions()) {
			const slot = slotOf(s);
			if (isLive(s) && slot && s.repo) this.bus.record(BUS, slot, 'message', { to: slot, text });
		}
	}

	// Messages and slots

	/** An empty secret name, appended to a repo's .env.secrets, or with slot to the sender's own slot's; the user is told so they
	 * fill it in. No value is ever written or said. */
	private async secretKey(sender: string, body: Body): Promise<Answer> {
		if (body.about) this.issues.exists(body.about);
		if (body.slot) {
			if (sender === USER) throw new Refused('only an agent on a slot adds a secret to its slot');
			if (body.repo) throw new Refused('a slot secret goes in your own slot; leave out repo');
			const result = await this.catalogs.repos.addSecret({ slot: sender }, body.name);
			this.bus.record(sender, BUS, 'secret_key', body);
			if (result === 'added')
				await this.send(BUS, 'message', {
					to: USER, text: `${sender} added an empty ${body.name} to its slot's .env.secrets, for this track only. Fill it in from the slot's Secrets.`,
					...(body.about ? { about: body.about } : {})
				});
			return { name: body.name, slot: sender, result };
		}
		const named = body.repo ?? (sender !== USER ? parseSlot(sender)[0] : '');
		if (!named) throw new Refused('name the repo whose .env.secrets gets the secret');
		const repo = (await this.catalogs.repos.known(named)).repo;
		const result = await this.catalogs.repos.addSecret({ repo }, body.name);
		this.bus.record(sender, BUS, 'secret_key', { ...body, repo });
		if (result === 'added' && sender !== USER)
			await this.send(BUS, 'message', {
				to: USER, text: `${sender} added an empty ${body.name} to ${repo}'s .env.secrets. Fill it in from ${repo}'s Settings, Secrets.`,
				...(body.about ? { about: body.about } : {})
			});
		return { name: body.name, repo, result };
	}

	private async message(sender: string, body: Body): Promise<Answer> {
		if (body.about) this.issues.exists(body.about);
		if (body.to === sender) throw new Refused('a Message to your own slot would only wake you; keep the note in your own work');
		if (body.to !== USER) this.slots.known(body.to);
		const msg = this.bus.record(sender, body.to, 'message', body);
		// New word to an agent whose work landed is new work, so the bus no longer ends it at rest.
		const there = body.to !== USER ? this.bus.liveAt(body.to) : null;
		if (there?.landed_at) this.bus.updateSession(there.id, { landed_at: null, stage: PLANNING });
		const held = body.to !== USER ? await this.wakeSlot(sender, body.to) : null;
		return held ? { sent: msg.id, to: body.to, held } : { sent: msg.id, to: body.to };
	}

	/** Bring a slot with no agent running back up, or have the throttle hold that while resources are short; what happened, or null when it runs. */
	private async wakeSlot(sender: string, slot: string): Promise<string | null> {
		if (this.bus.liveAt(slot)) return null;
		const short = this.throttle.holding();
		if (short) {
			this.throttle.hold('bring_up', sender, { to: slot });
			return `no agent is running there, and ${short}, so the throttle brings the slot back up once resources recover`;
		}
		await this.slots.bringUp(slot);
		return 'no agent is running there, so the bus is bringing the slot back up';
	}

	/** Start an agent, or hold the start while resources are short. A start naming an issue gives it to the new slot first, so
	 * the agent never runs, or waits to run, without the issue its task is about. */
	private async start(sender: string, body: Body): Promise<Answer> {
		this.skills.checkStartProfile(body.profile);
		const also: string[] = [...new Set<string>(body.also ?? [])].filter((a) => a !== body.issue);
		if (also.length && !body.issue) throw new Refused('also names issues related to issue; name the issue too');
		if (!body.issue) return this.launchOrHold(sender, body);
		const { slot } = await this.launcher.startable(body.type, body.track, sender, body.repo);
		const issue = this.bus.issue(body.issue);
		for (const a of also) {
			if (this.bus.issue(a)?.followers.length) throw new Refused(`${a} names follower repos, so it cannot ride along on another issue's track; start it on its own`);
			this.issues.mayAssign(a, slot);
		}
		const fates = issue?.followers.length ? await this.followers.check(slot, issue.followers, !!body.existing) : [];
		this.issues.assign(sender, body.issue, slot);
		for (const a of also) this.issues.assign(sender, a, slot);
		const task = withIssue(body.task, body.issue, also) + (fates.length ? leadsFollowers(fates.map((f) => f.slot)) : '');
		const out = await this.launchOrHold(sender, { ...body, task, ...(also.length ? { also } : {}) });
		if (!fates.length) return out;
		return { ...out, followers: await this.bringFor(sender, slot, fates, issue!) };
	}

	/** An issue's follower repos brought up under the slot that now holds it, each told what the issue is. */
	private bringFor(sender: string, lead: string, fates: Awaited<ReturnType<Followers['check']>>, issue: Issue): Promise<Outcome[]> {
		const task = `Work on this repo's part of the issue ${addressOfIssue(issue)}: ${issue.title}.` + (issue.description ? `\n\n${issue.description}` : '');
		return this.followers.bring(sender, lead, fates, task, undefined, { address: addressOfIssue(issue), title: issue.title });
	}

	/** Give an issue to a slot; an issue naming follower repos brings each one's slot on that track up as the holder's follower,
	 * all checked before the issue moves. */
	private async assign(sender: string, body: Body): Promise<Answer> {
		const issue = this.bus.issue(body.issue);
		const fates = issue?.followers.length && unclosed(issue) ? await this.followers.check(body.to, issue.followers, !!body.existing) : [];
		const held = this.answer(this.issues.assign(sender, body.issue, body.to));
		if (!fates.length) return held;
		return { ...held, followers: await this.bringFor(sender, body.to, fates, issue!) };
	}

	/** Add a follower repo to a slot: at once from user, or as a request a lead agent makes for its own slot. */
	private async follower(sender: string, body: Body): Promise<Answer> {
		if (sender !== USER) {
			const request = await this.followers.request(sender, body.lead, body.repo, body.task, body.type, !!body.existing);
			return { requested: request.id, next: 'The user is told; you hear by message when they approve or decline it' };
		}
		return { followers: await this.followers.add(body.lead, body.repo, body.task, body.type, !!body.existing) };
	}

	/** The landings whose commits are in from..to of the repo, read from its checkout after a fetch, oldest first. */
	private async changesBetween(repo: Repo, from?: string, to?: string): Promise<Answer> {
		if (!from) throw new Refused('name from, the commit or tag the range starts after');
		const git = this.landings.git;
		await git.fetch(repo.path);
		to ??= `origin/${repo.default_branch}`;
		const ref = async (r: string) => (await git.rev(repo.path, r)) ?? (await git.rev(repo.path, `origin/${r}`));
		const [a, b] = [await ref(from), await ref(to)];
		if (!a) throw new Refused(`${from} names no commit in ${repo.repo}`);
		if (!b) throw new Refused(`${to} names no commit in ${repo.repo}`);
		const commits = (await git.commitSet(repo.path, a, b))!;
		const changes = this.landings.changes.within(repo.repo, commits);
		return { from: a, to: b, changes, commits: commits.size, ...(changes.length ? {} : { note: 'no landing the bus recorded is in this range' }) };
	}

	/** Start an agent, or hold the start while resources are short. */
	private async launchOrHold(sender: string, body: Body): Promise<Answer> {
		const short = this.throttle.holding();
		if (short) {
			const held = this.throttle.hold('start', sender, body);
			return { held: held.id, reason: `${short}, so the throttle starts it once resources recover and tells you by message` };
		}
		return this.startNow(sender, body);
	}

	/** Run work the throttle held: a start, whose sender is told how it went, or bringing a slot back up. */
	async release(item: Held): Promise<void> {
		if (item.kind === 'bring_up') return this.slots.bringUp(String(item.body.to));
		const what = `${item.body.type} on ${item.body.track}`;
		try {
			const out = await this.startNow(item.sender, item.body);
			this.bus.record(BUS, item.sender, 'message', { to: item.sender, text: `Your held start of ${what} is running now, at ${out.started}.` });
		} catch (e) {
			this.bus.record(BUS, item.sender, 'message', { to: item.sender, text: `Your held start of ${what} failed: ${(e as Error).message}` });
		}
	}

	/** The user's Start now: held work run at once, whatever resources say. Only they override the throttle. */
	private async startHeld(sender: string, id: number): Promise<Answer> {
		if (sender !== USER) throw new Refused('only user starts held work early; the throttle runs it once resources recover');
		const item = this.throttle.take(id);
		if (!item) throw new Refused(`nothing held as ${id}`);
		await this.release(item);
		this.bus.record(sender, BUS, 'start_now', { held: id });
		return { released: item.id };
	}

	private async startNow(sender: string, body: Body): Promise<Answer> {
		let session: Session;
		try {
			session = await this.launcher.start(body.type, body.track, body.task, sender, body.repo, body.leash, body.keep_open, body.lead ?? null, body.profile ?? null);
		} catch (e) {
			for (const a of body.issue ? [body.issue, ...(body.also ?? [])] : []) this.unhold(a);
			throw e;
		}
		this.bus.record(sender, BUS, 'start', body, { started: slotOf(session) });
		return { started: slotOf(session), session: session.id };
	}

	/** A start that failed lets go of the issue it was given, unless an agent is running at its holder after all. */
	private unhold(address: string): void {
		const holder = this.bus.issue(address)?.holder;
		if (holder && !this.bus.liveAt(holder)) this.issues.release(holder, address);
	}

	private async adopt(sender: string, body: Body): Promise<Answer> {
		const session = await this.launcher.adopt(body.type, body.track, body.task, sender, body.repo, body.session);
		this.bus.record(sender, BUS, 'adopt', body);
		return { adopted: slotOf(session) };
	}

	private async stop(sender: string, body: Body): Promise<Answer> {
		await this.launcher.stop(body.to);
		this.bus.record(sender, BUS, 'stop', body);
		return { stopping: body.to };
	}

	private async resume(sender: string, body: Body): Promise<Answer> {
		this.slots.known(body.to);
		if (this.bus.liveAt(body.to)) throw new Refused(`${body.to} already has an agent running`);
		this.bus.record(sender, BUS, 'resume', body);
		const short = this.throttle.holding();
		if (short) {
			this.throttle.hold('bring_up', sender, { to: body.to });
			return { held: body.to, reason: `${short}, so the throttle brings it back up once resources recover` };
		}
		await this.slots.bringUp(body.to);
		return { resuming: body.to };
	}

	/** The stage an agent names and what it is doing; refused once its work landed, until new work arrives. */
	private status(sender: string, body: Body): Answer {
		const me = this.bus.liveAt(sender);
		if (!me) throw new Refused(`${sender} has no agent running`);
		if (me.landed_at) throw new Refused('your work landed, so there is nothing more to report; a new message to you is new work');
		const stage = me.finishing ? FOLLOWERS : nameable(this.bus.registeredStages(), body.stage);
		this.bus.updateSession(me.id, { stage, status: body.text ?? null, status_at: now() });
		this.bus.record(sender, BUS, 'status', body);
		return { stage, status: body.text ?? null };
	}

	/** Register a stage for every agent, and tell them through the catalog. */
	private stageAdd(sender: string, body: Body): Answer {
		const stage = registrable(this.bus.registeredStages(), body.name, body.usage, sender, now());
		this.bus.addStage(stage);
		if (this.catalogs.check()) this.announceCatalog();
		return { added: stage, next: 'name it with status' };
	}

	/** Record a plan; once approved, the holder's work is building. */
	/** An issue as an agent reads it: its plans, with its documents and the folder each one's newest version is in. */
	private answer(issue: Issue): Answer {
		const address = addressOfIssue(issue);
		const docs = this.docs.of(address).map((d) => ({ ...this.docAnswer(d), folder: this.anchored(this.docs.versionFolder(d)) }));
		return { ...issue, issue: address, blocked: this.issues.waitingOn(issue).length > 0, docs };
	}

	private docAnswer(d: DocRecord): Record<string, unknown> {
		return { document: docAddress(d), name: d.name, title: d.title, version: latest(d), updated_at: updatedAt(d), link: this.docs.link(d) };
	}

	private anchored(path: string): string {
		const config = this.launcher.config;
		return anchor(path, { root: this.bus.root, development: config.developmentPath(), home: homedir() });
	}

	/** Copy a page into one of an issue's documents, in place of its newest version until the issue's work lands, then as the
	 * next: by a slot of the issue's repo, or user. */
	private docPublish(sender: string, body: Body): Answer {
		const issue = this.bus.issue(body.issue);
		if (!issue) throw new Refused(`no issue ${body.issue}`);
		if (sender !== USER && parseSlot(sender)[0] !== issue.repo)
			throw new Refused(`${body.issue} is in ${issue.repo}; only its own slots publish its documents`);
		const landed = this.bus.messages().filter((m) => m.type === 'landed' && (m.body.about === body.issue || m.body.also?.includes(body.issue)));
		const record = this.docs.publish(sender, { issue: body.issue, name: body.name }, body.title, body.path, landed.map((m) => m.at).sort().at(-1) ?? null);
		return { ...this.docAnswer(record), folder: this.anchored(this.docs.versionFolder(record)) };
	}

	private plan(sender: string, body: Body): Answer {
		// A document's link is kept as its path, so the plan opens it on whatever address the page is reached at.
		const doc = docOfPath(body.link);
		const record = doc && this.docs.get(doc);
		if (doc && !record) throw new Refused(`no document ${docAddress(doc)}; publish it with doc_publish first`);
		if (doc && doc.issue !== body.issue) throw new Refused(`${docAddress(doc)} belongs to ${doc.issue}, not ${body.issue}`);
		const link = doc ? docPath(doc) : body.link;
		const was = body.replaces && docOfPath(body.replaces);
		const replaces = body.replaces ? (was ? docPath(was) : body.replaces) : null;
		const issue = this.issues.plan(sender, body.issue, link, body.name, body.approved ?? false, record ? latest(record) : null, replaces);
		const holder = body.approved && issue.holder ? this.bus.liveAt(issue.holder) : null;
		if (holder && !holder.landed_at) this.bus.updateSession(holder.id, { stage: BUILDING });
		if (holder) this.events.fire(issue.holder!, 'plan_approved', addressOfIssue(issue));
		return this.answer(issue);
	}

	/** An agent about to ask the user in its own session: recorded to them, so their console hears of it and their page shows it waiting. */
	private ask(sender: string, body: Body): Answer {
		const me = this.liveOrRefuse(sender);
		if (body.about) this.issues.exists(body.about);
		const stage = body.kind === 'plan' ? PLAN_REVIEW : body.kind === 'done' ? LAND_REVIEW : null;
		if (stage) this.bus.updateSession(me.id, { stage });
		const msg = this.bus.record(sender, USER, 'ask', body);
		return { asked: msg.id, next: 'The user is told you are waiting; ask them now with your AskUserQuestion tool, and wait for their answer' };
	}

	/** A Work PR opened for the sender, commented on the issue it is about, which is checked first so nothing opens for an issue that is not there. */
	private async pr(sender: string, body: Body): Promise<Answer> {
		if (body.about && !this.bus.issue(body.about)) throw new Refused(`no issue ${body.about}`);
		const out = await this.landings.pr(sender, body as never);
		if (body.about && out.state === 'open' && out.created) this.issues.comment(sender, body.about, `Opened the Work PR ${out.link}: ${body.title}`);
		return out;
	}

	/** A Work PR closed for the sender, commented on its issue. */
	private async prClose(sender: string, body: Body): Promise<Answer> {
		const was = this.bus.workPrs().find((w) => w.slot === sender && w.number === body.number && w.repo === (body.repo ?? this.bus.liveAt(sender)?.repo));
		const out = await this.landings.prClose(sender, body as never);
		if (was?.state === 'open' && out.state === 'closed' && was.about && this.bus.issue(was.about))
			this.issues.comment(sender, was.about, `Closed the Work PR ${out.link}${out.reason ? `; ${out.reason}` : ''}`);
		return out;
	}

	/** Work that needs no land, reported by its agent: nothing to push, or already on the default branch as the commit it names,
	 * which is resolved in its repo and linked. Work with commits to land lands with land, which finishes it itself. */
	private async landed(sender: string, body: Body): Promise<Answer> {
		const me = this.liveOrRefuse(sender);
		const ahead = await this.landings.unlanded(sender);
		if (ahead) throw new Refused(`your branch has ${ahead} commit${ahead === 1 ? '' : 's'} the default branch lacks; send land, which reports landed once it lands`);
		let commit: string | null = null;
		if (body.commit) {
			const repo = me.repo!;
			commit = await this.catalogs.repos.git.commit(this.launcher.checkout(repo), body.commit);
			if (!commit) throw new Refused(`no commit ${body.commit} in ${repo}; send the hash of the commit your work landed as`);
		} else if (!body.note) throw new Refused('say what was done: the commit your work landed as, or a note when there was nothing to push');
		const link = commit ? commitLink(me.repo!, commit) : null;
		this.finish(sender, link, body.note ?? null, body.about ?? null, true, commit);
		const waits = this.bus.session(me.id).finishing;
		return {
			landed: link ?? body.note, commit, closed: waits ? null : (body.about ?? null),
			next: waits ? `you wait up for your followers (${unfinishedFollowers(this.bus.sessions(), sender).join(', ')}); the issue closes once they land`
				: me.keep_open ? 'your slot is kept open, so stay up for more work' : 'the bus ends your Session once you come to rest'
		};
	}

	/** Work landed: the issue it was for closes with its link, the user and any lead are told, and the agent is ended once it
	 * comes to rest unless kept open; without end, only the telling, and the agent carries on building. */
	private finish(
		slot: string, link: string | null, note: string | null, about: string | null, end: boolean, commit: string | null = null, settled = false,
		also: string[] = []
	): void {
		const said = link ? `Landed: ${link}` + (note ? `. ${note}` : '') : `Done: ${note}`;
		if (!settled) this.events.fire(slot, 'landed', about);
		const me = this.bus.liveAt(slot) ?? this.bus.latestAt(slot);
		const waiting = end && !settled ? unfinishedFollowers(this.bus.sessions(), slot) : [];
		if (me && waiting.length) {
			for (const a of about ? [about, ...also] : also) this.mayClose(slot, a);
			this.bus.updateSession(me.id, { finishing: { link, note, about, commit, also }, stage: FOLLOWERS, status: `${said}; waiting on ${waiting.join(', ')}`, status_at: now() });
			this.bus.record(slot, USER, 'landed', {
				...(commit ? { commit } : {}), ...(link ? { link } : {}), ...(note ? { note } : {}), ...(about ? { about } : {}), waiting
			});
			for (const f of waiting) this.bus.record(BUS, f, 'message', { to: f, text: `${slot}, your lead, landed its work and waits for yours to land.`, ...(about ? { about } : {}) });
			return;
		}
		if (end) for (const a of about ? [about, ...also] : also) this.issues.close(slot, a, said, true);
		if (me && !end) this.bus.updateSession(me.id, { stage: BUILDING, status: said, status_at: now() });
		else if (me) this.bus.updateSession(me.id, { landed_at: now(), stage: LANDED, status: said, status_at: now() });
		// A Reminder still waiting is for work now done.
		if (end) this.bus.deliver(slot, this.bus.pending(slot).filter(isReminder).map((m) => m.id), now());
		this.bus.record(slot, USER, 'landed', {
			...(commit ? { commit } : {}), ...(link ? { link } : {}), ...(note ? { note } : {}), ...(about ? { about } : {}), ...(also.length ? { also } : {}),
			...(end ? {} : { more: true })
		});
		if (me?.lead) this.bus.record(BUS, me.lead, 'message', { to: me.lead, text: `${slot}, which you lead, landed its work: ${said}`, ...(about ? { about } : {}) });
		if (end) this.settle(me?.lead ?? null);
	}

	/** A landing may close the issue only if the slot holds it, refused before anything is held back. */
	private mayClose(slot: string, about: string): void {
		const issue = this.bus.issue(about);
		if (!issue) throw new Refused(`no issue ${about}`);
		if (!unclosed(issue)) throw new Refused(`${about} is closed`);
		if (issue.holder !== slot) throw new Refused(`${slot} does not hold ${about}, so its landing cannot close it`);
	}

	/** A lead waiting on its followers finishes once none is left unlanded: its issue closes, and it ends at rest. */
	private settle(lead: string | null): void {
		if (!lead) return;
		const s = this.bus.liveAt(lead) ?? this.bus.latestAt(lead);
		if (!s?.finishing || unfinishedFollowers(this.bus.sessions(), lead).length) return;
		const f = s.finishing;
		this.bus.updateSession(s.id, { finishing: null });
		const held = (a: string | null) => !!a && !!this.bus.issue(a) && unclosed(this.bus.issue(a)!) && this.bus.issue(a)!.holder === lead;
		const open = held(f.about);
		this.finish(lead, f.link, f.note, open ? f.about : null, true, f.commit, true, f.also.filter(held));
		this.bus.record(BUS, lead, 'message', { to: lead, text: `Every follower of yours has landed, so your work is finished${open ? ` and ${f.about} is closed` : ''}.` });
	}

	/** Work with nothing to push, finished as a landing: refused while the branch has commits to land or uncommitted changes. */
	private async landNoCode(sender: string, body: Body): Promise<Answer> {
		const me = this.liveOrRefuse(sender);
		const ahead = await this.landings.unlanded(sender);
		if (ahead) throw new Refused(`your branch has ${ahead} commit${ahead === 1 ? '' : 's'} the default branch lacks; send land without no_code to land them`);
		const changes = me.cwd ? await Repos.changes(me.cwd) : [];
		if (changes.length) throw new Refused(`uncommitted changes in your worktree; commit and land them, or remove them:\n${changes.slice(0, 10).join('\n')}`);
		const note = body.title + (body.body ? `. ${body.body}` : '');
		this.finish(sender, null, note, body.about ?? null, !!body.end, null, false, body.also ?? []);
		const now_ = this.bus.session(me.id);
		return {
			landed: note, closed: now_.finishing ? null : (body.end && body.about) || null,
			next: now_.finishing ? `you wait up for your followers (${unfinishedFollowers(this.bus.sessions(), sender).join(', ')}); the issue closes once they land`
				: !body.end ? 'carry on, and send land with end: true on your last piece'
				: me.keep_open ? 'your slot is kept open, so stay up for more work' : 'the bus ends your Session once you come to rest'
		};
	}

	/** The user sets a slot's leash and keep open, on the slot's record so every agent there has it; the slot is told. */
	private leash(sender: string, body: Body): Answer {
		if (sender !== USER) throw new Refused("only user sets a slot's leash");
		const last = this.slots.known(body.to);
		const fields: Partial<Session> = {};
		if (body.leash) fields.leash = body.leash;
		if (body.keep_open !== undefined) fields.keep_open = body.keep_open;
		this.bus.updateSession(last.id, fields);
		const s = this.bus.session(last.id);
		const said = (s.leash === 'gated' ? 'gated: ask the user before building and before landing' : 'free: build and land without asking first') +
			(s.keep_open ? '; kept open after landing' : '; ended once your work lands');
		this.bus.record(USER, body.to, 'message', { to: body.to, text: `Your leash is now ${said}. Follow it from your next step.` });
		return { to: body.to, leash: s.leash, keep_open: s.keep_open };
	}

	/** The user gives a slot a lead, or clears it; each slot it concerns is told in its own session, as the user, once at rest. */
	private async lead(sender: string, body: Body): Promise<Answer> {
		if (sender !== USER) throw new Refused("only user gives a slot its lead");
		return this.grantLead(body.to, body.lead ?? null);
	}

	/** Give a slot its lead, or clear it, as the user; a former lead waiting on its followers may finish now. */
	private async grantLead(to: string, lead: string | null): Promise<Answer> {
		const sender = USER;
		const body = lead ? { to, lead } : { to };
		const follower = this.slots.known(body.to);
		if (lead) {
			this.slots.known(lead);
			if (lead === body.to) throw new Refused(`${body.to} cannot lead itself`);
			if (leadsAtAnyDepth(this.bus.sessions(), body.to, lead)) throw new Refused(`${body.to} already leads ${lead}, so ${lead} cannot lead it`);
		}
		const was = follower.lead;
		if (was === lead) return { to: body.to, lead };
		this.bus.updateSession(follower.id, { lead });
		this.bus.record(USER, BUS, 'lead', body);
		if (was) {
			this.events.fire(body.to, 'lead_cleared', null, undefined, was);
			this.events.fire(was, 'follower_removed', null, undefined, body.to);
		}
		const held: Answer = {};
		if (lead) {
			this.events.fire(body.to, 'lead_given', null, undefined, lead);
			this.events.fire(lead, 'follower_added', null, undefined, body.to);
			for (const slot of [body.to, lead]) {
				const why = await this.wakeSlot(sender, slot);
				if (why) held[slot] = why;
			}
		}
		this.settle(was);
		return { to: body.to, lead, ...(Object.keys(held).length ? { held } : {}) };
	}

	private liveOrRefuse(slot: string): Session {
		const me = this.bus.liveAt(slot);
		if (!me) throw new Refused(`${slot} has no agent running`);
		return me;
	}

	/** The latest record of a slot the bus knows, or a refusal. */
	private knownSlot(slot: string): Session {
		const s = this.bus.latestAt(slot);
		if (!s) throw new Refused(`the bus knows no slot ${slot}`);
		return s;
	}

	private slotView(slot: string): Answer {
		const s = this.knownSlot(slot);
		const l = this.bus.landing(slot);
		return {
			slot, type: s.type, live: isLive(s), state: s.state, stage: s.stage, status: s.status, task: s.task, leash: s.leash, lead: s.lead,
			landing: l && { state: l.state, method: l.method, title: l.title, commit: l.commit, branch: l.branch, pr: l.pr, link: l.link, reason: l.reason, about: l.about },
			issues: this.bus.issues().filter((i) => i.holder === slot && i.state !== 'closed').map((i) => ({ issue: addressOfIssue(i), title: i.title })),
			properties: s.properties.map(({ name, value, link }) => ({ name, value, link })),
			badges: s.badges.map(({ name, label, tone }) => ({ name, label, tone }))
		};
	}

	private slotProperty(sender: string, b: Body): Answer {
		const s = this.knownSlot(b.slot);
		const properties = s.properties.filter((p) => p.name !== b.name);
		if (b.value !== undefined) {
			const at = s.properties.findIndex((p) => p.name === b.name);
			properties.splice(at < 0 ? properties.length : at, 0, { name: b.name, value: b.value, link: b.link ?? null, by: sender, at: now() });
		}
		this.bus.updateSession(s.id, { properties });
		return { slot: b.slot, properties: properties.map(({ name, value, link }) => ({ name, value, link })) };
	}

	private slotBadge(sender: string, b: Body): Answer {
		const s = this.knownSlot(b.slot);
		const badges = s.badges.filter((x) => x.name !== b.name);
		if (b.label !== undefined) {
			const at = s.badges.findIndex((x) => x.name === b.name);
			badges.splice(at < 0 ? badges.length : at, 0, { name: b.name, label: b.label, tone: b.tone, by: sender, at: now() });
		}
		this.bus.updateSession(s.id, { badges });
		return { slot: b.slot, badges: badges.map(({ name, label, tone }) => ({ name, label, tone })) };
	}

	private slotList(body: Body): Answer {
		const slots = latestPerSlot(this.bus.sessions())
			.filter((s) => (!body.track || s.track === body.track) && (!body.repo || s.repo === body.repo) && (!body.live || isLive(s)))
			.sort((a, b) => (slotOf(a)! < slotOf(b)! ? -1 : 1));
		return {
			slots: slots.map((s) => ({
				slot: slotOf(s), type: s.type, live: isLive(s), state: s.state, stage: s.stage, task: s.task, status: s.status, status_at: s.status_at,
				leash: s.leash, keep_open: s.keep_open, lead: s.lead, waiting_on_sean: !!openAsk(this.bus.messages(), slotOf(s)!),
				parent: s.parent, started: s.started, ended: s.ended
			}))
		};
	}

	private history(body: Body): Answer {
		const about = (m: Message) => m.body.about === body.about || m.body.issue === body.about;
		const found = this.bus
			.messages()
			.filter((m) => (!body.with || m.from === body.with || m.to === body.with) && (!body.about || about(m)) && (!body.unread || !m.delivered));
		return { messages: found.slice(-body.limit).map((m) => ({ id: m.id, at: m.at, from: m.from, to: m.to, type: m.type, body: m.body, delivered: m.delivered })) };
	}

	private async read(sender: string, allowed: Allowed): Promise<Answer> {
		const pending = this.bus.pending(sender);
		this.bus.deliver(sender, pending.map((m) => m.id), now());
		const out: Answer = {
			messages: pending.filter((m) => m.type !== CATALOG).map((m) => ({ id: m.id, from: m.from, type: m.type, body: m.body, at: m.at }))
		};
		if (pending.some((m) => m.type === CATALOG)) out.catalog = (await this.catalogs.current(allowed)).render();
		return out;
	}
}
