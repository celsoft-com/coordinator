/** Files written as TOML front matter between +++ lines, then a body: Agent Types, and the Home's actions and handlers. */

import { parse as parseToml, stringify as toToml } from 'smol-toml';

const FENCE = '+++';

export class BadFrontMatter extends Error {}

/** The front matter's data and the body after it, trimmed. */
export function read(text: string): { data: Record<string, unknown>; body: string } {
	const normal = text.replace(/\r\n/g, '\n');
	if (!normal.startsWith(FENCE + '\n')) throw new BadFrontMatter(`it starts with ${FENCE} front matter`);
	const rest = '\n' + normal.slice(FENCE.length + 1);
	const end = rest.indexOf('\n' + FENCE + '\n');
	const closed = end >= 0 ? end : rest.endsWith('\n' + FENCE) ? rest.length - FENCE.length - 1 : -1;
	if (closed < 0) throw new BadFrontMatter(`its front matter has no closing ${FENCE}`);
	let data: Record<string, unknown>;
	try {
		data = parseToml(rest.slice(0, closed)) as Record<string, unknown>;
	} catch (e) {
		throw new BadFrontMatter(`its front matter is not TOML: ${(e as Error).message.split('\n')[0]}`);
	}
	return { data, body: rest.slice(closed + FENCE.length + 2).trim() };
}

/** The file for data and body, as read reads it back. */
export function write(data: Record<string, unknown>, body: string): string {
	return `${FENCE}\n${toToml(data)}\n${FENCE}\n\n${body.trim()}\n`;
}
