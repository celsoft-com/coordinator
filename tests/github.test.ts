/** GitHub for logins: whether an account may act for an org, and putting a login's public key on its account, each as
 * that account's own token from gh. */

import { expect, test } from 'vitest';
import { GitHub, type Run } from '../src/lib/server/github';

function fakes(members: Record<string, string[]>, keys: Record<string, string[]>, post: (account: string, body: { key: string }) => Response = () => new Response('{}', { status: 201 })) {
	const posted: [string, string][] = [];
	const run: Run = async (_cmd, args) => ({ code: 0, stdout: `tok-${args.at(-1)}\n`, stderr: '' });
	const fetcher = (async (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => {
		const account = init.headers.Authorization.replace('bearer tok-', '');
		const path = new URL(url).pathname;
		if (path === '/graphql') return new Response(JSON.stringify({ data: { viewer: { login: account } } }));
		if (path === '/user/keys' && init.method === 'POST') {
			const body = JSON.parse(init.body!);
			posted.push([account, body.key]);
			return post(account, body);
		}
		if (path === '/user/keys') return new Response(JSON.stringify((keys[account] ?? []).map((key) => ({ key }))));
		const org = path.split('/').pop()!;
		return members[account]?.includes(org) ? new Response(JSON.stringify({ state: 'active' })) : new Response('{}', { status: 404 });
	}) as unknown as typeof fetch;
	return { github: new GitHub(fetcher, run), posted };
}

test('an account acts for the org that it is, or that it is an active member of', async () => {
	const { github } = fakes({ work: ['acme'] }, {});
	expect(await github.member('work', 'acme')).toBe(true);
	expect(await github.member('Ada', 'ada')).toBe(true);
	expect(await github.member('work', 'globex')).toBe(false);
});

test("a key already on the account is left as it is; a new one is added; a token without the scope says how to add it", async () => {
	const { github, posted } = fakes({}, { ada: ['ssh-ed25519 AAAAold'] });
	expect(await github.addKey('ada', 'coordinator mac', 'ssh-ed25519 AAAAold github-ada\n')).toBe('present');
	expect(await github.addKey('ada', 'coordinator mac', 'ssh-ed25519 AAAAnew github-ada\n')).toBe('added');
	expect(posted).toEqual([['ada', 'ssh-ed25519 AAAAnew']]);
	const scoped = fakes({}, {}, () => new Response('{"message":"Not Found"}', { status: 404 }));
	await expect(scoped.github.addKey('ada', 't', 'ssh-ed25519 AAAA x')).rejects.toThrow(/gh auth switch --user ada, then gh auth refresh -h github.com -s admin:public_key/);
	const taken = fakes({}, {}, () => new Response('{"message":"Validation Failed","errors":[{"message":"key is already in use"}]}', { status: 422 }));
	await expect(taken.github.addKey('ada', 't', 'ssh-ed25519 AAAA x')).rejects.toThrow(/already on another GitHub account/);
});
