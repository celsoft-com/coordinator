/** The document store: pages published into an issue's documents with doc_publish, kept as versions, served behind each
 * document's key, and linked from the issue's plans. */

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { docOfPath, docPath } from '../src/lib/schemas/doc';
import { USER } from '../src/lib/server/model';
import { model } from '../src/lib/server/web/view';
import { add, makeSystem, refusal } from './helpers';

const SLOT = 'acme/api@a';
const ISSUE = 'acme/api#fix-login';
type Answer = Record<string, any>;

async function withIssue() {
	const made = makeSystem();
	add(made.system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'working' });
	await made.system.messaging.send(USER, 'issue_open', { slug: 'fix-login', title: 'Fix login', repo: 'acme/api', holder: SLOT });
	made.system.docs.base = 'https://mac.tailnet.ts.net:8787/';
	return made;
}

/** A plan page as the plan skill stages it: the renderer, its plan.json, and a mockup. */
function planFolder(tmp: string, gist: string): string {
	const dir = join(tmp, 'scratch', 'plan');
	mkdirSync(join(dir, 'mockups'), { recursive: true });
	writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Plan</title><script src="/docs/doc.js"></script>');
	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ gist }));
	writeFileSync(join(dir, 'mockups', 'page.html'), '<p>mockup</p>');
	return dir;
}

const send = (system: ReturnType<typeof makeSystem>['system'], sender: string, type: string, body: Record<string, unknown>) =>
	system.messaging.send(sender, type, body) as Promise<Answer>;

test('a document is named by its issue and its name, and served at the path that names them', () => {
	const doc = { issue: ISSUE, name: 'store-design' };
	expect(docPath(doc)).toBe('/docs/acme/api/fix-login/store-design');
	expect(docOfPath('/docs/acme/api/fix-login/store-design')).toEqual(doc);
	expect(docOfPath('https://mac.tailnet.ts.net:8787/docs/acme/api/fix-login/store-design/')).toEqual(doc);
	expect(docOfPath('/docs/acme/api/fix-login')).toBeNull();
	expect(docOfPath('/docs/acme/api/Fix_Login/store-design')).toBeNull();
});

test('doc_publish replaces the newest version until the issue lands, then adds the next, and answers with its link and folder', async () => {
	const { system, tmp } = await withIssue();
	const dir = planFolder(tmp, 'one');
	const first = await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: dir });
	expect(first).toMatchObject({ document: `${ISSUE}/store-design`, version: 1, link: 'https://mac.tailnet.ts.net:8787/docs/acme/api/fix-login/store-design' });
	expect(first.folder).toMatch(/state\/docs\/acme\/api\/fix-login\/store-design\/1$/);

	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ gist: 'two' }));
	const second = await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store, revised', path: dir });
	expect(second).toMatchObject({ version: 1, title: 'The store, revised' });
	const read = (version: number, path: string) => {
		const record = system.docs.get({ issue: ISSUE, name: 'store-design' })!;
		return system.docs.file(record, record.key, version, path);
	};
	expect(JSON.parse(readFileSync(read(1, 'plan.json')!, 'utf8'))).toEqual({ gist: 'two' });

	// Times are kept to the second, and a publish in the second a landing was made never replaces what landed.
	const tick = () => new Promise((ok) => setTimeout(ok, 1100));
	await tick();
	system.bus.record(SLOT, 'user', 'landed', { about: ISSUE, more: true });
	await tick();
	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ gist: 'three' }));
	const third = await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store, after', path: dir });
	expect(third).toMatchObject({ version: 2 });
	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ gist: 'four' }));
	await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store, after', path: dir });

	expect(system.docs.get({ issue: ISSUE, name: 'store-design' })!.versions.map((v) => v.n)).toEqual([1, 2]);
	expect(JSON.parse(readFileSync(read(1, 'plan.json')!, 'utf8'))).toEqual({ gist: 'two' });
	expect(JSON.parse(readFileSync(read(2, 'plan.json')!, 'utf8'))).toEqual({ gist: 'four' });
	expect(read(2, '')).toMatch(/index\.html$/);
	expect(read(2, 'mockups/page.html')).toBeTruthy();
});

test('a single page publishes as the document\'s index.html', async () => {
	const { system, tmp } = await withIssue();
	const file = join(tmp, 'report.html');
	writeFileSync(file, '<h1>Report</h1>');
	await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'report', title: 'Report', path: file });
	const record = system.docs.get({ issue: ISSUE, name: 'report' })!;
	expect(readFileSync(system.docs.file(record, record.key, 1, '')!, 'utf8')).toBe('<h1>Report</h1>');
});

test("a document's files are read only by its key, within its own version folder", async () => {
	const { system, tmp } = await withIssue();
	const dir = planFolder(tmp, 'one');
	writeFileSync(join(tmp, 'secret.txt'), 'secret');
	symlinkSync(join(tmp, 'secret.txt'), join(dir, 'linked.txt'));
	await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: dir });
	const record = system.docs.get({ issue: ISSUE, name: 'store-design' })!;
	expect(record.key.length).toBeGreaterThanOrEqual(32);
	expect(system.docs.file(record, 'wrong', 1, 'plan.json')).toBeNull();
	expect(system.docs.file(record, record.key, 2, 'plan.json')).toBeNull();
	expect(system.docs.file(record, record.key, 1, '../doc.json')).toBeNull();
	expect(system.docs.file(record, record.key, 1, '../../../../../secret.txt')).toBeNull();
	expect(system.docs.file(record, record.key, 1, 'linked.txt')).toBeNull();
});

test('doc_publish refuses a missing path, a folder with no index.html, a bad name, and a slot of another repo', async () => {
	const { system, tmp } = await withIssue();
	const empty = join(tmp, 'empty');
	mkdirSync(empty);
	const publish = (sender: string, body: Record<string, unknown>) =>
		refusal(() => send(system, sender, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: planFolder(tmp, 'x'), ...body }));
	expect((await publish(SLOT, { path: join(tmp, 'nowhere') })).message).toMatch(/nothing is at/);
	expect((await publish(SLOT, { path: empty })).message).toMatch(/has no index\.html/);
	expect((await publish(SLOT, { name: 'Store Design' })).message).toMatch(/document's name is/);
	expect((await publish(SLOT, { issue: 'acme/api#nope' })).message).toMatch(/no issue acme\/api#nope/);
	add(system, 'w', { repo: 'acme/web', track: 'w' });
	expect((await publish('acme/web@w', {})).message).toMatch(/only its own slots publish its documents/);
	expect(system.docs.of(ISSUE)).toEqual([]);
});

test("a plan linking to a document keeps its path, and an approval records the version it was given to", async () => {
	const { system, tmp } = await withIssue();
	const dir = planFolder(tmp, 'one');
	const { link } = await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: dir });
	await send(system, SLOT, 'issue_plan', { issue: ISSUE, link, name: 'Phase 1' });
	expect(system.bus.issue(ISSUE)!.plans[0]).toMatchObject({ link: '/docs/acme/api/fix-login/store-design', approved_version: null });

	await send(system, USER, 'issue_plan', { issue: ISSUE, link: '/docs/acme/api/fix-login/store-design', approved: true });
	expect(system.bus.issue(ISSUE)!.plans[0]).toMatchObject({ approved_version: 1 });
	await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: dir });
	await send(system, USER, 'issue_plan', { issue: ISSUE, link, approved: true });
	expect(system.bus.issue(ISSUE)!.plans).toHaveLength(1);
	expect(system.bus.issue(ISSUE)!.plans[0]).toMatchObject({ approved_version: 1 });

	expect((await refusal(() => send(system, SLOT, 'issue_plan', { issue: ISSUE, link: 'http://127.0.0.1:8787/docs/acme/api/fix-login/nope' }))).message).toMatch(/no document/);
	expect((await refusal(() => send(system, SLOT, 'issue_plan', { issue: ISSUE, link: 'http://example.com/plan' }))).message).toMatch(/https URL, or a document link/);
});

test('a plan moves to a document in place with replaces, keeping its name and approval, even on a closed issue', async () => {
	const { system, tmp } = await withIssue();
	const old = 'https://claude.ai/artifact/old';
	await send(system, SLOT, 'issue_plan', { issue: ISSUE, link: old, name: 'Phase 1', approved: true });
	await send(system, SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/other' });
	const approvedAt = system.bus.issue(ISSUE)!.plans[0].approved_at;
	await send(system, USER, 'issue_close', { issue: ISSUE, note: 'done' });

	const { link } = await send(system, USER, 'doc_publish', { issue: ISSUE, name: 'phase-1', title: 'Phase 1', path: planFolder(tmp, 'one') });
	await send(system, USER, 'issue_plan', { issue: ISSUE, link, replaces: old });
	const plans = system.bus.issue(ISSUE)!.plans;
	expect(plans).toHaveLength(2);
	expect(plans[0]).toMatchObject({ name: 'Phase 1', link: '/docs/acme/api/fix-login/phase-1', by: SLOT, approved_at: approvedAt, approved_version: 1 });
	expect(plans[1]).toMatchObject({ link: 'https://claude.ai/artifact/other', approved_at: null });

	expect((await refusal(() => send(system, USER, 'issue_plan', { issue: ISSUE, link, replaces: old }))).message).toMatch(/has no plan https:\/\/claude\.ai\/artifact\/old to replace/);
	expect((await refusal(() => send(system, USER, 'issue_plan', { issue: ISSUE, link, replaces: 'https://claude.ai/artifact/other' }))).message).toMatch(/already another plan/);
	expect((await refusal(() => send(system, SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/x', replaces: link }))).message).toMatch(/did not close it/);
});

test('issues lists each issue\'s documents with their newest folders, and the page shows them, kept after the issue closes', async () => {
	const { system, tmp } = await withIssue();
	await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: planFolder(tmp, 'one') });
	const listed = (await send(system, SLOT, 'issues', { repo: 'acme/api' })).issues[0];
	expect(listed.docs).toMatchObject([{ document: `${ISSUE}/store-design`, title: 'The store', version: 1 }]);
	await send(system, USER, 'issue_close', { issue: ISSUE, note: 'done' });
	const page = (await model(system)) as Answer;
	const shown = page.issues.find((i: Answer) => i.address === ISSUE);
	expect(shown.docs).toMatchObject([{ address: `${ISSUE}/store-design`, path: '/docs/acme/api/fix-login/store-design', versions: [1] }]);
	expect(shown.docs[0].frame).toMatch(/^\/docs\/acme\/api\/fix-login\/store-design\/f\/[\w-]+\/1\/index\.html$/);
});

test('anyone deletes any plan at any time, closed issues included, and its document stays', async () => {
	const { system, tmp } = await withIssue();
	const { link } = await send(system, SLOT, 'doc_publish', { issue: ISSUE, name: 'store-design', title: 'The store', path: planFolder(tmp, 'one') });
	await send(system, SLOT, 'issue_plan', { issue: ISSUE, link, name: 'Phase 1', approved: true });
	await send(system, SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/two', name: 'Phase 2' });
	add(system, 'w', { repo: 'acme/web', track: 'w' });

	await send(system, 'acme/web@w', 'issue_plan_delete', { issue: ISSUE, link });
	expect(system.bus.issue(ISSUE)!.plans.map((p) => p.name)).toEqual(['Phase 2']);
	expect(system.docs.of(ISSUE)).toHaveLength(1);
	expect(system.bus.messages().some((m) => m.to === SLOT && m.body.event === 'plan deleted')).toBe(true);

	await send(system, USER, 'issue_close', { issue: ISSUE, note: 'done' });
	await send(system, SLOT, 'issue_plan_delete', { issue: ISSUE, link: 'https://claude.ai/artifact/two' });
	expect(system.bus.issue(ISSUE)!.plans).toEqual([]);
	expect((await refusal(() => send(system, SLOT, 'issue_plan_delete', { issue: ISSUE, link }))).message).toMatch(/has no plan \/docs\/acme\/api\/fix-login\/store-design/);
});
