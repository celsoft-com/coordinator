/** Serving the page on the tailnet: only while Tailscale is connected, never over a port proxied elsewhere, and given up only while ours. */

import { expect, test } from 'vitest';
import { Tailnet, type Ran, type Runner } from '../src/lib/server/tailnet';

const NAME = 'mac.tail1.ts.net';

/** tailscale's status, serve status, and serve commands, kept in memory. */
function fakeTailscale(running = true, web: Record<number, string> = {}) {
	const state = { web: { ...web } as Record<number, string>, calls: [] as string[][] };
	const run: Runner = (argv): Ran => {
		const args = argv.slice(1);
		state.calls.push(args);
		let out: unknown = {};
		const is = (...want: string[]) => want.length === args.length && want.every((w, i) => w === args[i]);
		if (is('status', '--json')) out = { BackendState: running ? 'Running' : 'Stopped', Self: { DNSName: NAME + '.' } };
		else if (is('serve', 'status', '--json'))
			out = {
				Web: Object.fromEntries(Object.entries(state.web).map(([port, target]) => [`${NAME}:${port}`, { Handlers: { '/': { Proxy: target } } }]))
			};
		else if (args[0] === 'serve' && args[1] === '--bg') state.web[Number(args[2].split('=')[1])] = args[3];
		else if (args[0] === 'serve' && args.at(-1) === 'off') delete state.web[Number(args[1].split('=')[1])];
		return { code: 0, stdout: JSON.stringify(out), stderr: '' };
	};
	return { run, state };
}

test('the page is served on the tailnet while Tailscale is connected', () => {
	const fake = fakeTailscale();
	expect(new Tailnet(fake.run, 'tailscale').serve(9001, 9001)).toBe(`https://${NAME}:9001/`);
	expect(fake.state.web).toEqual({ 9001: 'http://127.0.0.1:9001' });
});

test('an existing mapping to the page is kept as is', () => {
	const fake = fakeTailscale(true, { 8443: 'http://127.0.0.1:8787' });
	expect(new Tailnet(fake.run, 'tailscale').serve(8443, 8787)).toBe(`https://${NAME}:8443/`);
	expect(fake.state.calls.filter((c) => c.includes('--bg'))).toEqual([]);
});

test('a port proxied elsewhere is never taken over', () => {
	const fake = fakeTailscale(true, { 8443: 'http://127.0.0.1:8787' });
	expect(new Tailnet(fake.run, 'tailscale').serve(8443, 9001)).toBeNull();
	expect(fake.state.web).toEqual({ 8443: 'http://127.0.0.1:8787' });
});

test('without Tailscale connected or installed the page stays on localhost', () => {
	expect(new Tailnet(fakeTailscale(false).run, 'tailscale').serve(9001, 9001)).toBeNull();
	const fake = fakeTailscale();
	const tailnet = new Tailnet(fake.run, 'tailscale');
	tailnet.binary = null;
	expect(tailnet.serve(9001, 9001)).toBeNull();
	expect(fake.state.calls).toEqual([]);
});

test('unserve gives up only a mapping to its own page', () => {
	const fake = fakeTailscale(true, { 9001: 'http://127.0.0.1:9001', 8443: 'http://127.0.0.1:8787' });
	const tailnet = new Tailnet(fake.run, 'tailscale');
	tailnet.unserve(8443, 9001);
	tailnet.unserve(9001, 9001);
	expect(fake.state.web).toEqual({ 8443: 'http://127.0.0.1:8787' });
});
