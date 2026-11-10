/** Starting agents in their slots on a track, adopting existing worktrees as slots, and stopping agents. */

import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { startable, type AgentType } from '../agentTypes';
import { tokenHash, type Bus } from '../bus';
import { HerdrError, WorktreeBusy, type HerdrService } from '../herdr';
import { prepare, type Launch } from '../launch';
import type { Resolved } from './skills';
import { get } from '../log';
import { followersOf, now, Refused, USER, slotName, slotOf, trackOk, session as makeSession, type Leash, type Session } from '../model';
import { Repos } from '../repos';
import { fill } from '../../schemas/profiles';
import { variables } from './events';
import { caseClash } from '../../schemas/track';
import type { Catalogs } from './catalog';
import type { Config } from './config';

const LOG = get('launcher');
const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);

export class Launcher {
	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly config: Config,
		readonly catalogs: Catalogs,
		readonly types: Record<string, AgentType>,
		readonly state: string,
		public busUrl: string,
		public launches = true
	) {}

	/** What a repo's profile gives an agent of the type: set by the system once its skills service exists. */
	profile: (repo: string | null, kind: AgentType, extra: string | null) => Resolved = () => ({ profile: null, skills: [], handlers: {}, reminders: [] });
	/** An agent of the type is launching in the slot: set by the system to fire agent_started. */
	launching: (slot: string, kind: AgentType) => void = () => {};

	/** Start an agent on a track, in its repo's slot: unique among live agents, since the track names the slot's branch. */
	async start(
		typeName: string, track: string, task: string, parent: string, repo?: string | null, leash: Leash = 'gated', keepOpen = false,
		lead: string | null = null, profile: string | null = null
	): Promise<Session> {
		const kind = this.startableType(typeName);
		({ repo, track } = await this.startable(typeName, track, parent, repo));
		// A slot's Properties and Badges are the slot's, kept for the next agent that drives it.
		const before = this.bus.latestAt(slotName(repo, track));
		const session = makeSession({
			id: randomUUID(), track, type: kind.name, profile, parent, task, repo, cwd: this.worktree(repo, track), leash, keep_open: keepOpen, lead,
			properties: before?.properties ?? [], badges: before?.badges ?? []
		});
		const [launch, token] = await this.prepare(kind, session, false);
		this.bus.addSession({ ...session, token });
		if (this.launches) {
			try {
				const pane = await this.herdr.launchInWorktree(this.checkout(repo), track, session.cwd!, launch.command);
				this.bus.updateSession(session.id, { pane });
				await this.seedSecrets(session);
			} catch (e) {
				if (e instanceof HerdrError) this.failed(session, e);
				throw e;
			}
		}
		return this.bus.session(session.id);
	}

	/** Where a start would go, its repo, track, and slot, checked as start checks it, without starting anything. */
	async startable(typeName: string, track: string, parent: string, repo?: string | null): Promise<{ repo: string; track: string; slot: string }> {
		this.startableType(typeName);
		track = checkedTrack(track);
		const starter = parent !== USER ? this.bus.liveAt(parent) : null;
		repo = await this.repoOk(repo || starter?.repo || null);
		const slot = slotName(repo, track);
		this.free(slot);
		await this.trackFits(repo, track);
		await this.inPlace(repo, track);
		return { repo, track, slot };
	}

	/** Record a worktree already at its slot's place, on its track's branch, as a slot with no agent running: a slot new to the
	 * bus, or a known one whose agent is not running, its latest record replaced. With session, the slot is recorded under that
	 * Claude Session, so bringing it up resumes its conversation; else it comes up fresh. It only records. */
	async adopt(typeName: string, track: string, task: string, parent: string, repo: string, claudeSession?: string): Promise<Session> {
		const kind = this.startableType(typeName);
		track = checkedTrack(track);
		repo = (await this.catalogs.repos.known(repo)).repo;
		const slot = slotName(repo, track);
		const live = this.bus.liveAt(slot);
		if (live && live.id !== claudeSession) throw new Refused(`${slot} has an agent running (Session ${live.id}); stop it first, then adopt again`);
		const other = claudeSession ? this.bus.find({ id: claudeSession }) : null;
		if (other && slotOf(other) !== slot) throw new Refused(`Claude Session ${claudeSession} is already ${slotOf(other) ?? 'the console'}'s on the bus`);
		await this.trackFits(repo, track);
		const path = await this.inPlace(repo, track);
		if ((await Repos.branchAt(path)) !== track)
			throw new Refused(`no worktree of ${repo} on branch ${track} at ${path}; make one there with git worktree add, or start the slot instead`);
		const before = this.bus.latestAt(slot);
		if (before?.adopted) this.bus.forget(new Set([before.id]), null);
		return this.bus.addSession({
			id: claudeSession ?? randomUUID(), track, type: kind.name, parent, task, repo, cwd: path, state: 'stopped', ended: now(),
			adopted: !claudeSession, properties: before?.properties ?? [], badges: before?.badges ?? []
		});
	}

	/** The slot's place, refused while the track's branch is checked out somewhere else, which the bus would never find. */
	private async inPlace(repo: string, track: string): Promise<string> {
		const path = this.worktree(repo, track);
		const at = await this.catalogs.repos.git.checkedOut(this.checkout(repo), track);
		if (at && real(at) !== real(path))
			throw new Refused(
				`branch ${track} of ${repo} is checked out at ${at}, not at its slot's place; move it there with ` +
					`mkdir -p ${dirname(path)} && git -C ${at} worktree move ${at} ${path} (a Claude conversation started there is kept in ` +
					'Claude\'s projects folder under the old folder\'s name, so once that Claude has ended, move its file to the new ' +
					'folder\'s name before resuming it), then try again'
			);
		return path;
	}

	/** End the slot's agent: stopped, or paused when the throttle ends it to bring it back later. Done waits for it to end. */
	async stop(slot: string, state: Ended = 'stopped', done = false): Promise<void> {
		const target = this.bus.liveAt(slot);
		if (!target) throw new Refused(`no agent is running at ${slot}`);
		const pane = this.launches ? await this.herdr.running(target.id) : null;
		if (!pane) {
			this.bus.updateSession(target.id, { ended: now(), state });
			return;
		}
		const ending = this.end(target.id, pane.id, state);
		if (done) await ending;
	}

	// What starting and bringing a slot back up share

	/** Write the Session's launch files and claude command; its token, hashed for the bus. */
	async prepare(kind: AgentType, session: Session, resume: boolean, note?: string): Promise<[Launch, string]> {
		const token = randomBytes(32).toString('base64url');
		const task = note && session.task ? `${note}\n\nYour task was: ${session.task}` : (note ?? session.task);
		const profile = this.profile(session.repo, kind, session.profile);
		const slot = slotOf(session);
		if (slot) this.launching(slot, kind);
		const launch = prepare(kind, {
			id: session.id, track: session.track, token, busUrl: this.busUrl, state: this.state, task, parent: session.parent,
			catalog: (await this.catalogs.current(kind.messages)).render(false), resume, repo: session.repo, worktree: session.cwd,
			leash: session.leash, keepOpen: session.keep_open, lead: session.lead, plugins: session.repo ? this.config.agentPlugins() : [], info: this.config.info(),
			followers: session.repo ? followersOf(this.bus.sessions(), slotOf(session)!) : [],
			skills: profile.skills, started: (profile.handlers.agent_started ?? []).map((t) => (slot ? fill(t, variables(slot, session, this.config.info().user.name)) : t))
		});
		return [launch, tokenHash(token)];
	}

	failed(session: Session, error: Error): never {
		LOG.warning('start of %s failed: %s', slotOf(session), error.message);
		this.bus.updateSession(session.id, { ended: now(), state: 'failed', status: `start failed: ${error.message}` });
		const way = error instanceof WorktreeBusy
			? `; to take one over that the bus did not start, adopt ${slotOf(session)} with session: its id, then stop and resume the slot`
			: '';
		throw new Refused(`could not start ${slotOf(session)}: ${error.message}${way}`);
	}

	typeOf(session: Session): AgentType {
		return this.typeNamed(session.type);
	}

	checkout(repo: string): string {
		return this.catalogs.repos.checkout(repo);
	}

	/** The slot's worktree starts with a copy of its repo's .env.secrets; a failure is logged, never a failed start. */
	async seedSecrets(session: Session): Promise<void> {
		try {
			if (await this.catalogs.repos.seedSecrets(session.repo!, session.cwd!)) LOG.info('copied %s\'s .env.secrets into %s', session.repo, slotOf(session));
		} catch (e) {
			LOG.warning('could not copy %s\'s .env.secrets into %s: %s', session.repo, slotOf(session), (e as Error).message);
		}
	}

	worktree(repo: string, track: string): string {
		return Repos.worktree(this.config.developmentPath(), track, repo);
	}

	private startableType(name: string): AgentType {
		const kind = this.typeNamed(name);
		if (!startable(kind)) throw new Refused(`the server runs the ${kind.name} itself; it is never started by a message`);
		return kind;
	}

	typeNamed(name: string | null): AgentType {
		const kind = this.types[name ?? ''];
		if (!kind) throw new Refused(`unknown Agent Type '${name}'; known: ${Object.keys(this.types).join(', ')}`);
		return kind;
	}

	private async repoOk(repo: string | null): Promise<string> {
		if (!repo) throw new Refused('name the repo to start it in, as org/repo');
		await this.catalogs.repos.known(repo);
		if (!(await this.catalogs.repos.git.hasCommits(this.checkout(repo))))
			throw new Refused(`${repo} has no commits yet, so there is no branch to make a worktree from; commit to it first`);
		return repo;
	}

	/** A track the repo's git and the disk can hold beside what is there: not the default branch, not one differing only by
	 * case from a known track or branch (one folder and one ref on macOS), and not a branch above or below another, which git
	 * cannot hold together. */
	private async trackFits(repo: string, track: string): Promise<void> {
		const kept = await this.catalogs.repos.known(repo);
		const lower = track.toLowerCase();
		if (lower === kept.default_branch.toLowerCase())
			throw new Refused(`${track} is the default branch of ${repo}, where no agent works; name a track of its own`);
		const branches = await this.catalogs.repos.git.branchNames(kept.path);
		const other = caseClash(track, [...this.bus.sessions().map((s) => s.track), ...branches]);
		if (other) throw new Refused(`${track} differs from ${other} only by case, and macOS holds them as one; name it ${other} or something else`);
		const nested = branches.find((b) => b.toLowerCase().startsWith(lower + '/') || lower.startsWith(b.toLowerCase() + '/'));
		if (nested) throw new Refused(`${repo} has a branch ${nested}, and git cannot hold ${track} beside it; name another track`);
	}

	/** A slot has at most one live agent, since it is a branch and its worktree. */
	private free(slot: string): void {
		const clash = this.bus.liveAt(slot);
		if (clash) throw new Refused(`${slot} already has an agent running (Session ${clash.id}); choose another track`);
	}

	private async end(id: string, pane: string, state: Ended): Promise<void> {
		try {
			await this.herdr.end(pane);
		} catch (e) {
			if (!(e instanceof HerdrError)) LOG.exception(e, 'stopping %s', id);
		}
		this.bus.updateSession(id, { ended: now(), state });
	}
}

type Ended = 'stopped' | 'paused';

function checkedTrack(track: string): string {
	try {
		return trackOk(track);
	} catch (e) {
		throw new Refused(`track '${track}': ${(e as Error).message}`);
	}
}
