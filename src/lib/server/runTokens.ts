/** Run Tokens: one for each Landing Script run, made as it starts and forgotten as it exits, never written to disk. Each acts
 * as the user on the bus, and says which run sent what (its via). */

import { randomBytes, timingSafeEqual } from 'node:crypto';

export class RunTokens {
	private live = new Map<string, string>();

	/** A new token for a run, named by its via, such as `acme/web Before landing for acme/web@fix`. */
	issue(via: string): string {
		const token = randomBytes(24).toString('base64url');
		this.live.set(token, via);
		return token;
	}

	end(token: string): void {
		this.live.delete(token);
	}

	/** The run a token belongs to, while it runs; null for any other token. */
	via(token: string | null | undefined): string | null {
		if (!token) return null;
		const given = Buffer.from(token);
		for (const [t, via] of this.live) {
			const mine = Buffer.from(t);
			if (mine.length === given.length && timingSafeEqual(mine, given)) return via;
		}
		return null;
	}
}
