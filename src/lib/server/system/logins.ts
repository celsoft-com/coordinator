/** GitHub logins: the bus keeps each login's SSH key, commit identity, and orgs, checks that they work, signs in to gh,
 * makes and uploads keys, and writes each kept repo's own git config (identity, key, and the login gh-org reads), which
 * every worktree of it shares. Nothing on disk, in gh, or on GitHub changes unless the server was told it may (the live bus). */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type { Bus } from '../bus';
import { GitHubError, type GitHubApi, type Run } from '../github';
import { get } from '../log';
import { now, Refused, USER, type Login, type Repo } from '../model';
import { exec } from '../repos';
import { LoginInput } from '../../schemas/login';

const LOG = get('logins');
const HOST = 'github.com';
const SCOPES = 'repo,read:org,admin:public_key';

export interface Check {
	ok: boolean;
	text: string;
	at: string;
}

export interface SignIn {
	state: 'waiting' | 'done' | 'failed';
	code: string | null;
	url: string | null;
	login: string | null;
	text: string | null;
}

export interface LoginView extends Login {
	check: Check;
}

/** The repo config keys the bus owns, and what it writes for a login. */
export function configFor(login: Login): Record<string, string> {
	return {
		'user.name': login.name,
		'user.email': login.email,
		'core.sshCommand': `ssh -i '${login.ssh_key.replaceAll("'", "'\\''")}' -o IdentitiesOnly=yes`,
		'github.user': login.login
	};
}

const orgOf = (repo: string) => repo.split('/')[0];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class Logins {
	private checks = new Map<string, Check>();
	private signIn: { proc: ChildProcess | null; before: string[]; active: string | null; view: SignIn } | null = null;

	constructor(
		private readonly bus: Bus,
		private readonly github: GitHubApi,
		/** Whether this server may write repos' config, make and upload keys, and sign in: the live bus only. */
		readonly writes: boolean,
		private readonly run: Run = exec,
		private readonly home: string = homedir()
	) {}

	list(): Login[] {
		return (this.bus.logins() ?? []).sort((a, b) => a.login.localeCompare(b.login));
	}

	/** The login an org's repos use, or null with none. */
	loginFor(org: string): Login | null {
		return this.list().find((l) => l.orgs.some((o) => same(o, org))) ?? null;
	}

	/** The account the bus acts as on GitHub for an org, or a refusal naming the place to set it. */
	accountFor(org: string): string {
		const login = this.loginFor(org);
		if (!login) throw new GitHubError(`${org} has no GitHub login: set one in Settings, GitHub, or on the Repos page`);
		const check = this.checks.get(login.login);
		if (check && !check.ok) throw new GitHubError(`${login.login}, ${org}'s login, has a problem: ${check.text}`);
		return login.login;
	}

	/** The ssh command a clone of the repo runs with, or null when its org has no login. */
	sshCommand(repo: string): string | null {
		const login = this.loginFor(orgOf(repo));
		return login ? configFor(login)['core.sshCommand'] : null;
	}

	view(): { logins: LoginView[]; ssh_keys: string[]; gh_accounts: string[]; sign_in: SignIn | null } {
		const unchecked: Check = { ok: false, text: 'Not checked yet', at: now() };
		return {
			logins: this.list().map((l) => ({ ...l, ssh_key: this.tilde(l.ssh_key), check: this.checks.get(l.login) ?? unchecked })),
			ssh_keys: this.sshKeys(),
			gh_accounts: this.ghCache,
			sign_in: this.signIn?.view ?? null
		};
	}

	// At start: the one-time import, every kept repo's config, and every login checked.

	async start(): Promise<void> {
		if (this.bus.logins() === null) this.bus.importLogins(await this.imported());
		await this.refreshAccounts();
		await this.applyAll();
		await this.checkAll();
	}

	/** The logins today's global setup describes: gh-org's org map and identities, and each org's key, from the ~/.ssh/config
	 * alias its insteadOf rewrite points to. */
	private async imported(): Promise<Login[]> {
		const pairs = async (pattern: string) =>
			(await this.run('git', ['config', '--global', '--get-regexp', pattern], { cwd: '/' })).stdout
				.split('\n')
				.filter(Boolean)
				.map((l) => [l.slice(0, l.indexOf(' ')).toLowerCase(), l.slice(l.indexOf(' ') + 1).trim()] as const);
		const ghOrg = await pairs('^gh-org\\.');
		const rewrites = await pairs('^url\\..*\\.insteadof$');
		const value = (key: string) => ghOrg.find(([k]) => k === key)?.[1] ?? null;
		const repoOrgs = (this.bus.repos() ?? []).map((r) => orgOf(r.repo));
		const casing = (org: string) => repoOrgs.find((o) => same(o, org)) ?? org;
		const byLogin = new Map<string, Login>();
		for (const [entry, account] of ghOrg.filter(([k]) => k.startsWith('gh-org.account.'))) {
			const org: string = entry.slice('gh-org.account.'.length);
			const name = value(`gh-org.name.${account.toLowerCase()}`);
			const email = value(`gh-org.email.${account.toLowerCase()}`);
			if (!name || !email) continue;
			const known = byLogin.get(account);
			if (known) {
				known.orgs.push(casing(org));
				continue;
			}
			const alias: string | undefined = rewrites.find(([k]) => k.endsWith(`:${org}/.insteadof`))?.[0].match(/^url\.[^@]+@([^:]+):/)?.[1];
			const file: string = (alias ? await this.identityFile(alias) : null) ?? this.keyFor(org);
			if (!existsSync(file)) continue;
			byLogin.set(account, { login: account, ssh_key: file, name, email, orgs: [casing(org)], added: now(), imported: true });
		}
		return [...byLogin.values()];
	}

	/** The first key ~/.ssh/config gives a host alias. */
	private async identityFile(alias: string): Promise<string | null> {
		const line = (await this.run('ssh', ['-G', alias], { cwd: '/' })).stdout.split('\n').find((l) => l.startsWith('identityfile '));
		const path = line?.slice('identityfile '.length).trim();
		return path ? path.replace(/^~(?=\/)/, this.home) : null;
	}

	/** Where a new key for a name goes. */
	private keyFor(name: string): string {
		return join(this.home, '.ssh', `id_ed25519_github_${name.toLowerCase()}`);
	}

	/** Every private key in ~/.ssh with its .pub beside it, written with ~. */
	sshKeys(): string[] {
		const ssh = join(this.home, '.ssh');
		if (!existsSync(ssh)) return [];
		return readdirSync(ssh)
			.filter((f) => f.endsWith('.pub') && existsSync(join(ssh, f.slice(0, -4))))
			.map((f) => `~/.ssh/${f.slice(0, -4)}`)
			.sort();
	}

	private tilde(path: string): string {
		return path.startsWith(this.home + '/') ? `~/${path.slice(this.home.length + 1)}` : path;
	}

	private expand(path: string): string {
		return path.startsWith('~/') ? join(this.home, path.slice(2)) : path;
	}

	private ghCache: string[] = [];

	/** The logins gh is signed in as, and which is active. */
	private async ghStatus(): Promise<{ accounts: string[]; active: string | null }> {
		const out = await this.run('gh', ['auth', 'status', '--hostname', HOST], { cwd: '/', timeout: 30_000 });
		const text = `${out.stdout}\n${out.stderr}`;
		const accounts: string[] = [];
		let active: string | null = null;
		for (const block of text.split(/(?=Logged in to )/)) {
			const account = block.match(/account ([A-Za-z0-9-]+)/)?.[1];
			if (!account) continue;
			accounts.push(account);
			if (/Active account: true/.test(block)) active = account;
		}
		return { accounts: [...new Set(accounts)], active };
	}

	async refreshAccounts(): Promise<string[]> {
		this.ghCache = (await this.ghStatus()).accounts;
		return this.ghCache;
	}

	// Writing repos' config

	/** Write the org's login into the repo's own config, only where it differs; nothing for an org with none, or on a
	 * server that writes nothing. */
	async apply(repo: Repo): Promise<void> {
		const login = this.loginFor(orgOf(repo.repo));
		if (!login || !this.writes || !existsSync(repo.path)) return;
		for (const [key, value] of Object.entries(configFor(login))) {
			const got = await this.run('git', ['-C', repo.path, 'config', '--local', '--get', key], { cwd: '/' });
			if (got.stdout.trim() === value) continue;
			const set = await this.run('git', ['-C', repo.path, 'config', '--local', key, value], { cwd: '/' });
			if (set.code) LOG.warning(`could not set ${key} in ${repo.repo}: ${set.stderr.trim()}`);
		}
	}

	async applyAll(): Promise<void> {
		for (const repo of this.bus.repos() ?? []) await this.apply(repo);
	}

	// Checking

	async check(login: Login): Promise<Check> {
		const at = now();
		const done = (ok: boolean, text: string) => {
			const c = { ok, text, at };
			this.checks.set(login.login, c);
			return c;
		};
		if (!existsSync(login.ssh_key)) return done(false, `The key ${login.ssh_key} is missing`);
		const token = await this.run('gh', ['auth', 'token', '--hostname', HOST, '--user', login.login], { cwd: '/', timeout: 30_000 });
		if (token.code || !token.stdout.trim()) return done(false, `gh is not signed in as ${login.login}`);
		const ssh = await this.run(
			'ssh',
			['-T', '-i', login.ssh_key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', `git@${HOST}`],
			{ cwd: '/', timeout: 30_000 }
		);
		const greeted = `${ssh.stdout}\n${ssh.stderr}`.match(/Hi ([A-Za-z0-9-]+)!/)?.[1];
		if (!greeted) return done(false, 'GitHub does not take the key yet; save the login again to upload it');
		if (!same(greeted, login.login)) return done(false, `The key signs in as ${greeted}, not ${login.login}`);
		return done(true, `Key and token both sign in as ${login.login}`);
	}

	async checkAll(): Promise<void> {
		for (const login of this.list()) await this.check(login);
	}

	// What the user changes

	/** Add or change a login: its key made or picked and put on GitHub, its orgs checked, then its repos' config written. */
	async set(sender: string, input: unknown): Promise<LoginView> {
		if (sender !== USER) throw new Refused('only user sets a GitHub login');
		const body = LoginInput.parse(input);
		if (!this.writes) throw new Refused('a Sandbox or test server signs in, makes keys, and writes repos to nothing');
		const accounts = await this.refreshAccounts();
		const login = accounts.find((a) => same(a, body.login));
		if (!login) throw new Refused(`gh is not signed in as ${body.login}; sign in to GitHub first`);
		for (const org of body.orgs)
			if (!(await this.github.member(login, org))) throw new Refused(`${login} is not ${org} or a member of it, so it cannot push to its repos`);
		const ssh_key = body.ssh_key ? this.expand(body.ssh_key) : await this.makeKey(login);
		if (!existsSync(ssh_key) || !existsSync(`${ssh_key}.pub`)) throw new Refused(`no key pair at ${ssh_key} and ${ssh_key}.pub`);
		const pub = readFileSync(`${ssh_key}.pub`, 'utf8');
		try {
			await this.github.addKey(login, `coordinator ${hostname()}`, pub);
		} catch (e) {
			if (e instanceof GitHubError) throw new Refused(e.message);
			throw e;
		}
		const kept = this.list().find((l) => l.login === login);
		const saved = this.bus.putLogin({ ...kept, login, ssh_key, name: body.name, email: body.email, orgs: body.orgs });
		this.signIn = this.signIn?.view.login === login ? null : this.signIn;
		await this.applyAll();
		return { ...saved, ssh_key: this.tilde(saved.ssh_key), check: await this.check(saved) };
	}

	/** Make a new ed25519 key for the login, refusing to touch one already there. */
	private async makeKey(login: string): Promise<string> {
		const path = this.keyFor(login);
		if (existsSync(path)) throw new Refused(`${path.replace(this.home, '~')} already exists; pick it as the key instead`);
		const made = await this.run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `github-${login}`, '-f', path], { cwd: dirname(path) });
		if (made.code) throw new Refused(`ssh-keygen could not make ${path}: ${made.stderr.trim()}`);
		return path;
	}

	/** Point an org's repos at a login the bus keeps. */
	async orgLogin(sender: string, org: string, login: string): Promise<LoginView> {
		if (sender !== USER) throw new Refused("only user sets an org's login");
		const kept = this.list().find((l) => l.login === login);
		if (!kept) throw new Refused(`no login ${login}; add it in Settings, GitHub`);
		if (!(await this.github.member(login, org))) throw new Refused(`${login} is not ${org} or a member of it`);
		const saved = this.bus.putLogin({ ...kept, orgs: [...kept.orgs.filter((o) => !same(o, org)), org] });
		await this.applyAll();
		return { ...saved, ssh_key: this.tilde(saved.ssh_key), check: this.checks.get(login) ?? (await this.check(saved)) };
	}

	/** Stop keeping a login; its key, gh's sign-in, and repos' config stay as they are. */
	remove(sender: string, login: string): Login {
		if (sender !== USER) throw new Refused('only user removes a GitHub login');
		const kept = this.list().find((l) => l.login === login);
		if (!kept) throw new Refused(`no login ${login}`);
		this.bus.forgetLogin(login);
		this.checks.delete(login);
		return kept;
	}

	// Signing in to gh from the page

	/** Start gh's web sign-in, or say where it is; cancel stops it, signing out a login it added that was never saved. */
	async signInTo(sender: string, action: 'start' | 'cancel'): Promise<SignIn | null> {
		if (sender !== USER) throw new Refused('only user signs in to GitHub');
		if (action === 'cancel') return this.cancelSignIn();
		if (!this.writes) throw new Refused('a Sandbox or test server signs in to nothing');
		if (this.signIn?.view.state === 'waiting') return this.signIn.view;
		const { accounts, active } = await this.ghStatus();
		const protocol = (await this.run('gh', ['config', 'get', 'git_protocol', '--host', HOST], { cwd: '/' })).stdout.trim() || 'https';
		const proc = spawn('gh', ['auth', 'login', '--hostname', HOST, '--web', '--git-protocol', protocol, '--skip-ssh-key', '--scopes', SCOPES], {
			env: { ...process.env, GH_BROWSER: 'true', BROWSER: 'true' },
			stdio: ['pipe', 'pipe', 'pipe']
		});
		const view: SignIn = { state: 'waiting', code: null, url: 'https://github.com/login/device', login: null, text: null };
		this.signIn = { proc, before: accounts, active, view };
		let output = '';
		const read = (chunk: Buffer) => {
			output += chunk.toString();
			view.code ??= output.match(/one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1] ?? null;
			view.url = output.match(/https:\/\/github\.com\/login\/device\S*/)?.[0] ?? view.url;
			if (/Press Enter/i.test(output)) proc.stdin?.write('\n');
		};
		proc.stdout?.on('data', read);
		proc.stderr?.on('data', read);
		proc.on('close', (code) => void this.signedIn(code ?? 1, output));
		await new Promise((r) => setTimeout(r, 1500));
		return view;
	}

	private async signedIn(code: number, output: string): Promise<void> {
		const s = this.signIn;
		if (!s || !s.proc) return;
		s.proc = null;
		if (code) {
			s.view.state = 'failed';
			s.view.text = output.trim().split('\n').pop() ?? `gh exited ${code}`;
			return;
		}
		const { accounts, active } = await this.ghStatus();
		const login = accounts.find((a) => !s.before.includes(a)) ?? active;
		if (s.active && login !== s.active) await this.run('gh', ['auth', 'switch', '--hostname', HOST, '--user', s.active], { cwd: '/' });
		this.ghCache = accounts;
		s.view.state = 'done';
		s.view.login = login;
		s.view.text = login ? `Signed in as ${login}. Save to use it for the orgs you picked.` : 'gh signed in, but no new login showed up.';
	}

	private async cancelSignIn(): Promise<null> {
		const s = this.signIn;
		this.signIn = null;
		if (!s) return null;
		s.proc?.kill();
		const login = s.view.login;
		if (login && !s.before.includes(login) && !this.list().some((l) => l.login === login))
			await this.run('gh', ['auth', 'logout', '--hostname', HOST, '--user', login], { cwd: '/' });
		await this.refreshAccounts();
		return null;
	}
}
