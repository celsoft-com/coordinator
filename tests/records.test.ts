import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { Home } from '../src/lib/server/home';
import { GITIGNORE, fromFile, toFile } from '../src/lib/server/records';
import { tmpPath } from './helpers';

const home = () => {
	const h = new Home(join(tmpPath(), '.coord'));
	h.prepare();
	return h;
};
const busIn = (h: Home) => new Bus(h.bus, { config: h.config, records: h.path });

const attachment = { name: 'mine', description: 'My skills.', path: '~/skills' };

test('an attached folder is one TOML file, written as it reads back', () => {
	expect(toFile('attachment', attachment)).toMatch(/^description = "My skills."\npath = "~\/skills"\n/);
	expect(fromFile('attachment', 'mine', toFile('attachment', attachment))).toEqual(attachment);
	expect(() => fromFile('attachment', 'x', 'path = [')).toThrow(/not TOML/);
	expect(() => fromFile('attachment', 'x', 'name = "y"\npath = "~/s"\n')).toThrow(/name comes from the file/);
	expect(() => fromFile('attachment', 'Bad_Name', 'path = "~/s"\n')).toThrow(/lowercase/);
});

test('saving writes and deletes the files, and a fresh bus reads them back; a bad file is skipped and named', () => {
	const h = home();
	const bus = busIn(h);
	bus.changeSkills((s) => void (s.attachments.mine = attachment));
	expect(readFileSync(join(h.path, 'attachments', 'mine.toml'), 'utf8')).toBe(toFile('attachment', attachment));
	expect(busIn(h).skills().attachments.mine).toEqual(attachment);
	writeFileSync(join(h.path, 'attachments', 'broken.toml'), 'path = [');
	const again = busIn(h);
	expect(Object.keys(again.skills().attachments)).toEqual(['mine']);
	expect(again.recordProblems()).toEqual([{ file: 'attachments/broken.toml', detail: expect.stringMatching(/not TOML/) }]);
	bus.changeSkills((s) => void delete s.attachments.mine);
	expect(existsSync(join(h.path, 'attachments', 'mine.toml'))).toBe(false);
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
