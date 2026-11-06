/** A Sandbox runs beside the live bus from any worktree: its own state and ports, on the live bus's development folder. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { paths, ROOT } from '../src/lib/server/paths';
import * as sandbox from '../src/lib/server/sandbox';
import { LiveRefused, Server, type ServerConfig } from '../src/lib/server/web/server';
import { devRoot, plenty, refusal, tmpPath } from './helpers';

let tmp: string;
let liveDev: string;
const started: Server[] = [];

/** The live bus's development folder, as its stored settings name it. */
beforeEach(() => {
	tmp = tmpPath();
	liveDev = devRoot(tmp);
	new Bus(null, { config: join(paths.liveHome(), 'config.toml') }).setSettings({ development_root: liveDev });
});

afterEach(async () => {
	for (const s of started.splice(0)) await s.stop();
});

function quiet(config: ServerConfig, page: ServerConfig['page'] = 'none'): ServerConfig {
	return { ...config, track: false, launches: false, page, sample: plenty };
}

async function served(page: ServerConfig['page'] = 'none'): Promise<Server> {
	const s = new Server(quiet(sandbox.config({ home: join(tmp, 'sandbox') }), page));
	await s.start();
	started.push(s);
	return s;
}

test('the live bus is refused from a worktree', async () => {
	vi.spyOn(paths, 'isMainCheckout').mockReturnValue(false);
	const e = await refusal(() => new Server({ home: paths.liveHome(), webPort: 0, busPort: 0, live: true, track: false }));
	expect(e).toBeInstanceOf(LiveRefused);
	expect(e.message).toMatch('mise run sandbox');
});

test("a sandbox defaults to this checkout's tmp/sandbox and free ports", () => {
	vi.mocked(paths.sandboxHome).mockRestore();
	expect(paths.sandboxHome()).toBe(join(ROOT, 'tmp', 'sandbox'));
	vi.spyOn(paths, 'sandboxHome').mockReturnValue(join(tmp, 'sb'));
	const config = sandbox.config();
	expect(config.home).toBe(resolve(join(tmp, 'sb')));
	expect([config.webPort, config.busPort, config.live ?? false]).toEqual([0, 0, false]);
});

test("a sandbox works in the live bus's development folder", async () => {
	const s = await served();
	expect(s.system.config.developmentPath()).toBe(resolve(liveDev));
	expect(await s.system.catalogs.repoList()).toEqual(['acme/api']);
});

test('a live bus from before Homes, even one awaiting conversion, still gives a sandbox its development folder', () => {
	const live = join(paths.liveLegacy(), 'bus.json');
	mkdirSync(paths.liveLegacy(), { recursive: true });
	writeFileSync(live, JSON.stringify({ sessions: { a: { id: 'a', key: 'old', repo: 'acme/api' } }, settings: { development_root: liveDev } }));
	expect(sandbox.liveDevelopment()).toBe(liveDev);
});

test('a changed development folder stays changed across restarts', async () => {
	const other = join(tmp, 'other');
	mkdirSync(join(other, 'repos'), { recursive: true });
	for (const expected of [resolve(liveDev), other]) {
		const s = new Server(quiet(sandbox.config({ home: join(tmp, 'sandbox') })));
		expect(s.system.config.developmentPath()).toBe(expected);
		s.system.config.change({ development_root: other });
		await s.start();
		await s.stop();
	}
});

test('a sandbox is refused on a folder with no repos', async () => {
	mkdirSync(join(tmp, 'empty'));
	const e = await refusal(() => sandbox.config({ home: join(tmp, 'sandbox'), development: join(tmp, 'empty') }));
	expect(e).toBeInstanceOf(LiveRefused);
	expect(e.message).toMatch('no repos folder');
});

test("the sandbox's page says it is the sandbox", async () => {
	const s = await served('build');
	const token = s.auth.redeem(s.auth.newCode());
	const r = await fetch(`http://127.0.0.1:${s.ports[1]}/`, {
		headers: { Cookie: `coord_session_${s.ports[1]}=${token}` },
		signal: AbortSignal.timeout(10_000)
	});
	const html = await r.text();
	expect(html).toContain('<title>Coordinator sandbox</title>');
	expect(html).toMatch(/<span [^>]*data-test="title"[^>]*>Coordinator sandbox<\/span>/);
});

test('the instructions name the link, the pairing code, and how to restart on the same ports', () => {
	const text = sandbox.instructions('https://mac.ts.net:9001/', 'ABCD1234', 9001, 9002);
	expect(text).toContain('https://mac.ts.net:9001/');
	expect(text).toContain('ABCD1234');
	expect(text).toContain('mise run sandbox --web-port 9001 --bus-port 9002');
	expect(text).toContain('SIGTERM');
});
