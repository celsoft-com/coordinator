/** Pairing the user's browser with the Web Page: one-time codes, 30-day cookies, CSRF tokens, and the token the user's own commands
 * act as user with: web/pairing.json, web/sessions.json, web/secret, and web/user-token, all private to their owner. */

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CODE_MINUTES = 10;
const CODE_TRIES = 5;
export const SESSION_DAYS = 30;
export const COOKIE = 'coord_session';
export const USER_TOKEN = 'user-token';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const seconds = () => Date.now() / 1000;

export class Auth {
	constructor(readonly folder: string) {}

	private read<T>(name: string, fallback: T): T {
		const path = join(this.folder, name);
		return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
	}

	private write(name: string, data: unknown): void {
		mkdirSync(this.folder, { recursive: true, mode: 0o700 });
		const path = join(this.folder, name);
		writeFileSync(path, JSON.stringify(data));
		chmodSync(path, 0o600);
	}

	newCode(): string {
		const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
		this.write('pairing.json', { hash: hash(code), expires: seconds() + CODE_MINUTES * 60, tries: 0 });
		return code;
	}

	redeem(code: string): string | null {
		const pairing = this.read<{ hash: string; expires: number; tries: number } | null>('pairing.json', null);
		if (!pairing || seconds() > pairing.expires) return null;
		const given = Buffer.from(hash(code.trim().toUpperCase()));
		if (given.length !== pairing.hash.length || !timingSafeEqual(given, Buffer.from(pairing.hash))) {
			pairing.tries += 1;
			if (pairing.tries >= CODE_TRIES) unlinkSync(join(this.folder, 'pairing.json'));
			else this.write('pairing.json', pairing);
			return null;
		}
		unlinkSync(join(this.folder, 'pairing.json'));
		const token = randomBytes(32).toString('base64url');
		const sessions = Object.fromEntries(
			Object.entries(this.read<Record<string, { expires: number }>>('sessions.json', {})).filter(([, s]) => s.expires > seconds())
		);
		sessions[hash(token)] = { expires: seconds() + SESSION_DAYS * 86400 };
		this.write('sessions.json', sessions);
		return token;
	}

	valid(token: string | null | undefined): boolean {
		const session = token ? this.read<Record<string, { expires: number }>>('sessions.json', {})[hash(token)] : undefined;
		return !!session && session.expires > seconds();
	}

	/** The token the user's own commands on this Mac send to act as user through the bus API, made once and kept private. */
	seanToken(): string {
		if (!existsSync(join(this.folder, USER_TOKEN))) this.write(USER_TOKEN, randomBytes(32).toString('base64url'));
		return this.read<string>(USER_TOKEN, '');
	}

	/** Whether a request's token is the user's. */
	isUser(token: string | null | undefined): boolean {
		const mine = Buffer.from(hash(this.seanToken()));
		const given = Buffer.from(hash(token ?? ''));
		return !!token && timingSafeEqual(mine, given);
	}

	revoke(): void {
		this.write('sessions.json', {});
	}

	csrf(token: string): string {
		if (!existsSync(join(this.folder, 'secret'))) this.write('secret', randomBytes(32).toString('hex'));
		// The key is the file's text as written, JSON quotes and all, as the Python server used it.
		const secret = readFileSync(join(this.folder, 'secret'));
		return createHmac('sha256', secret).update(token).digest('hex');
	}
}
