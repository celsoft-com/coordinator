<script lang="ts">
	import { usePage, type DialogKind } from '#lib/page.svelte.ts';
	import { ISSUE_TYPES, isSlug, SLUG_RULE, type IssueType } from '#lib/schemas/issue.ts';
	import { issueHash, sessionHash, type SettingView } from '#lib/view.ts';
	import { Bot, CircleCheck, CirclePlus, MessageSquare, Send, Settings, Trash2 } from 'lucide-svelte';
	import { tick, untrack } from 'svelte';
	import Dialog from './Dialog.svelte';

	const page = usePage();
	const st = $derived(page.st);
	const dialogs: Partial<Record<DialogKind, HTMLDialogElement>> = $state({});

	let to = $state('');
	let text = $state('');
	let sendNote = $state('');

	let track = $state('');
	let type = $state('');
	let task = $state('');
	let repo = $state('');
	let startNote = $state('');
	const typeDesc = $derived(st?.types.find((t) => t.name === type)?.description ?? '');

	// A new issue is written in one box first; Haiku drafts its title, type, and slug, and then every field is Sean's to edit.
	let issueStep = $state<'write' | 'edit'>('write');
	let drafting = $state(false);
	let issueRepo = $state('');
	let slug = $state('');
	let title = $state('');
	let issueType = $state<IssueType>('task');
	let description = $state('');
	let issueNote = $state('');
	const slugError = $derived(
		!slug ? '' : !isSlug(slug) ? SLUG_RULE : st?.issues.some((i) => i.repo === issueRepo && i.slug === slug) ? `${issueRepo}#${slug} is taken. Choose another slug.` : ''
	);

	let target = $state('');
	let commentText = $state('');
	let commentNote = $state('');
	let closeText = $state('');
	let closeNote = $state('');

	let cleanup = $state<{ session: string; label: string; steps: { step: string; label: string; ticked: boolean }[]; changes: string[]; unpushed: string[] } | null>(null);
	let cleanupNote = $state('');

	let fields = $state<(SettingView & { input: string | boolean })[]>([]);
	let settingsNote = $state('');

	const live = $derived(st ? Object.keys(st.slots).sort() : []);

	$effect(() => {
		if (st && !type && st.types.length) type = st.types[0].name;
	});

	// Only a new ask opens a dialog: show reads the polled state, which must not reopen it on every poll.
	$effect(() => {
		const asked = page.dialog;
		if (asked) untrack(() => void show(asked.kind, asked.arg));
	});

	async function show(kind: DialogKind, arg: string): Promise<void> {
		if (kind === 'send') {
			if (arg) to = arg;
			sendNote = '';
		} else if (kind === 'start') startNote = '';
		else if (kind === 'issue') {
			issueNote = '';
			issueStep = 'write';
		}
		else if (kind === 'comment') {
			target = arg;
			commentNote = '';
		} else if (kind === 'close') {
			target = arg;
			closeNote = '';
		} else if (kind === 'settings') {
			fields = (st?.settings ?? []).map((f) => ({ ...f, input: f.type === 'boolean' ? Boolean(f.value) : String(f.value) }));
			settingsNote = '';
		} else if (kind === 'cleanup') {
			const r = await fetch('cleanup.json?s=' + encodeURIComponent(arg), { cache: 'no-store' });
			const p = await r.json();
			if (p.error) {
				page.note = p.error;
				return;
			}
			cleanup = p;
			cleanupNote = '';
		}
		await tick();
		dialogs[kind]?.showModal();
	}

	function close(kind: DialogKind): void {
		dialogs[kind]?.close();
	}

	async function send(e: SubmitEvent) {
		e.preventDefault();
		const out = await page.act({ type: 'message', body: { to, text } });
		if (out.error) return void (sendNote = out.error);
		text = '';
		close('send');
	}

	async function start(e: SubmitEvent) {
		e.preventDefault();
		const out = await page.act({ type: 'start', body: { type, track: track.trim(), task, repo } });
		if (out.error) return void (startNote = out.error);
		task = '';
		track = '';
		close('start');
		page.go(sessionHash(out.session));
	}

	/** Write: Haiku drafts the title, type, and slug from the text, which stays the description as typed. Edit: open it. */
	async function openIssue(e: SubmitEvent) {
		e.preventDefault();
		if (issueStep === 'write') {
			drafting = true;
			const out = await page.post('issue-draft', { text: description, repo: issueRepo });
			drafting = false;
			if (out.error) return void (issueNote = out.error);
			title = out.draft?.title ?? '';
			issueType = out.draft?.type ?? 'task';
			slug = out.draft?.slug ?? '';
			issueNote = out.draft ? '' : "Couldn't draft it. Fill in the title and slug.";
			issueStep = 'edit';
			return;
		}
		const body = Object.fromEntries(
			Object.entries({ slug: slug.trim(), title, type: issueType, description, repo: issueRepo }).filter(([, v]) => v)
		);
		const out = await page.act({ type: 'issue_open', body });
		if (out.error) return void (issueNote = out.error);
		close('issue');
		slug = title = description = issueRepo = '';
		issueType = 'task';
		issueStep = 'write';
		page.go(issueHash(out.issue));
	}

	async function comment(e: SubmitEvent) {
		e.preventDefault();
		const out = await page.act({ type: 'issue_comment', body: { issue: target, text: commentText } });
		if (out.error) return void (commentNote = out.error);
		commentText = '';
		close('comment');
	}

	async function closeIssue(e: SubmitEvent) {
		e.preventDefault();
		const out = await page.act({ type: 'issue_close', body: { issue: target, note: closeText } });
		if (out.error) return void (closeNote = out.error);
		closeText = '';
		close('close');
	}

	async function runCleanup(e: SubmitEvent) {
		e.preventDefault();
		const steps = cleanup!.steps.filter((s) => s.ticked).map((s) => s.step);
		const out = await page.post('cleanup', { session: cleanup!.session, steps });
		if (out.error) return void (cleanupNote = out.error);
		close('cleanup');
		page.go('');
		await page.poll();
	}

	async function saveSettings(e: SubmitEvent) {
		e.preventDefault();
		const values = Object.fromEntries(
			fields.map((f) => [f.name, f.type === 'boolean' ? f.input : f.type === 'integer' ? Number(f.input) : f.input])
		);
		const out = await page.post('settings', values);
		if (out.error) return void (settingsNote = out.error);
		close('settings');
		await page.poll();
	}
</script>

<Dialog id="send-dialog" form="send" title="Message a slot" sub="It reaches whichever agent drives the slot; a slot with no agent is brought back up."
	icon={Send} action="Send" note={sendNote} bind:el={dialogs.send} onsubmit={send}>
	<div class="sd-field">
		<label class="sd-field-label" for="to">To</label>
		<select class="sd-input sd-input-mono" id="to" bind:value={to}>
			{#each live as a (a)}<option value={a}>{a}</option>{/each}
		</select>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="text">Message</label>
		<textarea class="sd-input" id="text" rows="4" required bind:value={text}></textarea>
	</div>
</Dialog>

<Dialog id="start-dialog" form="start" title="Start agent" sub="It drives the repo's slot on the track: its own worktree, on a branch named for the track."
	icon={Bot} action="Start agent" note={startNote} bind:el={dialogs.start} onsubmit={start}>
	<div class="sd-field">
		<label class="sd-field-label" for="track">Track</label>
		<input class="sd-input sd-input-mono" id="track" required placeholder="web/login" autocapitalize="off" autocomplete="off" spellcheck="false" bind:value={track} />
		<span class="sd-field-hint">A git branch name. Agents in several repos share a track by naming the same one.</span>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="repo">Repo</label>
		<select class="sd-input sd-input-mono" id="repo" required bind:value={repo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r)}<option>{r}</option>{/each}
		</select>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="type">Agent type</label>
		<select class="sd-input" id="type" bind:value={type}>
			{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
		</select>
		<span class="sd-field-hint" id="type-desc">{typeDesc}</span>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="task">Task</label>
		<textarea class="sd-input" id="task" rows="4" required bind:value={task}></textarea>
	</div>
</Dialog>

<Dialog id="issue-dialog" form="issue" title="Open issue"
	sub={issueStep === 'write' ? 'Say what it is. A title, type, and slug are drafted for you to edit.' : "Check the draft. It goes last in its repo's order."}
	icon={CirclePlus} action={issueStep === 'write' ? (drafting ? 'Drafting…' : 'Draft issue') : 'Open issue'}
	disabled={drafting || (issueStep === 'edit' && !!slugError)} note={issueNote} bind:el={dialogs.issue} onsubmit={openIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="issue-repo">Repo</label>
		<select class="sd-input sd-input-mono" id="issue-repo" required bind:value={issueRepo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r)}<option>{r}</option>{/each}
		</select>
	</div>
	{#if issueStep === 'edit'}
		<div class="sd-field">
			<label class="sd-field-label" for="issue-title">Title</label>
			<input class="sd-input" id="issue-title" required bind:value={title} />
		</div>
		<div class="sd-field">
			<label class="sd-field-label" for="issue-type">Type</label>
			<select class="sd-input" id="issue-type" bind:value={issueType}>
				{#each ISSUE_TYPES as t (t)}<option value={t}>{t[0].toUpperCase() + t.slice(1)}</option>{/each}
			</select>
		</div>
		<div class="sd-field">
			<label class="sd-field-label" for="issue-slug">Slug</label>
			<input class="sd-input sd-input-mono" id="issue-slug" required autocapitalize="off" autocomplete="off" spellcheck="false"
				aria-invalid={slugError ? 'true' : undefined} aria-describedby="issue-slug-help" bind:value={slug} />
			{#if slugError}<span class="sd-field-error" id="issue-slug-help">{slugError}</span>{:else}<span class="sd-field-hint" id="issue-slug-help">{issueRepo || 'org/repo'}#{slug || 'slug'}</span>{/if}
		</div>
	{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="issue-description">{issueStep === 'write' ? 'What is it?' : 'Description'}</label>
		<textarea class="sd-input" id="issue-description" rows={issueStep === 'write' ? 6 : 4} required bind:value={description}
			placeholder={issueStep === 'write' ? 'The login page loops back to itself after SSO on Safari.' : undefined}></textarea>
	</div>
</Dialog>

<Dialog id="comment-dialog" form="comment" title="Comment" sub={target} icon={MessageSquare} action="Comment" size="sm"
	note={commentNote} bind:el={dialogs.comment} onsubmit={comment}>
	<div class="sd-field">
		<label class="sd-field-label" for="comment-text">Comment</label>
		<textarea class="sd-input" id="comment-text" rows="4" required bind:value={commentText}></textarea>
	</div>
</Dialog>

<Dialog id="close-dialog" form="close" title="Close issue" sub={target} icon={CircleCheck} action="Close issue" size="sm"
	note={closeNote} bind:el={dialogs.close} onsubmit={closeIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="close-text">What was done</label>
		<textarea class="sd-input" id="close-text" rows="3" required placeholder="Fixed in 4441b75." bind:value={closeText}></textarea>
	</div>
</Dialog>

<Dialog id="cleanup-dialog" form="cleanup" title="Clean up {cleanup?.label ?? ''}" sub="Steps run in this order. Forget tells every slot it messaged, then removes it and its messages."
	icon={Trash2} action="Clean up" danger note={cleanupNote} bind:el={dialogs.cleanup} onsubmit={runCleanup}>
	<div id="cleanup-steps" class="content-stack" style="gap: var(--space-2)">
		{#each cleanup?.steps ?? [] as s (s.step)}
			<label class="check"><input type="checkbox" id="step-{s.step}" data-step={s.step} bind:checked={s.ticked} />{s.label}</label>
		{/each}
	</div>
	<div id="cleanup-warnings" class="body-sm">
		{#if cleanup?.changes.length}
			<div data-test="changes"><b>Uncommitted changes in its worktree</b>, lost if the worktree is deleted:<pre>{cleanup.changes.join('\n')}</pre></div>
		{/if}
		{#if cleanup?.unpushed.length}
			<div data-test="unpushed"><b>Commits on no remote</b>, lost if the branch is deleted:<pre>{cleanup.unpushed.join('\n')}</pre></div>
		{/if}
	</div>
</Dialog>

<Dialog id="settings-dialog" form="settings" title="Server settings" sub="Saved on the bus; they apply at once."
	icon={Settings} action="Save" note={settingsNote} bind:el={dialogs.settings} onsubmit={saveSettings}>
	<div id="settings-fields" class="content-stack" style="gap: var(--space-4)">
		{#each fields as f (f.name)}
			{#if f.type === 'boolean'}
				<div class="sd-field">
					<label class="check"><input type="checkbox" id="set-{f.name}" data-setting={f.name} data-type="boolean" bind:checked={f.input as boolean} />{f.label}</label>
					<span class="sd-field-hint">{f.description}</span>
				</div>
			{:else}
				<div class="sd-field">
					<label class="sd-field-label" for="set-{f.name}">{f.label}</label>
					<input class="sd-input" class:sd-input-mono={f.type === 'string'} id="set-{f.name}" data-setting={f.name} data-type={f.type}
						type={f.type === 'integer' ? 'number' : 'text'} step={f.type === 'integer' ? 1 : undefined} bind:value={f.input} />
					<span class="sd-field-hint">{f.description}</span>
				</div>
			{/if}
		{/each}
	</div>
</Dialog>
