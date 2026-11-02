/** Cleaning up a Session from the trash can: stop it, close its tab, delete its worktree and branch, and forget it, in that order. */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { BUS, isLive, now, Refused, SEAN, sessionAddress, type Session } from '../model';
import { Repos } from '../repos';
import type { Issues } from './issues';
import type { Launcher } from './launcher';

const LOG = get('cleanup');

/** In the order they run. */
export const STEPS = ['stop', 'close', 'worktree', 'branch', 'forget'] as const;
export type Step = (typeof STEPS)[number];

export const LABELS: Record<Step, string> = {
	stop: 'Stop Claude', close: 'Close its tab', worktree: 'Delete the worktree', branch: 'Delete the branch', forget: 'Forget it'
};
const NOT_BY_DEFAULT = new Set<Step>(['branch']);

/** What can be cleaned up for a Session, which steps are ticked to start with, and what deleting would lose. */
export interface Preview {
	session: string;
	label: string;
	steps: { step: Step; label: string; ticked: boolean }[];
	changes: string[];
	unpushed: string[];
}

export class Cleanup {
	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly launcher: Launcher,
		readonly issues: Issues
	) {}

	async preview(id: string): Promise<Preview> {
		const s = this.sessionOf(id);
		const hasLane = !!s.repo;
		return {
			session: s.id,
			label: sessionAddress(s) ?? s.key,
			steps: stepsFor(s).map((step) => ({ step, label: LABELS[step], ticked: !NOT_BY_DEFAULT.has(step) })),
			changes: hasLane && s.cwd ? await Repos.changes(s.cwd) : [],
			unpushed: hasLane ? await this.launcher.catalogs.repos.unpushed(this.launcher.config.developmentPath(), s.repo!, s.key) : []
		};
	}

	async run(id: string, chosen: unknown[], wait = false): Promise<{ cleaning: string; steps: Step[] }> {
		const s = this.sessionOf(id);
		const unknown = chosen.find((c) => !(STEPS as readonly unknown[]).includes(c));
		if (unknown !== undefined) throw new Refused(`unknown cleanup step: '${String(unknown)}' is not a valid Step`);
		const steps = stepsFor(s).filter((step) => chosen.includes(step));
		if (!steps.length) throw new Refused('choose at least one cleanup step');
		const work = this.runSteps(s, steps);
		if (wait) await work;
		else void work;
		return { cleaning: sessionAddress(s) ?? s.id, steps };
	}

	private async runSteps(s: Session, steps: Step[]): Promise<void> {
		// Only the pane Herdr says runs this very Session: a stored pane id may since hold another Claude, even this one's cleaner.
		const pane = this.launcher.launches ? await this.herdr.running(s.id) : null;
		for (const step of steps) {
			try {
				await this[step](s, pane?.id ?? null);
			} catch (e) {
				const why = (e as Error).message;
				LOG.warning('cleaning up %s, %s failed: %s', sessionAddress(s) ?? s.id, LABELS[step], why);
				if (step !== 'forget' && this.bus.find({ id: s.id })) this.bus.updateSession(s.id, { status: `cleanup stopped at ${LABELS[step]}: ${why}` });
				return;
			}
		}
	}

	private async stop(s: Session, pane: string | null): Promise<void> {
		if (pane) await this.herdr.end(pane, undefined, false);
		if (this.bus.find({ id: s.id }) && isLive(this.bus.session(s.id))) this.bus.updateSession(s.id, { ended: now(), state: 'stopped' });
	}

	private async close(_s: Session, pane: string | null): Promise<void> {
		if (pane) await this.herdr.close(pane);
	}

	private async worktree(s: Session, _pane: string | null): Promise<void> {
		if (this.launcher.launches) await this.herdr.removeWorktree(this.launcher.checkout(s.repo!), s.repo!, s.key, true);
	}

	private async branch(s: Session, _pane: string | null): Promise<void> {
		await this.launcher.catalogs.repos.deleteBranch(this.launcher.config.developmentPath(), s.repo!, s.key);
	}

	/** Release the issues the lane holds, tell every lane it exchanged messages with, then remove it and its messages. An
	 * older Session of a lane a newer one holds is only its own record: the lane, its messages, and its issues stay. */
	private async forget(s: Session, _pane: string | null): Promise<void> {
		const lane = sessionAddress(s);
		if (lane && this.bus.sessions().some((o) => o.id !== s.id && o.started > s.started && sessionAddress(o) === lane)) {
			this.bus.forget(new Set([s.id]), null);
			return;
		}
		if (lane) {
			for (const issue of this.issues.find(null, null, lane)) this.issues.release(lane, `${issue.repo}#${issue.slug}`);
			const messages = this.bus.snapshot().messages;
			const others = new Set([...messages.filter((m) => m.to === lane).map((m) => m.from), ...messages.filter((m) => m.from === lane).map((m) => m.to)]);
			for (const other of [...others].filter((o) => ![lane, SEAN, BUS].includes(o)).sort())
				this.bus.record(BUS, other, 'message', {
					to: other,
					text: `Sean cleaned up the lane ${lane} and removed it: messages to it are refused now, and its messages are gone.`
				});
		}
		const ids = new Set([...this.bus.sessions().filter((x) => lane && sessionAddress(x) === lane).map((x) => x.id), s.id]);
		this.bus.forget(ids, lane);
	}

	private sessionOf(id: string): Session {
		const found = this.bus.find({ id });
		if (!found) throw new Refused(`no Session ${id}`);
		return found;
	}
}

function stepsFor(s: Session): Step[] {
	return s.repo ? [...STEPS] : ['stop', 'close', 'forget'];
}
