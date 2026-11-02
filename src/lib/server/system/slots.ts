/** Slots: one repo's place on a track, which outlasts any one Session driving it. The bus brings a slot it knows back up when
 * a Message or a resume needs it, taking the first step that works. */

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { isLive, now, Refused, slotOf, type Session } from '../model';
import { LANDED, PLANNING } from '../stages';
import type { Launcher } from './launcher';

const LOG = get('slots');
export const ADOPTED =
	'You were given this slot: its worktree and branch already existed before the bus knew it, and no agent has driven it on ' +
	'the bus. Work out where things stand from the branch, its commits, and the worktree, then carry on.';
export const RESTARTED =
	'You were restarted in your slot: the agent before you in this worktree ended and its conversation could not be ' +
	'resumed. Work out where things stand from the branch, its commits, and the worktree, then carry on.';

type Step = { name: string; run: (last: Session) => Promise<boolean> };

export class Slots {
	private busy = new Set<string>();

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly launcher: Launcher
	) {}

	known(slot: string): Session {
		const last = this.bus.latestAt(slot);
		if (!last) throw new Refused(`the bus has no record of the slot ${slot}`);
		return last;
	}

	/** Bring a known slot with no live agent back up, in the background unless wait; refused for a slot never known. */
	async bringUp(slot: string, wait = false): Promise<void> {
		const last = this.known(slot);
		if (this.bus.liveAt(slot) || !this.launcher.launches) return;
		if (this.busy.has(slot)) return;
		this.busy.add(slot);
		const work = this.run(last);
		if (wait) await work;
		else void work;
	}

	private async run(last: Session): Promise<void> {
		const slot = slotOf(last)!;
		try {
			for (const step of this.steps()) {
				try {
					if (await step.run(last)) {
						LOG.info('%s is back up: %s', slot, step.name);
						return;
					}
				} catch (e) {
					LOG.warning('bringing %s back up, %s failed: %s', slot, step.name, (e as Error).message);
				}
			}
			LOG.warning('could not bring %s back up', slot);
		} finally {
			this.busy.delete(slot);
		}
	}

	/** In order, each tried only when the one before did not bring the slot up. */
	steps(): Step[] {
		return [
			{ name: 'reconnect', run: (s) => this.reconnect(s) },
			{ name: 'resume', run: (s) => this.resume(s) },
			{ name: 'fresh', run: (s) => this.fresh(s) }
		];
	}

	/** Its Claude Session is still running somewhere in Herdr: it is simply ours again. */
	async reconnect(last: Session): Promise<boolean> {
		const pane = await this.herdr.running(last.id);
		if (pane) this.bus.updateSession(last.id, { ended: null, pane: pane.id, state: pane.state, landed_at: null });
		return !!pane;
	}

	/** Its own conversation, resumed in its worktree: an empty pane there, else a new tab. An adopted slot has none. */
	async resume(last: Session): Promise<boolean> {
		if (last.adopted) return false;
		const [launch, token] = await this.launcher.prepare(this.launcher.typeOf(last), last, true);
		this.bus.updateSession(last.id, { token, ended: null, state: 'starting', status: null, landed_at: null, stage: afterLanding(last) });
		return this.started(last, launch.command, last.id);
	}

	/** A new Claude Session in the slot, told it was restarted and to work out where things stand. Recreates the worktree
	 * from its branch, and clones the repo first, when either is gone. */
	async fresh(last: Session): Promise<boolean> {
		const development = this.launcher.config.developmentPath();
		const git = join(this.launcher.checkout(last.repo!), '.git');
		if (!(existsSync(git) && statSync(git).isDirectory())) await this.launcher.catalogs.repos.clone(development, last.repo!);
		if (isLive(this.bus.session(last.id))) this.bus.updateSession(last.id, { ended: now(), state: 'gone' });
		if (last.adopted) this.bus.forget(new Set([last.id]), null);
		const session: Session = {
			...last, id: randomUUID(), ended: null, state: 'starting', status: null, pane: null, started: now(), adopted: false, landed_at: null,
			stage: afterLanding(last)
		};
		const [launch, token] = await this.launcher.prepare(this.launcher.typeOf(session), session, false, last.adopted ? ADOPTED : RESTARTED);
		this.bus.addSession({ ...session, token });
		return this.started(session, launch.command, session.id);
	}

	private async started(session: Session, argv: string[], claudeSession: string): Promise<boolean> {
		const pane = await this.herdr.relaunchInWorktree(this.launcher.checkout(session.repo!), session.repo!, session.track, session.cwd!, argv,
			new Set([session.id]));
		this.bus.updateSession(session.id, { pane });
		if (await this.herdr.waitFor(pane, claudeSession)) return true;
		this.bus.updateSession(session.id, { ended: now(), state: 'failed', status: 'did not come up' });
		return false;
	}
}

/** A slot brought back up keeps its stage, except that work after landing is new work. */
function afterLanding(last: Session): string {
	return last.stage === LANDED ? PLANNING : last.stage;
}
