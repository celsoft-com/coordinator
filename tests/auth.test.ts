/** The server reads the pairing files the user's Python `pair` command writes, so their format is a contract. */

import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Auth } from '../src/lib/server/web/auth';
import { tmpPath } from './helpers';

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

test('a code written in the Python format is redeemed once, case and spaces aside', () => {
	const folder = join(tmpPath(), 'web');
	mkdirSync(folder);
	writeFileSync(join(folder, 'pairing.json'), JSON.stringify({ hash: sha('ABCD2345'), expires: Date.now() / 1000 + 600, tries: 0 }));
	const auth = new Auth(folder);
	const token = auth.redeem(' abcd2345 ');
	expect(token).toBeTruthy();
	expect(auth.valid(token)).toBe(true);
	expect(auth.redeem('ABCD2345')).toBeNull();
	expect(Object.keys(JSON.parse(readFileSync(join(folder, 'sessions.json'), 'utf8')))).toEqual([sha(token!)]);
});

test('five wrong tries spend the code, and an expired code never works', () => {
	const folder = join(tmpPath(), 'web');
	const auth = new Auth(folder);
	const code = auth.newCode();
	for (let n = 0; n < 5; n++) expect(auth.redeem('WRONGWRO')).toBeNull();
	expect(auth.redeem(code)).toBeNull();
	writeFileSync(join(folder, 'pairing.json'), JSON.stringify({ hash: sha('ABCD2345'), expires: Date.now() / 1000 - 1, tries: 0 }));
	expect(auth.redeem('ABCD2345')).toBeNull();
});

test("the CSRF token is keyed by the secret file's text as the Python server wrote it, quotes and all", () => {
	const folder = join(tmpPath(), 'web');
	mkdirSync(folder);
	writeFileSync(join(folder, 'secret'), JSON.stringify('abc'));
	expect(new Auth(folder).csrf('tok')).toBe(createHmac('sha256', '"abc"').update('tok').digest('hex'));
});
