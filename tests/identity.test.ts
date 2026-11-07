/** Agents learn who the user is and where the coordinator lives from the server: the server Message Type, their brief, and
 * their environment. The user's address is user, user still taken from agents started before. A move is told. */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as agentTypes from '../src/lib/server/agentTypes';
import { Bus } from '../src/lib/server/bus';
import { prepare } from '../src/lib/server/launch';
import { USER } from '../src/lib/server/model';
import { version } from '../src/lib/server/paths';
import { System } from '../src/lib/server/system';
import { add, devRoot, FakeHerdr, makeSystem, tmpPath } from './helpers';

test("server answers the coordinator's version, folder, development folder, and the user's name and address", async () => {
	const { system, tmp } = makeSystem();
	system.config.change({ user_name: 'Ada' });
	const info = await system.messaging.send('acme/api@x', 'server', {});
	expect(info).toEqual({ version: version(), root: null, development: join(tmp, 'Development'), user: { name: 'Ada', address: USER } });
	system.config.change({ user_name: '' });
	expect(((await system.messaging.send(USER, 'server', {})) as { user: { name: string } }).user.name).not.toBe('');
});

test("an agent's brief names the user and the folder, and its environment carries both", () => {
	const info = { version: '1.2.3', root: '/coord', development: '/dev', user: { name: 'Ada', address: USER } };
	const req = { id: '1', track: 't', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: USER, catalog: '', repo: 'acme/api', info };
	const launch = prepare(agentTypes.load().free, req);
	const prompt = readFileSync(join(launch.folder, 'prompt.md'), 'utf8');
	expect(prompt).toContain('The user is Ada, addressed user on the bus. This coordinator is version 1.2.3, in the folder $COORDINATOR_ROOT (/coord');
	expect(prompt).toContain('The user started you; send your results to user with a message.');
	expect(prompt).not.toMatch(/\bSean\b/);
	expect(JSON.parse(readFileSync(join(launch.folder, 'settings.json'), 'utf8')).env).toEqual({ COORDINATOR_ROOT: '/coord', COORDINATOR_USER: 'Ada', COORD_BUS: 'http://x', COORD_TOKEN: 'tok' });
});

test('an agent started when the user was user still reaches them by that name', async () => {
	const { system } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 'x', state: 'idle' });
	await system.messaging.send('acme/api@x', 'message', { to: 'user', text: 'done' });
	expect(system.bus.pending(USER).map((m) => [m.from, m.to, m.body.text])).toEqual([['acme/api@x', USER, 'done']]);
});

function systemAt(tmp: string, root: string, machine: string): System {
	const state = join(tmp, 'state');
	return new System(new Bus(join(state, 'bus.json'), { config: join(tmp, 'config.toml'), root }), state, 'http://x', { herdr: new FakeHerdr(), launches: false, machine });
}

test('a folder moved on the same Mac tells each running agent its new root, once', () => {
	const tmp = tmpPath();
	const first = systemAt(tmp, join(tmp, 'one'), 'mac');
	first.config.change({ development_root: devRoot(tmp) });
	add(first, 'a', { repo: 'acme/api', track: 'x', state: 'idle' });
	const moved = systemAt(tmp, join(tmp, 'two'), 'mac');
	expect(moved.bus.pending('acme/api@x').map((m) => m.body.text)).toEqual([expect.stringContaining(`$COORDINATOR_ROOT is now ${join(tmp, 'two')}`)]);
	systemAt(tmp, join(tmp, 'two'), 'mac');
	expect(moved.bus.pending('acme/api@x')).toHaveLength(1);
});

test('a bus carried to another Mac tells the user what stayed behind, naming repos to clone again', () => {
	const tmp = tmpPath();
	const first = systemAt(tmp, join(tmp, 'one'), 'old-mac');
	const dev = devRoot(tmp);
	first.config.change({ development_root: dev });
	first.bus.putRepo({ repo: 'acme/api', path: join(dev, 'repos', 'acme', 'api'), default_branch: 'main', added_by: USER });
	first.bus.putRepo({ repo: 'acme/gone', path: join(dev, 'repos', 'acme', 'gone'), default_branch: 'main', added_by: USER });
	mkdirSync(join(tmp, 'other'));
	const there = systemAt(tmp, join(tmp, 'one'), 'new-mac');
	const told = there.bus.pending(USER).map((m) => m.body.text as string);
	expect(told).toHaveLength(1);
	expect(told[0]).toMatch(/last served on old-mac, and now on new-mac/);
	expect(told[0]).toMatch(/Repos to clone again, with repo_add: acme\/gone\.$/);
});
