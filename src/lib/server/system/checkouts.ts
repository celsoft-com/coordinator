/** Checkouts: each kept repo's main checkout, kept on origin's default branch after its work lands. One that cannot be
 * fast-forwarded is held here, in memory, told to the user, shown in the page's banner, and retried each minute until it is
 * current; a restart checks every repo again. */

import type { Bus } from '../bus';
import { get } from '../log';
import { Repos } from '../repos';
import type { StaleCheckout } from '../../view';

const LOG = get('checkouts');
export const RETRY_MS = 60_000;

export interface CheckoutHooks {
	/** Tell the user something about a repo's checkout. */
	tell(text: string): Promise<void>;
	/** A checkout that was stuck is current again, at commit. */
	current(repo: string, commit: string): void;
}

export class Checkouts {
	hooks: CheckoutHooks = { tell: async () => {}, current: () => {} };
	/** Told each time a repo's checkout is found current, such as after a landing's fast-forward, so what is read from it is read again. */
	onSynced: (repo: string) => void = () => {};
	private stuck = new Map<string, StaleCheckout>();
	private queues = new Map<string, Promise<unknown>>();

	constructor(
		readonly bus: Bus,
		readonly git: Repos
	) {}

	/** What keeps the repo's checkout behind origin, or null when it is current or was never found stuck. */
	get(repo: string): StaleCheckout | null {
		return this.stuck.get(repo) ?? null;
	}

	/** Fast-forward the repo's checkout to commit, or to origin's default branch as the clone last fetched it; what stops it,
	 * or null. The user is told when it becomes stuck, when the reason changes, and when it is current again. */
	sync(name: string, commit?: string): Promise<StaleCheckout | null> {
		const next = (this.queues.get(name) ?? Promise.resolve()).then(() => this.attempt(name, commit));
		this.queues.set(name, next.catch(() => {}));
		return next;
	}

	private async attempt(name: string, commit?: string): Promise<StaleCheckout | null> {
		const repo = this.bus.repo(name);
		if (!repo) {
			this.stuck.delete(name);
			return null;
		}
		const base = repo.default_branch;
		const to = commit ?? (await this.git.rev(repo.path, `refs/remotes/origin/${base}`));
		if (!to) return null;
		const was = this.stuck.get(name);
		const now = await this.git.fastForward(repo.path, base, to);
		if (!now) this.onSynced(name);
		if (now) {
			this.stuck.set(name, now);
			if (was?.why !== now.why)
				await this.hooks.tell(`${name}'s ${base} checkout at ${now.at} is ${now.behind} behind origin and was not fast-forwarded: ${now.why}. ${now.fix} The bus retries every minute.`);
		} else if (was) {
			this.stuck.delete(name);
			await this.hooks.tell(`${name}'s ${base} checkout at ${was.at} is current again, at ${to.slice(0, 7)}.`);
			this.hooks.current(name, to);
		}
		return now;
	}

	/** Check every repo once, then retry the stuck ones each minute. */
	async run(stop: () => boolean): Promise<void> {
		for (const r of this.bus.repos() ?? []) await this.sync(r.repo).catch((e) => LOG.exception(e, `checking ${r.repo}'s checkout failed`));
		while (!stop()) {
			await new Promise((r) => setTimeout(r, RETRY_MS));
			for (const name of [...this.stuck.keys()]) await this.sync(name).catch((e) => LOG.exception(e, `retrying ${name}'s checkout failed`));
		}
	}
}
