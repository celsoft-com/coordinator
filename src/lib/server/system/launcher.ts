/** Starting agents in their lanes, adopting existing worktrees as lanes, and stopping agents. */

import { randomBytes, randomUUID } from 'node:crypto';
import type { AgentType } from '../agentTypes';
import { tokenHash, type Bus } from '../bus';
import { HerdrError, type HerdrService } from '../herdr';
import { prepare, type Launch } from '../launch';
import { get } from '../log';
import { address, keyOk, now, Refused, SEAN, sessionAddress, session as makeSession, type Session } from '../model';
import { Repos } from '../repos';
import type { Catalogs } from './catalog';
import type { Config } from './config';

const LOG = get('launcher');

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

	/** Start an agent in a new lane: repo plus lane, unique among live agents, since the lane names its branch. */
	async start(typeName: string, lane: string, task: string, parent: string, repo?: string | null): Promise<Session> {
		const kind = this.typeNamed(typeName);
		lane = laneOk(lane);
		const starter = parent !== SEAN ? this.bus.liveAt(parent) : null;
		repo = await this.repoOk(repo || starter?.repo || null);
		this.free(address(repo, lane));
		const session = makeSession({ id: randomUUID(), key: lane, type: kind.name, parent, task, repo, cwd: this.worktree(repo, lane) });
		const [launch, token] = await this.prepare(kind, session, false);
		this.bus.addSession({ ...session, token });
		if (this.launches) {
			try {
				const pane = await this.herdr.launchInWorktree(this.checkout(repo), repo, lane, session.cwd!, launch.command);
				this.bus.updateSession(session.id, { pane });
			} catch (e) {
				if (e instanceof HerdrError) this.failed(session, e);
				throw e;
			}
		}
		return this.bus.session(session.id);
	}

	/** Record a worktree already at its lane's place, on its lane's branch, as a lane with no agent running. */
	async adopt(typeName: string, lane: string, task: string, parent: string, repo: string): Promise<Session> {
		const kind = this.typeNamed(typeName);
		lane = laneOk(lane);
		repo = await this.repoOk(repo);
		const laneAddress = address(repo, lane);
		if (this.bus.lane(laneAddress)) throw new Refused(`the bus already knows ${laneAddress}`);
		const path = this.worktree(repo, lane);
		if ((await Repos.branchAt(path)) !== lane) throw new Refused(`no worktree of ${repo} on branch ${lane} at ${path}`);
		return this.bus.addSession({
			id: randomUUID(), key: lane, type: kind.name, parent, task, repo, cwd: path, state: 'stopped', ended: now(), adopted: true
		});
	}

	async stop(laneAddress: string): Promise<void> {
		const target = this.bus.liveAt(laneAddress);
		if (!target) throw new Refused(`no agent is running at ${laneAddress}`);
		const pane = this.launches ? await this.herdr.running(target.id) : null;
		if (!pane) {
			this.bus.updateSession(target.id, { ended: now(), state: 'stopped' });
			return;
		}
		void this.end(target.id, pane.id);
	}

	// What starting and bringing a lane back up share

	/** Write the Session's launch files and claude command; its token, hashed for the bus. */
	async prepare(kind: AgentType, session: Session, resume: boolean, note?: string): Promise<[Launch, string]> {
		const token = randomBytes(32).toString('base64url');
		// Sean answers the agents he starts himself from his phone, so they run with Remote Control when his setting says so.
		const remote = session.parent === SEAN && this.config.current().remote_control_for_sean;
		const task = note ? `${note}\n\nYour task was: ${session.task}` : session.task;
		const launch = prepare(kind, {
			id: session.id, key: session.key, token, busUrl: this.busUrl, state: this.state, task, parent: session.parent,
			catalog: (await this.catalogs.current()).render(false), remoteControl: remote, resume, repo: session.repo, worktree: session.cwd
		});
		return [launch, tokenHash(token)];
	}

	failed(session: Session, error: Error): never {
		LOG.warning('start of %s failed: %s', sessionAddress(session), error.message);
		this.bus.updateSession(session.id, { ended: now(), state: 'failed', status: `start failed: ${error.message}` });
		throw new Refused(`could not start ${sessionAddress(session)}: ${error.message}`);
	}

	typeOf(session: Session): AgentType {
		return this.typeNamed(session.type);
	}

	checkout(repo: string): string {
		return Repos.path(this.config.developmentPath(), repo);
	}

	worktree(repo: string, lane: string): string {
		return Repos.worktree(this.config.developmentPath(), lane, repo);
	}

	private typeNamed(name: string | null): AgentType {
		const kind = this.types[name ?? ''];
		if (!kind) throw new Refused(`unknown Agent Type '${name}'; known: ${Object.keys(this.types).join(', ')}`);
		return kind;
	}

	private async repoOk(repo: string | null): Promise<string> {
		if (!repo) throw new Refused('name the repo to start it in, as org/repo');
		const known = await this.catalogs.repoList();
		if (!known.includes(repo)) throw new Refused(`no repo ${repo}; known: ${known.join(', ') || 'none'}`);
		if (!(await this.catalogs.repos.hasCommits(this.config.developmentPath(), repo)))
			throw new Refused(`${repo} has no commits yet, so there is no branch to make a worktree from; commit to it first`);
		return repo;
	}

	/** A lane has at most one live agent, since it is a branch and its worktree. */
	private free(laneAddress: string): void {
		const clash = this.bus.liveAt(laneAddress);
		if (clash) throw new Refused(`${laneAddress} already has an agent running (Session ${clash.id}); choose another lane`);
	}

	private async end(id: string, pane: string): Promise<void> {
		try {
			await this.herdr.end(pane);
		} catch (e) {
			if (!(e instanceof HerdrError)) LOG.exception(e, 'stopping %s', id);
		}
		this.bus.updateSession(id, { ended: now(), state: 'stopped' });
	}
}

function laneOk(lane: string): string {
	try {
		return keyOk(lane);
	} catch (e) {
		throw new Refused(`lane '${lane}': ${(e as Error).message}`);
	}
}
