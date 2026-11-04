/** Follower repos: a repo's slot on a lead's track brought up under that lead, by a new agent, or by leading or adopting what
 * is already there when asked. Every follower of a request is checked before any is touched, so a refusal changes nothing.
 * The user adds followers at once; a lead agent asks for its own, and its ask waits as a request until they answer it. */

import type { Bus } from '../bus';
import { fateOk, fateText, followerFate, type Fate } from '../../followers';
import { followerTask } from '../leads';
import { BUS, now, parseSlot, Refused, USER, type FollowerRequest } from '../model';
import { Repos } from '../repos';
import type { Launcher } from './launcher';

type Answer = Record<string, unknown>;

/** What bringing up followers asks of the rest of the system: messaging owns starting under the throttle and granting leads. */
export interface FollowerHooks {
	start(sender: string, body: Record<string, unknown>): Promise<Answer>;
	lead(follower: string, lead: string): Promise<Answer>;
	briefed(lead: string, follower: string): void;
}

export type Outcome = { repo: string; slot: string; outcome: 'started' | 'held' | 'led' | 'adopted' | 'follows' | 'failed'; reason?: string };

export const DEFAULT_TYPE = 'free';

export class Followers {
	hooks: FollowerHooks = { start: async () => ({}), lead: async () => ({}), briefed: () => {} };

	constructor(
		readonly bus: Bus,
		readonly launcher: Launcher
	) {}

	/** What each repo would get as the lead's follower, refused whole when any one cannot go ahead. */
	async check(lead: string, repos: string[], existing: boolean, type = DEFAULT_TYPE): Promise<Fate[]> {
		const track = parseSlot(lead)[1];
		const leadOf = (slot: string) => {
			const s = this.bus.latestAt(slot);
			return s ? s.lead : undefined;
		};
		const fates: Fate[] = [];
		for (const named of repos) {
			const repo = (await this.launcher.catalogs.repos.known(named)).repo;
			let fate = followerFate(repo, lead, leadOf);
			if (fate.kind === 'new' && (await Repos.branchAt(this.launcher.worktree(repo, track))) === track) fate = { ...fate, kind: 'worktree' };
			if (!fateOk(fate, existing)) throw new Refused(fateText(fate, lead).replace('if you make existing slots followers', 'with existing: true'));
			if (fate.kind === 'new' || fate.kind === 'worktree') await this.launcher.startable(type, track, USER, repo);
			fates.push(fate);
		}
		return fates;
	}

	/** Bring each checked follower up under the lead, in order; one that fails to launch is reported, and the rest go on. */
	async bring(sender: string, lead: string, fates: Fate[], task: string, type = DEFAULT_TYPE, issue?: { address: string; title: string } | null): Promise<Outcome[]> {
		const track = parseSlot(lead)[1];
		const told = followerTask(lead, task, issue);
		const out: Outcome[] = [];
		for (const f of fates) {
			try {
				if (f.kind === 'follows') out.push({ repo: f.repo, slot: f.slot, outcome: 'follows' });
				else if (f.kind === 'new') {
					const started = await this.hooks.start(sender, { type, track, task: told, repo: f.repo, lead });
					if (this.bus.latestAt(lead)) this.hooks.briefed(lead, f.slot);
					out.push({ repo: f.repo, slot: f.slot, outcome: started.held ? 'held' : 'started' });
				} else if (f.kind === 'existing') {
					await this.hooks.lead(f.slot, lead);
					out.push({ repo: f.repo, slot: f.slot, outcome: 'led' });
				} else if (f.kind === 'worktree') {
					await this.launcher.adopt(type, track, told, sender, f.repo);
					await this.hooks.lead(f.slot, lead);
					out.push({ repo: f.repo, slot: f.slot, outcome: 'adopted' });
				}
			} catch (e) {
				const reason = (e as Error).message;
				out.push({ repo: f.repo, slot: f.slot, outcome: 'failed', reason });
				this.bus.record(BUS, USER, 'message', { to: USER, text: `${f.slot} did not come up as ${lead}'s follower: ${reason}`, ...(issue ? { about: issue.address } : {}) });
			}
		}
		return out;
	}

	/** Check and bring up followers at once, as the user. */
	async add(lead: string, repo: string, task: string | undefined, type: string | undefined, existing: boolean): Promise<Outcome[]> {
		this.leadKnown(lead);
		const fates = await this.check(lead, [repo], existing, type);
		return this.bring(USER, lead, fates, task ?? defaultTask(lead), type);
	}

	/** A lead agent's ask for a follower of its own slot: checked now, and held for the user, who is told. */
	async request(sender: string, lead: string, repo: string, task: string | undefined, type: string | undefined, existing: boolean): Promise<FollowerRequest> {
		if (lead !== sender) throw new Refused(`you may ask for followers of your own slot, ${sender}, only; the user adds them to other slots`);
		this.leadKnown(lead);
		const [fate] = await this.check(lead, [repo], existing, type);
		if (this.bus.followerRequests().some((r) => r.state === 'pending' && r.lead === lead && r.repo === fate.repo))
			throw new Refused(`you already asked for ${fate.repo} as a follower; the user has not answered yet`);
		const request = this.bus.addFollowerRequest({ lead, repo: fate.repo, type: type ?? DEFAULT_TYPE, task: task ?? defaultTask(lead), existing });
		this.bus.record(BUS, USER, 'message', {
			to: USER,
			text: `${lead} asks for ${fate.repo} as its follower (request ${request.id}): ${fateText(fate, lead)} Approve or decline it on its page.`
		});
		return request;
	}

	/** The user's answer to a request: approving checks it again and runs it as theirs; a refusal leaves it pending. */
	async answer(sender: string, id: number, approve: boolean, note?: string): Promise<{ request: FollowerRequest; followers: Outcome[] }> {
		if (sender !== USER) throw new Refused("only user answers a follower request");
		const request = this.bus.followerRequests().find((r) => r.id === id);
		if (!request) throw new Refused(`no follower request ${id}`);
		if (request.state !== 'pending') throw new Refused(`follower request ${id} was already ${request.state}`);
		const followers = approve ? await this.add(request.lead, request.repo, request.task, request.type, request.existing) : [];
		const answered = this.bus.changeFollowerRequest(id, (r) => {
			r.state = approve ? 'approved' : 'declined';
			r.note = note ?? null;
			r.answered_at = now();
		});
		const said = approve ? `approved: ${followers.map((f) => `${f.slot} ${f.outcome}`).join(', ')}` : 'declined';
		this.bus.record(USER, request.lead, 'message', { to: request.lead, text: `The user ${said} your follower request for ${request.repo}${note ? `: ${note}` : '.'}` });
		return { request: answered, followers };
	}

	private leadKnown(lead: string): void {
		if (!this.bus.latestAt(lead)) throw new Refused(`the bus has no record of the slot ${lead}`);
	}
}

export function defaultTask(lead: string): string {
	return `Work in this repo on ${lead}'s track, as ${lead} directs.`;
}
