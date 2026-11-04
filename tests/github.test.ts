/** Which gh account acts for an org: cached in git's global config, else found among the signed-in accounts and cached. */

import { expect, test } from 'vitest';
import { GitHub, type Run } from '../src/lib/server/github';

function fakes(cache: Record<string, string>, logins: Record<string, string>, members: Record<string, string[]>) {
	const ran: string[][] = [];
	const run: Run = async (cmd, args) => {
		ran.push([cmd, ...args]);
		if (cmd === 'git' && args.includes('--get')) return { code: cache[args.at(-1)!] ? 0 : 1, stdout: cache[args.at(-1)!] ?? '', stderr: '' };
		if (cmd === 'git') {
			cache[args.at(-2)!] = args.at(-1)!;
			return { code: 0, stdout: '', stderr: '' };
		}
		if (args[1] === 'status') return { code: 0, stdout: '', stderr: Object.keys(logins).map((a) => `✓ Logged in to github.com account ${a} (keyring)`).join('\n') };
		return { code: 0, stdout: `tok-${args.at(-1)}\n`, stderr: '' };
	};
	const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
		const account = init.headers.Authorization.replace('bearer tok-', '');
		const path = new URL(url).pathname;
		if (path === '/user') return new Response(JSON.stringify({ login: logins[account] }));
		const org = path.split('/').pop()!;
		return members[account]?.includes(org) ? new Response(JSON.stringify({ state: 'active' })) : new Response('{}', { status: 404 });
	}) as unknown as typeof fetch;
	return { github: new GitHub(fetcher, run), ran, cache };
}

test('an org cached in git config needs nothing from GitHub', async () => {
	const { github, ran } = fakes({ 'gh-org.account.acme': 'acme-bot' }, {}, {});
	expect(await github.account('Acme')).toBe('acme-bot');
	expect(ran).toEqual([['git', 'config', '--global', '--get', 'gh-org.account.acme']]);
});

test("an org is mapped to the account that is it, or an active member of it, and cached", async () => {
	const { github, cache } = fakes({}, { me: 'me', work: 'work-me' }, { work: ['acme'] });
	expect(await github.account('acme')).toBe('work');
	expect(await github.account('ME')).toBe('me');
	expect(cache).toEqual({ 'gh-org.account.acme': 'work', 'gh-org.account.me': 'me' });
	await expect(github.account('nobody')).rejects.toThrow(/no GitHub account is mapped to nobody/);
});
