import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { Home } from '../src/lib/server/home';
import { GITIGNORE, fromFile, toFile } from '../src/lib/server/records';
import { CORE } from '../src/lib/schemas/profiles';
import { tmpPath } from './helpers';

const home = () => {
	const h = new Home(join(tmpPath(), '.coord'));
	h.prepare();
	return h;
};
const busIn = (h: Home) => new Bus(h.bus, { config: h.config, records: h.path });

const action = { name: 'release', description: 'Cut a release.', label: 'Release', view: 'repo' as const, task: 'Release {{repo}}.\n\nSteps follow.', profile: null, repos: ['acme/api'] };

test('each kind of record is one file, written as it reads back', () => {
	expect(toFile('action', action)).toBe('+++\ndescription = "Cut a release."\nlabel = "Release"\nview = "repo"\nrepos = [ "acme/api" ]\n\n+++\n\nRelease {{repo}}.\n\nSteps follow.\n');
	expect(fromFile('action', 'release', toFile('action', action))).toEqual(action);
	const profile = { name: 'web', description: '', skill_groups: ['core'], skills: ['serve'], handlers: [{ handler: 'shots' }, { event: 'landed' as const, text: 'Post it.', every: undefined }] };
	expect(fromFile('profile', 'web', toFile('profile', profile))).toEqual({ ...profile, handlers: [{ handler: 'shots' }, { event: 'landed', text: 'Post it.' }] });
	const handler = { name: 'nudge', description: '', event: 'turn_ended' as const, text: 'Keep going.', every: 5 };
	expect(fromFile('handler', 'nudge', toFile('handler', handler))).toEqual(handler);
	const group = { name: 'web', description: 'Web.', skills: ['serve'] };
	expect(fromFile('skill_group', 'web', toFile('skill_group', group))).toEqual(group);
});

test.each([
	['action', 'x', '+++\nlabel = "X"\n+++\n\nDo.\n', /view/],
	['action', 'x', '+++\nlabel = "X"\nview = "repo"\nrole = "boss"\n+++\n\nDo.\n', /role/],
	['action', 'x', '+++\nlabel = "X"\nview = "repo"\ntask = "t"\n+++\n\nDo.\n', /task is the text after/],
	['action', 'Bad_Name', '+++\nlabel = "X"\nview = "repo"\n+++\n\nDo.\n', /lowercase/],
	['skill_group', 'x', 'skills = [', /not TOML/],
	['profile', 'x', 'name = "y"\n', /name comes from the file/],
	['action', 'x', '+++\nlabel = "X"\nview = "repo"\n+++\n\nFix {{issue}}.\n', /no variable \{\{issue\}\}/],
	['handler', 'x', '+++\nevent = "landed"\n+++\n\nAt {{lead}}.\n', /no variable/]
] as const)('a bad %s file says why', (kind, name, text, why) => {
	expect(() => fromFile(kind, name, text)).toThrow(why);
});

test('saving writes and deletes the files, and a fresh bus reads them back; the core group needs no file until changed', () => {
	const h = home();
	const bus = busIn(h);
	expect(existsSync(join(h.path, 'skill_groups', 'core.toml'))).toBe(false);
	bus.changeSkills((s) => void (s.actions.release = action));
	expect(readFileSync(join(h.path, 'actions', 'release.md'), 'utf8')).toBe(toFile('action', action));
	expect(busIn(h).skills().actions.release).toEqual(action);
	bus.addSession({ id: 's' });
	expect(JSON.parse(readFileSync(h.bus, 'utf8'))).not.toHaveProperty('skills');
	bus.changeSkills((s) => void (s.skill_groups.core.skills = ['github']));
	expect(existsSync(join(h.path, 'skill_groups', 'core.toml'))).toBe(true);
	bus.changeSkills((s) => void (s.skill_groups.core = CORE));
	expect(existsSync(join(h.path, 'skill_groups', 'core.toml'))).toBe(false);
	bus.changeSkills((s) => void delete s.actions.release);
	expect(existsSync(join(h.path, 'actions', 'release.md'))).toBe(false);
});

test('a bad file is skipped and named, the rest load', () => {
	const h = home();
	mkdirSync(join(h.path, 'actions'));
	writeFileSync(join(h.path, 'actions', 'release.md'), toFile('action', action));
	writeFileSync(join(h.path, 'actions', 'broken.md'), 'no front matter');
	const bus = busIn(h);
	expect(Object.keys(bus.skills().actions)).toEqual(['release']);
	expect(bus.recordProblems()).toEqual([{ file: 'actions/broken.md', detail: 'it starts with +++ front matter' }]);
});

test('a file changed on disk, as by a pull, is read at once and every listener told', async () => {
	const h = home();
	const bus = busIn(h);
	let told = 0;
	bus.onChange(() => told++);
	const stop = bus.watchRecords();
	try {
		mkdirSync(join(h.path, 'actions'));
		writeFileSync(join(h.path, 'actions', 'release.md'), toFile('action', action));
		await expect.poll(() => bus.skills().actions.release, { timeout: 5000 }).toEqual(action);
		expect(told).toBeGreaterThan(0);
	} finally {
		stop();
	}
});

test("forgetting a repo takes it off every action's file", () => {
	const h = home();
	const bus = busIn(h);
	bus.putRepo({ repo: 'acme/api', path: '/r', default_branch: 'main', added_by: 'user' });
	bus.changeSkills((s) => void (s.actions.release = action));
	bus.forgetRepo('acme/api');
	expect(fromFile('action', 'release', readFileSync(join(h.path, 'actions', 'release.md'), 'utf8')).repos).toEqual([]);
});

test("the Home writes its own .gitignore, which ignores itself, the bus's state, and this machine's config", () => {
	const h = home();
	expect(readFileSync(join(h.path, '.gitignore'), 'utf8')).toBe(GITIGNORE);
	for (const line of ['.gitignore', 'state/', 'logs/', 'config.toml', '*.bak']) expect(GITIGNORE.split('\n')).toContain(line);
	mkdirSync(join(h.path, 'x'));
	writeFileSync(join(h.path, '.gitignore'), 'old');
	h.prepare();
	expect(readFileSync(join(h.path, '.gitignore'), 'utf8')).toBe(GITIGNORE);
});

test("this repo's own Release action reads, for this repo alone", () => {
	const release = fromFile('action', 'release', readFileSync(join(import.meta.dirname, '..', '.coord', 'actions', 'release.md'), 'utf8'));
	expect(release).toMatchObject({ label: 'Release', view: 'repo', repos: ['seanodell/coordinator'], profile: null });
	expect(release.task).toMatch(/chore\(release\)/);
});
