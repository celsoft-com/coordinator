/** Reading the user's draft out of a Claude Code prompt box, on screens captured from Herdr's pane.read with their styling. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { draftIn } from '../src/lib/server/herdr/prompt';

const screen = (name: string) => readFileSync(join(import.meta.dirname, 'data', `screen-${name}.ansi`), 'utf8');
const EMPTY = screen('empty');
/** The empty screen with its prompt line replaced. */
const typed = (line: string) => EMPTY.replace(/^❯ ?$/m, line);

test('an empty prompt box holds no draft', () => {
	expect(draftIn(EMPTY)).toBe('');
});

test('text typed into the box is the draft', () => {
	expect(draftIn(typed('❯ fix the login page'))).toBe('fix the login page');
	expect(draftIn(typed('\x1b[0m❯ \x1b[0m\x1b[38;2;255;255;255mstyled words\x1b[0m'))).toBe('styled words');
});

test('a draft over several lines is read whole', () => {
	expect(draftIn(typed('❯ first line\n  second line'))).toBe('first line\n  second line');
});

test('a bash mode draft counts', () => {
	expect(draftIn(typed('! ls -la'))).toBe('ls -la');
});

test('faint or grey ghost text is not a draft', () => {
	expect(draftIn(typed('❯ \x1b[2mTry "refactor the parser"\x1b[0m'))).toBe('');
	expect(draftIn(typed('❯ \x1b[38;2;153;153;153mfix the failing tests\x1b[0m'))).toBe('');
	expect(draftIn(typed('❯ \x1b[90msuggested\x1b[39m'))).toBe('');
});

test('a Dialog has no prompt box', () => {
	expect(draftIn(screen('dialog'))).toBeNull();
});

test('a screen without rules has no prompt box', () => {
	expect(draftIn('$ ls\nfile.txt\n')).toBeNull();
});
