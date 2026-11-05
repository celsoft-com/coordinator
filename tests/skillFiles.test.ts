/** Every shipped skill under skills/<kind>/skills/ has front matter a strict YAML reader accepts, named for its folder: Claude
 * Code is lenient, but other agents skip a skill whose front matter they cannot read. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CORE } from '../src/lib/schemas/profiles';
import { ROOT } from '../src/lib/server/paths';
import { userSkills } from '../src/lib/server/userSkills';

const KINDS = join(ROOT, 'skills');
const INDICATORS = [...'-?:,[]{}#&*!|>\'"%@`'];
const KEY = /^( *)([A-Za-z_][A-Za-z0-9_-]*):(?: (.*))?$/;

/** What a strict YAML reader rejects in the scalars these files use, or null. */
function scalarProblem(value: string): string | null {
	if (value.startsWith('"')) {
		try {
			JSON.parse(value);
			return null;
		} catch {
			return 'double-quoted value is not one well-formed string';
		}
	}
	if (value.startsWith("'")) return /^'(?:[^']|'')*'$/.test(value) ? null : 'single-quoted value is not one well-formed string';
	if (INDICATORS.some((c) => value.startsWith(c))) return 'plain value starts with a YAML indicator';
	if (value.includes(': ') || value.includes(' #') || value.endsWith(':')) return "plain value holds ': ' or ' #'; quote it";
	return null;
}

function frontMatter(path: string): Record<string, string> {
	const text = readFileSync(path, 'utf8');
	expect(text.startsWith('---\n'), `${path}: no front matter`).toBe(true);
	const end = text.indexOf('\n---\n', 4);
	expect(end, `${path}: front matter never closes`).toBeGreaterThan(0);
	const top: Record<string, string> = {};
	for (const line of text.slice(4, end).split('\n')) {
		const m = KEY.exec(line);
		expect(m, `${path}: not a 'key: value' line: ${line}`).not.toBeNull();
		const [, indent, key, value] = m!;
		if (value) expect(scalarProblem(value), `${path}: ${key}`).toBeNull();
		if (!indent) top[key] = value ?? '';
	}
	return top;
}

const skills = readdirSync(KINDS).flatMap((kind) => {
	const dir = join(KINDS, kind, 'skills');
	return existsSync(dir) ? readdirSync(dir).map((name) => ({ kind, name, dir: join(dir, name) })) : [];
});

test('every kind folder ships at least one skill', () => {
	expect(new Set(skills.map((s) => s.kind))).toEqual(new Set(['agents', 'console', 'default', 'extra']));
});

test.each(skills.map((s) => [`${s.kind}/${s.name}`, s] as const))('%s has strict front matter named for its folder', (_, s) => {
	const meta = frontMatter(join(s.dir, 'SKILL.md'));
	expect(meta.name).toBe(s.name);
	expect(meta.description).toBeTruthy();
});

test.each(['Owns every decision: the entry point', '- a list', 'x #comment', '"unclosed', "'it's'"])('the check rejects %s', (v) => {
	expect(scalarProblem(v)).not.toBeNull();
});

test.each(['"Owns every decision: the entry point"', 'plain words, fine', "'it''s'", '2026-10-31'])('the check accepts %s', (v) => {
	expect(scalarProblem(v)).toBeNull();
});

test('profiles see every Default and Extra Skill once, by kind, and no Agent or Console Skill', () => {
	const user = userSkills();
	const shipped = (kind: string) => skills.filter((s) => s.kind === kind).map((s) => s.name).sort();
	expect(user.filter((s) => s.kind === 'default').map((s) => s.name)).toEqual(shipped('default'));
	expect(user.filter((s) => s.kind === 'extra').map((s) => s.name)).toEqual(shipped('extra'));
	expect(new Set(user.map((s) => s.name)).size).toBe(user.length);
	expect(user.find((s) => s.name === 'plan')).toBeUndefined();
	expect(user.every((s) => s.description && s.path === join(KINDS, s.kind, 'skills', s.name))).toBe(true);
});

test('a fresh core group is exactly the Default Skills', () => {
	expect(CORE.skills).toEqual(userSkills().filter((s) => s.kind === 'default').map((s) => s.name));
});
