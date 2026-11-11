/** A realistic page state for mockups, made by the server's own code from a bus like the page tests', so it always has the page's types. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clone, makeSystem, seedSkills, skillFolder } from '../tests/helpers';
import { tmpPath } from '../tests/tmp';
import { installedGroups } from '../src/lib/server/userSkills';
import { USER } from '../src/lib/server/model';
import { model } from '../src/lib/server/web/view';
import type { PageState } from '../src/lib/view';

type MockSystem = ReturnType<typeof makeSystem>['system'];

/** more adds to the bus before the state is read, for a plan whose mockup shows what an action brings. */
export async function mockState(more?: (system: MockSystem) => Promise<void>): Promise<PageState> {
	const tmp = tmpPath();
	const home = join(tmp, 'home');
	const npx: [string, string, string][] = [
		['mattpocock/skills', 'code-review', 'Review a diff for bugs, then for simplifications, in that order.'],
		['mattpocock/skills', 'codebase-design', 'Deep modules and small interfaces when designing code.'],
		['mattpocock/skills', 'domain-modeling', 'Model a domain with its own words before writing code.'],
		['mattpocock/skills', 'grilling', 'Grill the user about a plan until every branch of it is settled.'],
		['mattpocock/skills', 'improve-codebase-architecture', 'Find the shallow modules and deepen them.'],
		['mattpocock/skills', 'teach', 'Teach a concept step by step, checking understanding as it goes.'],
		['github/gh-stack', 'gh-stack', 'Stacked pull requests with gh stack.'],
		...['1password', 'chezmoi', 'code-quality', 'git-workflow', 'github', 'herdr', 'homebrew', 'mise', 'netlify', 'oh-my-zsh', 'secrets', 'shell-config', 'start-work', 'vscode', 'xcode-clt']
			.map((n): [string, string, string] => ['acme/common-skills', `acme-${n}`, `acme's own ${n} skill.`])
	];
	for (const [, name, description] of npx) skillFolder(join(home, '.agents', 'skills', name), description);
	mkdirSync(join(home, '.agents'), { recursive: true });
	writeFileSync(join(home, '.agents', '.skill-lock.json'), JSON.stringify({ version: 3, skills: Object.fromEntries(npx.map(([source, name]) => [name, { source }])) }));
	const plugin = join(home, '.claude', 'plugins', 'cache', 'acme-market', 'acme-onboarding', '1.0.0');
	skillFolder(join(plugin, 'skills', 'onboarding-everyone'), 'Walk a new member through first-time setup.');
	skillFolder(join(plugin, 'skills', 'onboarding-engineer'), 'Set up the developer toolchain for an engineer.');
	mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
	writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'acme-onboarding@acme-market': [{ scope: 'user', installPath: plugin }] } }));
	const { system } = makeSystem(tmp, undefined, { installed: () => installedGroups(home) });
	const bus = system.bus;
	const ours = join(system.config.developmentPath(), 'repos', 'acme', 'skills');
	for (const [name, description] of [
		['api-style', 'How acme writes its HTTP APIs: names, errors, pagination.'],
		['release-notes', 'Write release notes from the merged PRs since the last tag.'],
		['code-review', "acme's own review checklist, on top of the general one."]
	])
		skillFolder(join(ours, 'skills', name), description);
	await system.messaging.send(USER, 'profile_save', { kind: 'attachment', name: 'acme-skills', change: { description: "acme's own skills, from its skills repo.", path: ours } });
	bus.changeSkills((s) => void (s.attachments['old-skills'] = { name: 'old-skills', description: 'Skills from before the move.', path: '$DEVELOPMENT/repos/acme/old-skills' }));
	for (const r of ['web', 'infra']) clone(join(system.config.developmentPath(), 'repos', 'acme', r));
	for (const s of [
		{ id: 'u1', track: 'pages-backups', type: 'free', parent: USER, repo: 'acme/web', state: 'working', status: 'building the backup page', cwd: '/w' },
		{ id: 's1', track: 'planning', type: 'free', parent: USER, repo: 'acme/api', state: 'idle', cwd: '/w' },
		{ id: 'r1', track: 'api/review', type: 'free', parent: 'acme/api@planning', repo: 'acme/api', task: 'Review the API and fix it', state: 'working', status: 'reading routes', cwd: '/w', lead: 'acme/web@api/review' },
		{ id: 'r2', track: 'api/review', type: 'free', parent: 'acme/api@api/review', repo: 'acme/web', task: 'Write tests for /users', state: 'blocked', cwd: '/w' }
	] as const)
		bus.addSession(s);
	await system.messaging.send('acme/api@api/review', 'message', { to: 'acme/web@api/review', text: 'please add tests for /users' });
	await system.messaging.send('acme/web@api/review', 'message', { to: USER, text: 'Need a decision: keep the v1 routes?' });
	await system.issues.open('acme/api@planning', 'fix-login', 'Fix the login redirect', 'It loops after sign in.', null);
	await system.issues.open('acme/api@planning', 'rate-limits', 'Rate limit the public API', 'Bursts from one client slow everyone.', null);
	bus.changeIssue('acme/api#rate-limits', (i) => void (i.followers = ['acme/web', 'acme/infra']));
	system.issues.take('acme/api@api/review', 'acme/api#fix-login');
	bus.changeIssue('acme/api#fix-login', (i) => void (i.links = [
		{ label: 'Jira ticket API-311', url: 'https://acme.atlassian.net/browse/API-311', by: USER, at: i.opened_at },
		{ label: 'Confluence: login redirect design', url: 'https://acme.atlassian.net/wiki/spaces/API/pages/4211', by: 'acme/api@api/review', at: i.opened_at }
	]));
	system.issues.plan('acme/api@api/review', 'acme/api#fix-login', 'https://claude.ai/artifact/plan-fix-login', 'Phase 1: the redirect', true);
	system.issues.plan('acme/api@api/review', 'acme/api#fix-login', 'https://claude.ai/artifact/plan-fix-login-tests', 'Phase 2: the session tests', false);
	await system.issues.open('acme/api@planning', 'session-expiry', 'Expire idle sessions', 'Sessions never time out.', null);
	system.issues.take('acme/api@api/review', 'acme/api#session-expiry');
	system.issues.plan('acme/api@api/review', 'acme/api#session-expiry', 'https://claude.ai/artifact/plan-session-expiry', 'Plan', true);
	system.issues.close('acme/api@api/review', 'acme/api#session-expiry', 'Idle sessions expire after 30 minutes', true);
	for (const [slug, title] of [
		['header-spacing', 'Tighten the header spacing on phones'], ['empty-state-copy', 'Say what to do on an empty issue list'],
		['button-focus', 'Show a focus ring on quiet buttons'], ['csv-export', 'Export issues as CSV'], ['csv-columns', 'Pick the CSV columns'],
		['audit-log', 'Keep an audit log of settings changes']
	])
		await system.issues.open('acme/api@planning', slug, title, '', null);
	bus.putGrouping('acme/api', {
		at: new Date(Date.now() - 12 * 60_000).toISOString(),
		weighed: ['header-spacing', 'empty-state-copy', 'button-focus', 'csv-export', 'csv-columns'],
		groups: [
			{ issues: ['header-spacing', 'button-focus', 'empty-state-copy'], why: 'All are small visual fixes on the page.' },
			{ issues: ['csv-export', 'csv-columns'], why: 'Both are parts of the one CSV export feature.' }
		]
	});
	bus.putWorkPr({ slot: 'acme/api@api/review', repo: 'acme/api', head: 'api/review', base: 'main', title: 'Preview: the login redirect fix', about: 'acme/api#fix-login',
		number: 41, link: 'https://github.com/acme/api/pull/41', account: 'acme-bot', state: 'closed' });
	bus.putWorkPr({ slot: 'acme/api@api/review', repo: 'acme/infra', head: 'bootstrap-api-deploy', base: 'main', title: 'Bootstrap the API deploy', about: 'acme/api#fix-login',
		number: 12, link: 'https://github.com/acme/infra/pull/12', account: 'acme-bot' });
	await system.messaging.send('acme/api@api/review', 'ask', { kind: 'pr', text: 'Open a preview PR from api/review into main?', about: 'acme/api#fix-login' });
	if (more) await more(system);
	const resources = { memory: { available: 4, total: 8,  }, swap: 1.5, disk: { free: 120, total: 460 }, load: { now: 3.2, cores: 8 } };
	await seedSkills(system);
	await system.messaging.send(USER, 'profile_save', { kind: 'profile', name: 'reviewing', repo: 'acme/api', change: {
		description: 'Review and design, from acme and upstream.', skills: { 'acme-skills': ['code-review', 'api-style'], 'mattpocock-skills': ['code-review', 'codebase-design', 'grilling'], 'old-skills': ['legacy-lint'] },
		handlers: [
			{ name: 'plan-approved', event: 'plan_approved', text: 'Plan approved for {{issue}}: build it test first, committing as you go.' },
			{ name: 'turn-ended', event: 'turn_ended', every: 10, text: 'After {{turns}} turns, say in one line where {{slot}} stands.' }
		],
		actions: [{ name: 'triage', label: 'Triage', view: 'issue', task: 'Triage {{issue}} in {{repo}}: reproduce it and say what it needs.' }] } });
	await system.messaging.send(USER, 'profile_save', { kind: 'profile', name: 'personal', repo: 'acme/api', change: {
		description: 'Everything from my own common skills, for every repo.', skills: { 'acme-common-skills': 'all' } } });
	await system.messaging.send(USER, 'repo_settings', { repo: 'acme/api', settings: { order: ['personal', 'reviewing'] } });
	bus.putRepo({ ...bus.repo('acme/api')!, settings: { ...bus.repo('acme/api')!.settings, landing: 'push' } });
	bus.putRepo({ ...bus.repo('acme/web')!, settings: { ...bus.repo('acme/web')!.settings, landing: 'pr', pre_land: 'scripts/before-landing.mjs',
		during_land: 'scripts/during-landing.mjs', during_every: '2', post_land: 'scripts/after-landing.mjs' } });
	const when = new Date().toISOString();
	bus.updateSession('r2', {
		properties: [
			{ name: 'Jira ticket', value: 'WEB-142', link: 'https://acme.atlassian.net/browse/WEB-142', by: 'acme/web@api/review', at: when },
			{ name: 'Ticket status', value: 'In Review', by: 'acme/web During landing for acme/web@api/review', at: when },
			{ name: 'QA', value: 'Waiting on staging deploy', by: 'acme/web During landing for acme/web@api/review', at: when }
		],
		badges: [
			{ name: 'ticket', label: 'Ticket in review', tone: 'warning', by: 'acme/web During landing for acme/web@api/review', at: when },
			{ name: 'reviews', label: 'Reviews 2/2', tone: 'success', by: 'acme/web During landing for acme/web@api/review', at: when }
		]
	});
	bus.putLanding({ slot: 'acme/web@api/review', repo: 'acme/web', branch: 'api/review', method: 'pr', title: 'Tests for /users', summary: 'Covers /users list, create, and errors.',
		state: 'pr_open', link: 'https://github.com/acme/web/pull/88', pr: 88, account: 'ada', about: null,
		during: { at: when, ok: true, note: 'WEB-142 is In Review; 2 of 2 reviews approved' } });
	bus.putRepo({ repo: 'globex/site', path: '/dev/repos/globex/site', default_branch: 'main', added_by: 'user' });
	const at = new Date().toISOString();
	const logins = [
		{ login: 'ada', ssh_key: '~/.ssh/id_ed25519_github_ada', name: 'Ada Lovelace', email: 'ada@example.com', orgs: ['acme', 'ada'], check: { ok: true, text: 'Key and token both sign in as ada', at } },
		{ login: 'ada-initech', ssh_key: '~/.ssh/id_ed25519_github_initech', name: 'Ada Lovelace', email: 'ada@initech.example', orgs: ['initech'], check: { ok: false, text: 'The token lacks admin:public_key, so the key is not uploaded yet', at } }
	];
	const ssh_keys = ['~/.ssh/id_ed25519_github_ada', '~/.ssh/id_ed25519_github_initech', '~/.ssh/id_rsa'];
	const state = { ...(await model(system)), logins, ssh_keys, gh_accounts: ['ada', 'ada-initech'], resources, throttle: system.throttle.view() } as PageState;
	const secrets: Record<string, PageState['repos'][number]['secrets']> = {
		'acme/api': { ignored: true, keys: [
			{ name: 'DATABASE_URL', state: 'filled', declared: true },
			{ name: 'STRIPE_KEY', state: 'filled', declared: true },
			{ name: 'SENTRY_DSN', state: 'empty', declared: true },
			{ name: 'OPENROUTER_API_KEY', state: 'missing', declared: true },
			{ name: 'OLD_TOKEN', state: 'filled', declared: false }
		] },
		'acme/infra': { ignored: false, keys: [{ name: 'AWS_ACCESS_KEY_ID', state: 'empty', declared: true }] }
	};
	for (const r of state.repos) r.secrets = secrets[r.repo] ?? { ignored: true, keys: [] };
	return state;
}
