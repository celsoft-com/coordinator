import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { tokenHash } from '../src/lib/server/bus';
import { runScript } from '../src/lib/server/commands';
import { paths } from '../src/lib/server/paths';
import { LiveRefused, Server, type ServerConfig } from '../src/lib/server/web/server';
import { build } from '../src/port/port';
import { devRoot, plenty, refusal, tmpPath } from './helpers';

let tmp: string;
let server: Server;

function config(home: string, more: Partial<ServerConfig> = {}): ServerConfig {
	return { home, webPort: 0, busPort: 0, track: false, launches: false, page: 'none', sample: plenty, ...more };
}

beforeEach(async () => {
	tmp = tmpPath();
	server = new Server(config(join(tmp, 'state')));
	await server.start();
});

afterEach(async () => {
	await server.stop();
});

async function api(s: Server, path: string, body?: unknown, token?: string): Promise<[number, Record<string, any>]> {
	const r = await fetch(`http://127.0.0.1:${s.ports[0]}${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(10_000)
	});
	return [r.status, await r.json()];
}

/** An agent on track `track`, in acme/api's slot, whose Port calls with token. */
function agent(s: Server, track: string, token: string): void {
	s.system.bus.addSession({ id: `id-${track}`, repo: 'acme/api', track, token: tokenHash(token), state: 'idle' });
}

test('the live Home is refused without --live', async () => {
	vi.spyOn(paths, 'liveHome').mockReturnValue(join(tmp, 'live'));
	expect(() => new Server(config(join(tmp, 'live')))).toThrow(LiveRefused);
	expect(() => new Server(config(join(tmp, 'live')))).toThrow('--live');
	const e = await refusal(() => new Server(config(join(tmp, 'other'), { live: true })));
	expect(e).toBeInstanceOf(LiveRefused);
	expect(e.message).toMatch('only');
});

test('the bus API needs a known token', async () => {
	expect((await api(server, '/api/send', { type: 'read', body: {} }))[0]).toBe(401);
	expect((await api(server, '/api/send', { type: 'status', body: { text: 'x' } }, 'nope'))[0]).toBe(401);
});

test('send and receive over the API', async () => {
	agent(server, 'a', 'ta');
	agent(server, 'b', 'tb');
	const [code, out] = await api(server, '/api/send', { type: 'message', body: { to: 'acme/api@b', text: 'hi' } }, 'ta');
	expect(code).toBe(200);
	expect(out.to).toBe('acme/api@b');
	const [, got] = await api(server, '/api/send', { type: 'read', body: {} }, 'tb');
	expect(got.messages[0].from).toBe('acme/api@a');
	expect(server.system.bus.snapshot().messages[0].delivered).toBeTruthy();
});

test('a bad body is refused with why', async () => {
	agent(server, 'a', 'ta');
	const [code, out] = await api(server, '/api/send', { type: 'message', body: { to: 'a' } }, 'ta');
	expect(code).toBe(400);
	expect(out.error).toMatch(/^message: (.*; )?text: /);
});

test('the Port has one tool and does everything through it', async () => {
	agent(server, 'a', 'ta');
	agent(server, 'b', 'tb');
	await server.system.messaging.send('acme/api@a', 'message', { to: 'acme/api@b', text: 'ping' });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const port = build(`http://127.0.0.1:${server.ports[0]}`, 'tb');
	await port.connect(serverSide);
	const client = new Client({ name: 'test', version: '1.0.0' });
	await client.connect(clientSide);
	try {
		const tools = (await client.listTools()).tools.map((t) => t.name);
		const read = await client.callTool({ name: 'send', arguments: { type: 'read', body: {} } });
		const sent = await client.callTool({ name: 'send', arguments: { type: 'message', body: { to: 'acme/api@a', text: 'pong' } } });
		const bad = await client.callTool({ name: 'send', arguments: { type: 'start', body: { type: 'nope', track: 'k', task: 'x' } } });
		const text = (r: typeof read) => (r.content as { text: string }[])[0].text;
		expect(tools).toEqual(['send']);
		expect(JSON.parse(text(read)).messages.map((m: any) => [m.from, m.body.text])).toEqual([['acme/api@a', 'ping']]);
		expect(sent.isError).toBeFalsy();
		expect(server.system.bus.snapshot().messages.at(-1)!.from).toBe('acme/api@b');
		expect(bad.isError).toBe(true);
		expect(text(bad)).toContain('unknown Agent Type');
	} finally {
		await client.close();
		await port.close();
	}
});

test("The user's own commands start an agent on a track through the server", async () => {
	server.system.config.change({ development_root: devRoot(tmp) });
	const start = { type: 'start', body: { type: 'free', track: 'planning', repo: 'acme/api', task: 'wait' } };
	expect(await api(server, '/api/user', start)).toEqual([401, { error: "not the user's token" }]);
	expect(await api(server, '/api/user', start, 'guess')).toEqual([401, { error: "not the user's token" }]);
	const [code, out] = await api(server, '/api/user', start, server.auth.seanToken());
	expect(code).toBe(200);
	expect(out.started).toBe('acme/api@planning');
	expect(server.system.bus.liveAt('acme/api@planning')!.parent).toBe('user');
	expect((await api(server, '/api/wire', {}))[0]).toBe(404);
});

test("the bus's state is read only with the user's token, kept private in the Home", async () => {
	expect((await api(server, '/api/state'))[0]).toBe(401);
	const [code, state] = await api(server, '/api/state', undefined, server.auth.seanToken());
	expect([code, typeof state.sessions]).toEqual([200, 'object']);
	expect(statSync(join(server.home.state, 'web', 'user-token')).mode & 0o777).toBe(0o600);
});

test('a Session with no slot cannot use the bus', async () => {
	server.system.bus.addSession({ id: 'mine', token: tokenHash('tm') });
	const [code, out] = await api(server, '/api/send', { type: 'read', body: {} }, 'tm');
	expect(code).toBe(400);
	expect(out.error).toContain('no slot');
});

test("the console's Port speaks as user, and only within the console's Message Types", async () => {
	agent(server, 'a', 'ta');
	server.system.bus.addSession({ id: 'con', type: 'console', track: 'console', token: tokenHash('tc'), state: 'idle' });
	await api(server, '/api/send', { type: 'message', body: { to: 'user', text: 'done' } }, 'ta');
	const [code, out] = await api(server, '/api/send', { type: 'read', body: {} }, 'tc');
	expect(code).toBe(200);
	expect(out.messages.map((m: { body: { text: string } }) => m.body.text)).toEqual(['done']);
	await api(server, '/api/send', { type: 'message', body: { to: 'acme/api@a', text: 'thanks' } }, 'tc');
	expect(server.system.bus.pending('acme/api@a').map((m) => m.from)).toEqual(['user']);
	expect((await api(server, '/api/send', { type: 'throttle', body: {} }, 'tc'))[1]).toHaveProperty('level', 'ok');
	for (const type of ['status', 'adopt', 'issue_take', 'resume', 'paused']) {
		const [refused, why] = await api(server, '/api/send', { type, body: {} }, 'tc');
		expect(refused).toBe(400);
		expect(why.error).toContain('is not yours to send');
	}
});

test('no message starts a console, from an agent or from user', async () => {
	agent(server, 'a', 'ta');
	const body = { type: 'console', track: 'mine', task: 'be user', repo: 'acme/api' };
	const [, out] = await api(server, '/api/send', { type: 'start', body }, 'ta');
	expect(out.error).toContain('never started by a message');
	expect((await api(server, '/api/user', { type: 'start', body }, server.auth.seanToken()))[1].error).toContain('never started by a message');
});

test("refusals and failed requests go to the server's log", async () => {
	agent(server, 'a', 'ta');
	await api(server, '/api/send', { type: 'message', body: { to: 'acme/api@nobody', text: 'x' } }, 'ta');
	const text = readFileSync(join(server.home.logs, 'server.log'), 'utf8');
	expect(text).toContain('WARNING coordinator.http: refused POST /api/send: the bus has no record of the slot acme/api@nobody');
});

test('each server names its cookie by its port, so pairing one keeps the others', async () => {
	const servers = [1, 2].map((n) => new Server(config(join(tmp, `state${n}`), { page: 'build' })));
	for (const s of servers) await s.start();
	try {
		const tokens = servers.map((s) => s.auth.redeem(s.auth.newCode()));
		const both = servers.map((s, i) => `coord_session_${s.ports[1]}=${tokens[i]}`).join('; ');
		for (const s of servers) {
			const r = await fetch(`http://127.0.0.1:${s.ports[1]}/state.json`, { headers: { Cookie: both }, signal: AbortSignal.timeout(10_000) });
			expect(r.status).toBe(200);
		}
		const r = await fetch(`http://127.0.0.1:${servers[0].ports[1]}/pair`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code: servers[0].auth.newCode() }),
			signal: AbortSignal.timeout(10_000)
		});
		expect(r.status).toBe(200);
		expect(r.headers.get('set-cookie')).toMatch(new RegExp(`^coord_session_${servers[0].ports[1]}=`));
	} finally {
		for (const s of servers) await s.stop();
	}
});

test("a Port of a protocol this server knows is answered, with or without saying it; a newer one is told to resume", async () => {
	agent(server, 'p', 'tp');
	const call = (protocol?: string) =>
		fetch(`http://127.0.0.1:${server.ports[0]}/api/send`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tp', ...(protocol ? { 'X-Coordinator-Port': protocol } : {}) },
			body: JSON.stringify({ type: 'stages', body: {} })
		});
	expect((await call()).status).toBe(200);
	expect((await call('1')).status).toBe(200);
	const newer = await call('99');
	expect(newer.status).toBe(426);
	expect((await newer.json()).error).toMatch(/protocol 99.*resume you/);
});

test("a folder's own Agent Types, in its Home, add to the shipped ones and replace one by name", async () => {
	const { writeFileSync } = await import('node:fs');
	const s = new Server(config(join(tmp, 'own')));
	writeFileSync(join(s.home.agents, 'reviewer.md'), '+++\ndescription = "Reviews."\n+++\nReview.');
	writeFileSync(join(s.home.agents, 'free.md'), '+++\ndescription = "Mine."\n+++\nMine.');
	const again = new Server(config(join(tmp, 'own')));
	expect(again.system.types.reviewer.description).toBe('Reviews.');
	expect(again.system.types.free.description).toBe('Mine.');
	expect(again.system.types.console).toBeDefined();
});

test('a Landing Script acts as the user through the Bus Client with its Run Token, each Message marked with its via, and the token dies with the run', async () => {
	agent(server, 'a', 'ta');
	const dir = tmpPath();
	writeFileSync(join(dir, 'script.mjs'), [
		"import { bus, slot } from '@celsoft/coordinator/client';",
		"const me = await bus.send('slot', { slot });",
		"await bus.send('slot_badge', { slot, name: 'ticket', label: `Stage ${me.stage}`, tone: 'warning' });",
		"await bus.send('slot_property', { slot, name: 'Jira ticket', value: 'WEB-142', link: 'https://acme.atlassian.net/browse/WEB-142' });",
		"await bus.send('message', { to: slot, text: 'from the script' });",
		"console.log(JSON.stringify((await bus.state()).sessions['id-a'].badges));"
	].join('\n'));
	const landings = server.system.landings;
	const token = landings.runTokens.issue('acme/api During landing for acme/api@a');
	const ran = await runScript('script.mjs', dir, dir, { COORDINATOR_SLOT: 'acme/api@a', COORDINATOR_BUS: landings.busUrl, COORDINATOR_TOKEN: token });
	landings.runTokens.end(token);
	expect(ran).toMatchObject({ ok: true });
	expect(JSON.parse(ran.output)).toMatchObject([{ name: 'ticket', label: 'Stage planning', tone: 'warning' }]);
	expect(server.system.bus.latestAt('acme/api@a')!.properties).toMatchObject([{ name: 'Jira ticket', value: 'WEB-142', link: 'https://acme.atlassian.net/browse/WEB-142', by: 'user' }]);
	expect(server.system.bus.messages().find((m) => m.body.text === 'from the script')).toMatchObject({ from: 'user', via: 'acme/api During landing for acme/api@a' });
	expect((await api(server, '/api/user', { type: 'slot', body: { slot: 'acme/api@a' } }, token))[0]).toBe(401);
	expect((await api(server, '/api/state', undefined, token))[0]).toBe(401);
});

test("the user's own token is marked cli on what it sends", async () => {
	agent(server, 'a', 'ta');
	const user = JSON.parse(readFileSync(join(tmp, 'state', 'state', 'web', 'user-token'), 'utf8')) as string;
	await api(server, '/api/user', { type: 'message', body: { to: 'acme/api@a', text: 'from the cli' } }, user);
	expect(server.system.bus.messages().find((m) => m.body.text === 'from the cli')).toMatchObject({ from: 'user', via: 'cli' });
});
