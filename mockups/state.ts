/** A realistic page state for mockups, made by the server's own code from a bus like the page tests', so it always has the page's types. */

import { join } from 'node:path';
import { clone, makeSystem } from '../tests/helpers';
import { SEAN } from '../src/lib/server/model';
import { model } from '../src/lib/server/web/view';
import type { PageState } from '../src/lib/view';

export async function mockState(): Promise<PageState> {
	const { system } = makeSystem();
	const bus = system.bus;
	for (const r of ['web', 'infra']) clone(join(system.config.developmentPath(), 'repos', 'acme', r));
	for (const s of [
		{ id: 'u1', track: 'pages-backups', type: 'free', parent: SEAN, repo: 'acme/web', state: 'working', status: 'building the backup page', cwd: '/w' },
		{ id: 's1', track: 'planning', type: 'free', parent: SEAN, repo: 'acme/api', state: 'idle', cwd: '/w' },
		{ id: 'r1', track: 'api/review', type: 'free', parent: 'acme/api@planning', repo: 'acme/api', task: 'Review the API and fix it', state: 'working', status: 'reading routes', cwd: '/w', lead: 'acme/web@api/review' },
		{ id: 'r2', track: 'api/review', type: 'free', parent: 'acme/api@api/review', repo: 'acme/web', task: 'Write tests for /users', state: 'blocked', cwd: '/w' }
	] as const)
		bus.addSession(s);
	await system.messaging.send('acme/api@api/review', 'message', { to: 'acme/web@api/review', text: 'please add tests for /users' });
	await system.messaging.send('acme/web@api/review', 'message', { to: SEAN, text: 'Need a decision: keep the v1 routes?' });
	await system.issues.open('acme/api@planning', 'fix-login', 'Fix the login redirect', 'It loops after sign in.', null);
	await system.issues.open('acme/api@planning', 'rate-limits', 'Rate limit the public API', 'Bursts from one client slow everyone.', null);
	bus.changeIssue('acme/api#rate-limits', (i) => void (i.followers = ['acme/web', 'acme/infra']));
	system.issues.take('acme/api@api/review', 'acme/api#fix-login');
	system.issues.plan('acme/api@api/review', 'acme/api#fix-login', 'https://claude.ai/artifact/plan-fix-login', 'Phase 1: the redirect', true);
	system.issues.plan('acme/api@api/review', 'acme/api#fix-login', 'https://claude.ai/artifact/plan-fix-login-tests', 'Phase 2: the session tests', false);
	bus.putWorkPr({ slot: 'acme/api@api/review', repo: 'acme/api', head: 'api/review', base: 'main', title: 'Preview: the login redirect fix', about: 'acme/api#fix-login',
		number: 41, link: 'https://github.com/acme/api/pull/41', account: 'acme-bot', state: 'closed' });
	bus.putWorkPr({ slot: 'acme/api@api/review', repo: 'acme/infra', head: 'bootstrap-api-deploy', base: 'main', title: 'Bootstrap the API deploy', about: 'acme/api#fix-login',
		number: 12, link: 'https://github.com/acme/infra/pull/12', account: 'acme-bot' });
	await system.messaging.send('acme/api@api/review', 'ask', { kind: 'pr', text: 'Open a preview PR from api/review into main?', about: 'acme/api#fix-login' });
	const resources = { memory: { available: 4, total: 8, pressure: 'normal' }, swap: 1.5, disk: { free: 120, total: 460 }, load: { now: 3.2, cores: 8 } };
	const profiles: PageState['profiles'] = {
		profiles: [
			{ name: 'api-service', description: 'API work: contract tests before landing, OpenAPI kept in step.', skill_groups: ['testing'], skills: ['github-actions'],
				handlers: [{ handler: 'contract-tests' }, { handler: 'fix-failed-checks' }, { handler: 'comment-endpoints' }], used_by: ['acme/api'] },
			{ name: 'web-app', description: 'Svelte and Netlify work: web skills, screenshots before landing.', skill_groups: ['web', 'testing'], skills: ['questions'],
				handlers: [{ handler: 'dev-server-first' }, { event: 'agent_started', text: 'Pages live in src/routes; never edit the generated files under build/.' }, { handler: 'screenshots' }, { handler: 'contract-tests' }, { handler: 'fix-failed-checks' }, { event: 'landed', text: 'Post the Netlify preview link on the issue, with a line on what changed for users.' }], used_by: [] }
		],
		skill_groups: [
			{ name: 'core', description: 'What the brief leans on: planning, git, GitHub, and writing.', skills: ['plan', 'git-workflow', 'github', 'writing-style', 'code-quality', 'codebase-design'], used_by: [] },
			{ name: 'testing', description: 'Reviewing and testing code.', skills: ['code-review', 'grilling'], used_by: ['api-service', 'web-app'] },
			{ name: 'web', description: 'Serving and deploying web pages.', skills: ['netlify', 'serve', 'artifacts'], used_by: ['web-app'] }
		],
		handlers: [
			{ name: 'comment-endpoints', description: 'Document new endpoints on the issue.', event: 'landed', text: 'Comment the new endpoints on the issue, with an example request for each.', used_by: ['api-service'] },
			{ name: 'contract-tests', description: 'Every API change gets a contract test.', event: 'plan_approved', text: 'Write a contract test for each endpoint the plan changes before you change the endpoint.', used_by: ['api-service', 'web-app'] },
			{ name: 'read-the-readme', description: "Start from the repo's own docs.", event: 'agent_started', text: 'Read README.md and CLAUDE.md before anything else, and follow their conventions over your defaults.', used_by: [] },
			{ name: 'rebase-then-land', description: 'A behind branch rebases and tests before landing again.', event: 'land_refused', text: 'Rebase onto the origin default branch, run the full test suite, and only then send land again.', used_by: [] },
			{ name: 'dev-server-first', description: 'See the page running before changing it.', event: 'agent_started', text: 'Run the dev server with mise run dev and open it in Chrome before you change any page.', used_by: ['web-app'] },
			{ name: 'fix-failed-checks', description: 'Fix a failed check from its log before anything else.', event: 'pr_feedback', text: 'Read the failed check with gh run view --log-failed, fix it, and push again before answering any review.', used_by: ['api-service', 'web-app'] },
			{ name: 'screenshots', description: 'Phone and desktop screenshots of every changed page.', event: 'plan_approved', text: 'Before you ask to land, take phone and desktop screenshots of every page you changed and attach them to your done ask.\n\nName each file for its page and width.', used_by: ['web-app'] }
		],
		skills: (await model(system) as unknown as PageState).profiles.skills,
		base: { free: ['core'] }
	};
	bus.putRepo({ ...bus.repos()!.find((r) => r.repo === 'acme/api')!, settings: { profile: 'api-service', landing: 'push' } });
	return { ...(await model(system)), profiles, resources, throttle: system.throttle.view() } as PageState;
}
