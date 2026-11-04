/** What the user has typed into a Claude Code prompt box, read from the pane's screen as Herdr renders it with its styling. */

import { stripVTControlCharacters } from 'node:util';

const RULE = /^─{3,}.*─$/;
const TOKENS = /\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[A-Za-z]|([^\x1b]+)/g;

/** The text of a line without what Claude Code draws faint or in a muted grey: its placeholder and suggestion ghost text. */
function typed(line: string): string {
	let faint = false;
	let muted = false;
	let out = '';
	for (const [, sgr, text] of line.matchAll(TOKENS)) {
		if (text !== undefined) {
			if (!faint && !muted) out += text;
			continue;
		}
		if (sgr === undefined) continue;
		const codes = (sgr || '0').split(';').map(Number);
		for (let i = 0; i < codes.length; i++) {
			const c = codes[i];
			if (c === 0) faint = muted = false;
			else if (c === 2) faint = true;
			else if (c === 22) faint = false;
			else if (c === 39 || (c >= 30 && c <= 37) || (c >= 91 && c <= 97)) muted = false;
			else if (c === 90) muted = true;
			else if (c === 38 && codes[i + 1] === 2) {
				const [r, g, b] = codes.slice(i + 2, i + 5);
				muted = r === g && g === b && r < 200;
				i += 4;
			} else if (c === 38 && codes[i + 1] === 5) {
				muted = codes[i + 2] >= 232 && codes[i + 2] < 250;
				i += 2;
			} else if (c === 48) i += codes[i + 1] === 2 ? 4 : 2;
		}
	}
	return out;
}

/** The draft in the prompt box at the bottom of a Claude Code screen: the lines between its last two rules, starting at ❯ (or ! in bash mode).
 * Empty when the box is empty, null when the screen shows no prompt box, as on a Dialog. */
export function draftIn(screen: string): string | null {
	const lines = screen.split('\n').map((l) => l.replace(/\r$/, ''));
	const rules = lines.flatMap((l, i) => (RULE.test(stripVTControlCharacters(l).trim()) ? [i] : []));
	if (rules.length < 2) return null;
	const box = lines.slice(rules.at(-2)! + 1, rules.at(-1)!);
	if (!/^[❯!]/.test(stripVTControlCharacters(box[0] ?? ''))) return null;
	return box
		.map(typed)
		.join('\n')
		.replace(/^\s*[❯!]/, '')
		.replace(/\u00a0/g, ' ')
		.trim();
}
