/** The user's console: one Claude Session the server keeps running, always, in an empty folder of its own and
 * outside any slot. Its Port speaks as user, within its Agent Type's Message Types, so it can do no more than the Web Page. */

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Bus } from '../bus';
import { HerdrError, type HerdrService } from '../herdr';
import { get } from '../log';
import { cmp, CONSOLE, isLive, now, type Session } from '../model';
import type { Config } from './config';
import type { Launcher } from './launcher';

const LOG = get('console');
const EVERY_MS = 15_000;
/** How long to wait after a failed try before trying again, since each step may wait a minute for Claude. */
const RETRY_MS = 5 * 60_000;

/** What a fresh console is first asked, so the user finds it introduced and up to date when they open it. */
export const INTRO =
	'Introduce yourself to the user in two or three lines: you are their console for the coordinator, and you can do on the bus ' +
	'only what their Web Page can. Then sum up the bus now: what is running, anything blocked or waiting on them, open issues, ' +
	'and unread Messages (look, but leave them unread).';

export class Console {
	private busy = false;
	private failedAt = 0;

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly launcher: Launcher,
		readonly config: Config,
		readonly state: string,
		/** Its Session's title and track: a Sandbox's names itself apart from the live one. */
		readonly name: string = CONSOLE
	) {}

	get folder(): string {
		return join(this.state, CONSOLE);
	}

	/** The latest console Session, live or not. */
	latest(): Session | null {
		const all = this.bus.sessions().filter((s) => s.type === CONSOLE && !s.repo);
		return all.length ? all.reduce((a, b) => (cmp(b.started, a.started) >= 0 ? b : a)) : null;
	}

	/** One pass: bring the console up when it should run and does not, or end it when the user turned it off. */
	async keep(): Promise<void> {
		if (this.busy || !this.launcher.launches) return;
		const last = this.latest();
		const wanted = this.config.current().console;
		if (wanted && last && isLive(last)) return;
		if (!wanted && !(last && isLive(last))) return;
		if (wanted && Date.now() - this.failedAt < RETRY_MS) return;
		this.busy = true;
		try {
			if (!wanted) await this.end(last!);
			else if (!(await this.bringUp(last))) {
				this.failedAt = Date.now();
				LOG.warning('could not bring the console up; trying again in %d minutes', RETRY_MS / 60_000);
			}
		} finally {
			this.busy = false;
		}
	}

	private async bringUp(last: Session | null): Promise<boolean> {
		mkdirSync(this.folder, { recursive: true });
		const steps: [string, () => Promise<boolean>][] = last
			? [['reconnect', () => this.reconnect(last)], ['resume', () => this.resume(last)], ['fresh', () => this.fresh(last)]]
			: [['fresh', () => this.fresh(null)]];
		for (const [name, step] of steps) {
			try {
				if (await step()) {
					LOG.info('the console is up: %s', name);
					return true;
				}
			} catch (e) {
				if (!(e instanceof HerdrError)) throw e;
				LOG.warning('bringing the console up, %s failed: %s', name, e.message);
			}
		}
		return false;
	}

	private async reconnect(last: Session): Promise<boolean> {
		const pane = await this.herdr.running(last.id);
		if (pane) this.bus.updateSession(last.id, { ended: null, pane: pane.id, state: pane.state });
		return !!pane;
	}

	private async resume(last: Session): Promise<boolean> {
		const [launch, token] = await this.launcher.prepare(this.launcher.typeNamed(CONSOLE), last, true);
		this.bus.updateSession(last.id, { token, ended: null, state: 'starting', status: null });
		return this.started(last.id, launch.command);
	}

	private async fresh(last: Session | null): Promise<boolean> {
		if (last && isLive(this.bus.session(last.id))) this.bus.updateSession(last.id, { ended: now(), state: 'gone' });
		const session: Session = {
			id: randomUUID(), track: this.name, type: CONSOLE, profile: null, parent: null, task: INTRO, repo: null, cwd: this.folder,
			pane: null, workspace: null, token: null, state: 'starting', stage: 'planning', status: null, status_at: null, started: now(), ended: null, idle_since: null, turns: 0,
			adopted: false, leash: 'gated', keep_open: true, landed_at: null, lead: null, finishing: null
		};
		const [launch, token] = await this.launcher.prepare(this.launcher.typeNamed(CONSOLE), session, false);
		this.bus.addSession({ ...session, token });
		return this.started(session.id, launch.command);
	}

	private async started(id: string, command: string[]): Promise<boolean> {
		const pane = await this.herdr.launchInFolder(this.folder, this.name, command);
		this.bus.updateSession(id, { pane });
		if (await this.herdr.waitFor(pane, id)) return true;
		this.bus.updateSession(id, { ended: now(), state: 'failed', status: 'did not come up' });
		return false;
	}

	private async end(live: Session): Promise<void> {
		const pane = await this.herdr.running(live.id);
		if (pane) await this.herdr.end(pane.id);
		this.bus.updateSession(live.id, { ended: now(), state: 'stopped' });
	}

	async run(stop: () => boolean): Promise<void> {
		while (!stop()) {
			try {
				await this.keep();
			} catch (e) {
				LOG.exception(e, 'keeping the console up failed');
			}
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
