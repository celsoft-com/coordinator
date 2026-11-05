import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { SEAN } from '../src/lib/server/model';
import * as secrets from '../src/lib/server/secrets';
import { makeSystem, tmpPath } from './helpers';

const API = 'acme/api';

function checkout(file: string | null, manifest: string | null = null): string {
	const dir = tmpPath();
	if (file !== null) writeFileSync(join(dir, '.env.secrets'), file);
	if (manifest !== null) writeFileSync(join(dir, 'secrets.tmpl'), manifest);
	return dir;
}

const read = (dir: string) => readFileSync(join(dir, '.env.secrets'), 'utf8');

test('the view names every secret in the file and the manifest with its state, and never a value', () => {
	const dir = checkout('# keys\nA=one\nexport B=\nOLD=x\n', 'A={{ op://v/a }}\nB=\nC=\n');
	const view = secrets.view(dir, true);
	expect(view).toEqual({
		ignored: true,
		keys: [
			{ name: 'A', declared: true, state: 'filled' },
			{ name: 'B', declared: true, state: 'empty' },
			{ name: 'C', declared: true, state: 'missing' },
			{ name: 'OLD', declared: false, state: 'filled' }
		]
	});
	expect(JSON.stringify(view)).not.toMatch(/one|"x"/);
});

test('values are read as source reads them: quotes taken off, the last line of a name winning', () => {
	const dir = checkout(`A='it'\\''s'\nB="say \\"hi\\""\nC=plain\nC=later\n`);
	expect(secrets.values(dir)).toEqual({ A: "it's", B: 'say "hi"', C: 'later' });
});

test('a save replaces only its name\'s line, keeps every other line, appends a new name, and leaves the file at mode 600', () => {
	const dir = checkout('# keep me\nA=old\nB=b\n');
	secrets.save(dir, true, { A: 'new value', D: 'd$1' });
	expect(read(dir)).toBe("# keep me\nA='new value'\nB=b\nD='d$1'\n");
	expect(secrets.values(dir)).toEqual({ A: 'new value', B: 'b', D: 'd$1' });
	expect(statSync(join(dir, '.env.secrets')).mode & 0o777).toBe(0o600);
	const quoted = "it's a 'test'";
	secrets.save(dir, true, { A: quoted });
	expect(secrets.values(dir).A).toBe(quoted);
});

test('a save into a file git does not ignore is refused and writes nothing', () => {
	const dir = checkout('A=old\n');
	expect(() => secrets.save(dir, false, { A: 'new' })).toThrow(/not gitignored/);
	expect(read(dir)).toBe('A=old\n');
});

test('an empty name is only ever appended: never over a line already there, empty or filled', () => {
	const dir = checkout('A=filled\nB=');
	expect(secrets.addEmpty(dir, true, 'A')).toBe('already there');
	expect(secrets.addEmpty(dir, true, 'B')).toBe('already there');
	expect(secrets.addEmpty(dir, true, 'C')).toBe('added');
	expect(read(dir)).toBe('A=filled\nB=\nC=\n');
	expect(() => secrets.addEmpty(dir, false, 'D')).toThrow(/not gitignored/);
	const fresh = checkout(null);
	expect(secrets.addEmpty(fresh, true, 'NEW')).toBe('added');
	expect(read(fresh)).toBe('NEW=\n');
	expect(statSync(join(fresh, '.env.secrets')).mode & 0o777).toBe(0o600);
});

/** A system whose acme/api checkout ignores .env.secrets, with one filled secret. */
async function withRepo(ignore = true) {
	const made = makeSystem();
	await made.system.repos.list();
	const path = made.system.bus.repo(API)!.path;
	if (ignore) writeFileSync(join(path, '.gitignore'), '.env.secrets\n');
	writeFileSync(join(path, '.env.secrets'), 'TOKEN=hunter2\n');
	return { ...made, path };
}

test("an agent adds an empty name to its own repo, learns only added or already there, and sean is told", async () => {
	const { system, path } = await withRepo();
	const agent = 'acme/api@feature';
	expect(await system.messaging.send(agent, 'secret_key', { name: 'STRIPE_KEY' })).toEqual({ name: 'STRIPE_KEY', repo: API, result: 'added' });
	expect(read(path)).toBe('TOKEN=hunter2\nSTRIPE_KEY=\n');
	const reply = await system.messaging.send(agent, 'secret_key', { name: 'TOKEN' });
	expect(reply).toEqual({ name: 'TOKEN', repo: API, result: 'already there' });
	expect(JSON.stringify(reply)).not.toContain('hunter2');
	expect(read(path)).toBe('TOKEN=hunter2\nSTRIPE_KEY=\n');
	const told = system.bus.messages().filter((m) => m.to === SEAN && m.type === 'message');
	expect(told.map((m) => (m.body as { text: string }).text)).toEqual([expect.stringContaining('added an empty STRIPE_KEY to acme/api')]);
	expect(JSON.stringify(system.bus.messages())).not.toContain('hunter2');
});

test('a name that could carry a value, or a repo whose file git does not ignore, is refused', async () => {
	const { system } = await withRepo(false);
	for (const name of ['A=1', 'lower', 'A\nB', '1ABC', 'X'.repeat(65)])
		await expect(system.messaging.send('acme/api@feature', 'secret_key', { name })).rejects.toThrow(/name/);
	await expect(system.messaging.send('acme/api@feature', 'secret_key', { name: 'OK', value: 'x' })).rejects.toThrow(/value/);
	await expect(system.messaging.send('acme/api@feature', 'secret_key', { name: 'OK' })).rejects.toThrow(/not gitignored/);
	await expect(system.messaging.send(SEAN, 'secret_key', { name: 'OK' })).rejects.toThrow(/name the repo/);
});

test("a repo's summary carries its secrets' names and states, and whether git ignores the file", async () => {
	const { system } = await withRepo();
	const summary = (await system.repos.summaries()).find((r) => r.repo === API)!;
	expect(summary.secrets).toEqual({ ignored: true, keys: [{ name: 'TOKEN', declared: false, state: 'filled' }] });
	expect(JSON.stringify(await system.repos.summaries())).not.toContain('hunter2');
	expect(await system.repos.secretValues(API)).toEqual({ TOKEN: 'hunter2' });
	await system.repos.saveSecrets(API, { TOKEN: 'swordfish' });
	expect(await system.repos.secretValues(API)).toEqual({ TOKEN: 'swordfish' });
});
