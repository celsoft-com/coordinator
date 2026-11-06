/** GitHub logins: imported once from the global setup, set by the user with their keys made or picked and put on GitHub,
 * checked, and written into every kept repo's own config, which its worktrees share; a server that writes nothing changes
 * nothing. gh, ssh, and the global git config are faked; each repo's own config is real git. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { GitHubApi, Run } from '../src/lib/server/github';
import { USER } from '../src/lib/server/model';
import { exec } from '../src/lib/server/repos';
import { FakeHerdr, makeSystem, tmpPath } from './helpers';

class FakeGitHub implements Pick<GitHubApi, 'member' | 'addKey'> {
	keys: [string, string][] = [];
	constructor(readonly members: Record<string, string[]>) {}
	async member(account: string, org: string) {
		return account.toLowerCase() === org.toLowerCase() || (this.members[account] ?? []).some((o) => o.toLowerCase() === org.toLowerCase());
	}
	async addKey(account: string, _title: string, key: string): Promise<'added' | 'present'> {
		if (this.keys.some(([a, k]) => a === account && k === key)) return 'present';
		this.keys.push([account, key]);
		return 'added';
	}
	async openPr(): Promise<never> {
		throw new Error('not here');
	}
	async closePr(): Promise<never> {
		throw new Error('not here');
	}
	async prs(): Promise<never> {
		throw new Error('not here');
	}
}

interface Fakes {
	/** The global git config gh-org and the rewrites live in. */
	global: Record<string, string>;
	/** Logins gh is signed in as. */
	gh: string[];
	/** Host aliases ~/.ssh/config gives a key. */
	aliases: Record<string, string>;
	/** Who GitHub greets each key as. */
	greets: Record<string, string>;
}

function world(writes = true, fakes: Partial<Fakes> = {}) {
	const tmp = tmpPath();
	const home = join(tmp, 'home');
	mkdirSync(join(home, '.ssh'), { recursive: true });
	const f: Fakes = { global: {}, gh: ['ada', 'ada-work'], aliases: {}, greets: {}, ...fakes };
	const ran: string[][] = [];
	const github = new FakeGitHub({ 'ada-work': ['acme'], ada: ['acme'] });
	const run: Run = async (cmd, args, opts) => {
		ran.push([cmd, ...args]);
		if (cmd === 'git' && args.includes('--global')) {
			const pattern = new RegExp(args.at(-1)!, 'i');
			const lines = Object.entries(f.global).filter(([k]) => pattern.test(k)).map(([k, v]) => `${k} ${v}`);
			return { code: lines.length ? 0 : 1, stdout: lines.join('\n'), stderr: '' };
		}
		if (cmd === 'gh' && args[1] === 'status')
			return { code: 0, stdout: '', stderr: f.gh.map((a, i) => `Logged in to github.com account ${a} (keyring)\n  - Active account: ${i === 0}`).join('\n') };
		if (cmd === 'gh' && args[1] === 'token') return f.gh.includes(args.at(-1)!) ? { code: 0, stdout: `tok-${args.at(-1)}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'no' };
		if (cmd === 'ssh' && args[0] === '-G') return { code: 0, stdout: f.aliases[args[1]] ? `hostname github.com\nidentityfile ${f.aliases[args[1]]}\n` : '', stderr: '' };
		if (cmd === 'ssh') {
			const path = args[args.indexOf('-i') + 1];
			const pub = existsSync(`${path}.pub`) ? readFileSync(`${path}.pub`, 'utf8') : null;
			const who = f.greets[path] ?? github.keys.find(([, k]) => k === pub)?.[0];
			return { code: 1, stdout: '', stderr: who ? `Hi ${who}! You've successfully authenticated, but GitHub does not provide shell access.` : 'Permission denied (publickey).' };
		}
		if (cmd === 'ssh-keygen') {
			const path = args[args.indexOf('-f') + 1];
			writeFileSync(path, 'private');
			writeFileSync(`${path}.pub`, `ssh-ed25519 AAAA${path.length} github-x`);
			return { code: 0, stdout: '', stderr: '' };
		}
		return exec(cmd, args, opts);
	};
	const { system } = makeSystem(tmp, new FakeHerdr(), { pushes: writes, run, home, github: github as unknown as GitHubApi });
	const checkout = join(tmp, 'Development', 'repos', 'acme', 'api');
	const key = (name: string, greet?: string) => {
		const path = join(home, '.ssh', name);
		writeFileSync(path, 'private');
		writeFileSync(`${path}.pub`, `ssh-ed25519 AAAA-${name} github`);
		if (greet) f.greets[path] = greet;
		return path;
	};
	const config = (key: string, at = checkout) => {
		try {
			return execFileSync('git', ['-C', at, 'config', '--get', key], { encoding: 'utf8' }).trim();
		} catch {
			return null;
		}
	};
	return { system, github, f, ran, home, checkout, key, config, tmp };
}

const send = (w: ReturnType<typeof world>, type: string, body: Record<string, unknown>) => w.system.messaging.send(USER, type, body);

test("the first start imports today's global setup once, and writes each kept repo's config, which its worktrees share", async () => {
	const w = world(true, { aliases: {} });
	await w.system.repos.list();
	const key = w.key('id_ed25519_github_acme', 'ada-work');
	Object.assign(w.f.global, {
		'gh-org.account.acme': 'ada-work', 'gh-org.name.ada-work': 'Ada Lovelace', 'gh-org.email.ada-work': 'ada@acme.example',
		'url.git@github.com-acme:acme/.insteadof': 'git@github.com:acme/'
	});
	w.f.aliases['github.com-acme'] = key;
	await w.system.logins.start();
	expect(w.system.logins.list()).toMatchObject([{ login: 'ada-work', ssh_key: key, name: 'Ada Lovelace', email: 'ada@acme.example', orgs: ['acme'], imported: true }]);
	expect(w.config('user.email')).toBe('ada@acme.example');
	expect(w.config('core.sshCommand')).toBe(`ssh -i '${key}' -o IdentitiesOnly=yes`);
	expect(w.config('github.user')).toBe('ada-work');
	const wt = join(w.tmp, 'Development', 'worktrees', 'fix', 'acme', 'api');
	execFileSync('git', ['-C', w.checkout, 'worktree', 'add', '-q', '-b', 'fix', wt]);
	expect(w.config('user.name', wt)).toBe('Ada Lovelace');
	expect(w.system.logins.view().logins[0].check).toMatchObject({ ok: true, text: 'Key and token both sign in as ada-work' });

	w.f.global['gh-org.account.other'] = 'ada';
	await w.system.logins.start();
	expect(w.system.logins.list().map((l) => l.login)).toEqual(['ada-work']);
});

test('setting a login makes and uploads its key, checks its orgs, takes them off another login, and writes their repos', async () => {
	const w = world();
	await w.system.repos.list();
	w.system.bus.importLogins([{ login: 'ada', ssh_key: w.key('id_ed25519_github_ada', 'ada'), name: 'Ada', email: 'ada@example.com', orgs: ['acme', 'ada'] }]);
	await expect(send(w, 'login_set', { login: 'ada-work', name: 'Ada Lovelace', email: 'ada@acme.example', orgs: ['globex'] })).rejects.toThrow(
		/ada-work is not globex or a member of it/
	);
	await expect(send(w, 'login_set', { login: 'nobody', name: 'N', email: 'n@example.com' })).rejects.toThrow(/gh is not signed in as nobody/);
	const saved = await send(w, 'login_set', { login: 'ada-work', name: 'Ada Lovelace', email: 'ada@acme.example', orgs: ['acme'] });
	const made = join(w.home, '.ssh', 'id_ed25519_github_ada-work');
	expect(existsSync(made)).toBe(true);
	expect(saved).toMatchObject({ login: 'ada-work', ssh_key: '~/.ssh/id_ed25519_github_ada-work', orgs: ['acme'] });
	expect(w.github.keys.map(([a]) => a)).toEqual(['ada-work']);
	expect(w.system.logins.list().find((l) => l.login === 'ada')!.orgs).toEqual(['ada']);
	expect(w.config('user.email')).toBe('ada@acme.example');
	expect(w.system.logins.accountFor('ACME')).toBe('ada-work');

	await expect(send(w, 'login_set', { login: 'ada-work', name: 'Ada', email: 'ada@acme.example', orgs: ['acme'] })).rejects.toThrow(
		/id_ed25519_github_ada-work already exists; pick it as the key instead/
	);
	await expect(send(w, 'login_set', { login: 'ada-work', name: 'Ada', email: 'not-an-email' })).rejects.toThrow(/Enter an email address/);
	await send(w, 'org_login', { org: 'acme', login: 'ada' });
	expect(w.config('user.email')).toBe('ada@example.com');
	expect(await send(w, 'login_remove', { login: 'ada-work' })).toEqual({ removed: 'ada-work' });
	await expect(send(w, 'login_remove', { login: 'zed' })).rejects.toThrow(/no login zed/);
});

test("a login's check shows a missing key, a gh not signed in, or a key GitHub greets as another, and refuses its org's GitHub work", async () => {
	const w = world();
	const key = w.key('id_ed25519_github_ada', 'someone-else');
	w.system.bus.importLogins([{ login: 'ada', ssh_key: key, name: 'Ada', email: 'ada@example.com', orgs: ['acme'] }]);
	const [ada] = w.system.logins.list();
	expect(await w.system.logins.check(ada)).toMatchObject({ ok: false, text: 'The key signs in as someone-else, not ada' });
	expect(() => w.system.logins.accountFor('acme')).toThrow(/ada, acme's login, has a problem: The key signs in as someone-else/);
	expect(() => w.system.logins.accountFor('globex')).toThrow(/globex has no GitHub login/);
	w.f.greets[key] = undefined as never;
	expect(await w.system.logins.check(ada)).toMatchObject({ ok: false, text: 'GitHub does not take the key yet; save the login again to upload it' });
	w.f.gh = [];
	expect(await w.system.logins.check(ada)).toMatchObject({ ok: false, text: 'gh is not signed in as ada' });
	expect(await w.system.logins.check({ ...ada, ssh_key: join(w.home, 'gone') })).toMatchObject({ ok: false, text: `The key ${join(w.home, 'gone')} is missing` });
});

test('a server that writes nothing refuses to set a login and leaves every repo untouched, but still checks and shows them', async () => {
	const w = world(false);
	await w.system.repos.list();
	const key = w.key('id_ed25519_github_ada', 'ada');
	w.system.bus.importLogins([{ login: 'ada', ssh_key: key, name: 'Ada', email: 'ada@example.com', orgs: ['acme'] }]);
	await w.system.logins.start();
	expect(w.config('user.email')).toBe(null);
	expect(w.system.logins.view().logins[0]).toMatchObject({ ssh_key: '~/.ssh/id_ed25519_github_ada', check: { ok: true } });
	await expect(send(w, 'login_set', { login: 'ada', name: 'Ada', email: 'ada@example.com' })).rejects.toThrow(/signs in, makes keys, and writes repos to nothing/);
	await expect(send(w, 'github_sign_in', { action: 'start' })).rejects.toThrow(/signs in to nothing/);
	expect(w.ran.some(([cmd]) => cmd === 'ssh-keygen')).toBe(false);
});

test('only the user sets, points, or removes a login', async () => {
	const w = world();
	await expect(w.system.messaging.send('acme/api@x', 'login_remove', { login: 'ada' })).rejects.toThrow();
	expect(w.system.logins.view()).toMatchObject({ logins: [], ssh_keys: [], sign_in: null });
	w.key('id_ed25519_github_ada');
	expect(w.system.logins.sshKeys()).toEqual(['~/.ssh/id_ed25519_github_ada']);
});
