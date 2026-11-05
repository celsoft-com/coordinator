/** Herdr's socket: a JSON request out, and one JSON line back, or a stream of them. Knows nothing of Herdr's methods. */

import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const defaults = { socket: join(homedir(), '.config', 'herdr', 'herdr.sock') };
const TIMEOUT_MS = 30_000;

export class HerdrError extends Error {
	readonly herdr = true;
}

/** Whether e is a HerdrError, by its mark: a page route sees the server's copy of the class, not its own. */
export function isHerdrError(e: unknown): e is HerdrError {
	return e instanceof Error && (e as { herdr?: boolean }).herdr === true;
}

type Json = Record<string, unknown>;

export class Transport {
	readonly sock: string;

	constructor(sock?: string | null) {
		this.sock = sock ?? defaults.socket;
	}

	private open(method: string, params: Json, id: string): Promise<Socket> {
		return new Promise((resolve, reject) => {
			const s = connect(this.sock);
			s.once('connect', () => {
				s.write(JSON.stringify({ id, method, params }) + '\n');
				resolve(s);
			});
			s.once('error', (e) => reject(new HerdrError(`${method}: Herdr's socket ${this.sock}: ${e.message}`)));
		});
	}

	/** One request; its result, or HerdrError with Herdr's own message. */
	async call(method: string, params: Json): Promise<Json> {
		const s = await this.open(method, params, '1');
		const line = await new Promise<string>((resolve, reject) => {
			let buf = '';
			const timer = setTimeout(() => {
				s.destroy();
				reject(new HerdrError(`${method}: no answer: timed out`));
			}, TIMEOUT_MS);
			s.on('data', (chunk) => {
				buf += chunk.toString();
				const nl = buf.indexOf('\n');
				if (nl >= 0) {
					clearTimeout(timer);
					s.destroy();
					resolve(buf.slice(0, nl));
				}
			});
			s.on('error', (e) => {
				clearTimeout(timer);
				reject(new HerdrError(`${method}: no answer: ${e.message}`));
			});
			s.on('end', () => {
				clearTimeout(timer);
				if (buf.indexOf('\n') < 0) reject(new HerdrError(`${method}: no answer: Herdr hung up`));
			});
		});
		let reply: Json;
		try {
			reply = JSON.parse(line);
		} catch (e) {
			throw new HerdrError(`${method}: no answer: ${(e as Error).message}`);
		}
		if ('error' in reply) {
			const error = reply.error as Json | string;
			throw new HerdrError(`${method}: ${typeof error === 'object' && error && 'message' in error ? error.message : JSON.stringify(error)}`);
		}
		return (reply.result as Json) ?? {};
	}

	/** Each JSON line Herdr sends after one request, until it hangs up or stop() is true (checked every second). */
	async *stream(method: string, params: Json, stop: () => boolean): AsyncGenerator<Json> {
		const s = await this.open(method, params, 'stream');
		const lines: Json[] = [];
		let done = false;
		let failed: Error | null = null;
		let wake: (() => void) | null = null;
		let buf = '';
		const poke = () => {
			wake?.();
			wake = null;
		};
		s.on('data', (chunk) => {
			buf += chunk.toString();
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				if (line.trim()) {
					try {
						lines.push(JSON.parse(line));
					} catch (e) {
						failed = e as Error;
					}
				}
			}
			poke();
		});
		s.on('end', () => {
			done = true;
			poke();
		});
		s.on('error', (e) => {
			failed = new HerdrError(`${method}: ${e.message}`);
			poke();
		});
		try {
			while (!stop()) {
				if (lines.length) {
					yield lines.shift()!;
					continue;
				}
				if (failed) throw failed;
				if (done) return;
				await new Promise<void>((resolve) => {
					wake = resolve;
					setTimeout(resolve, 1000);
				});
			}
		} finally {
			s.destroy();
		}
	}
}
