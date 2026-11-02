<script lang="ts">
	import { usePage, type DialogKind } from '#lib/page.svelte.ts';
	import { issueHash, sessionHash, type SettingView } from '#lib/view.ts';
	import { tick, untrack } from 'svelte';

	const page = usePage();
	const st = $derived(page.st);
	const dialogs: Partial<Record<DialogKind, HTMLDialogElement>> = $state({});

	let to = $state('');
	let text = $state('');
	let sendNote = $state('');

	let key = $state('');
	let type = $state('');
	let task = $state('');
	let repo = $state('');
	let startNote = $state('');
	const typeDesc = $derived(st?.types.find((t) => t.name === type)?.description ?? '');

	let issueRepo = $state('');
	let slug = $state('');
	let title = $state('');
	let description = $state('');
	let issueNote = $state('');

	let target = $state('');
	let commentText = $state('');
	let commentNote = $state('');
	let closeText = $state('');
	let closeNote = $state('');

	let cleanup = $state<{ session: string; label: string; steps: { step: string; label: string; ticked: boolean }[]; changes: string[]; unpushed: string[] } | null>(null);
	let cleanupNote = $state('');

	let fields = $state<(SettingView & { input: string | boolean })[]>([]);
	let settingsNote = $state('');

	const live = $derived(st ? Object.keys(st.addresses).sort() : []);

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
		else if (kind === 'issue') issueNote = '';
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
		const out = await page.act({ type: 'start', body: { type, key: key.trim(), task, repo } });
		if (out.error) return void (startNote = out.error);
		task = '';
		key = '';
		close('start');
		page.go(sessionHash(out.session));
	}

	async function openIssue(e: SubmitEvent) {
		e.preventDefault();
		const body = Object.fromEntries(
			Object.entries({ slug: slug.trim(), title, description, repo: issueRepo }).filter(([, v]) => v)
		);
		const out = await page.act({ type: 'issue_open', body });
		if (out.error) return void (issueNote = out.error);
		close('issue');
		slug = title = description = issueRepo = '';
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

<dialog id="send-dialog" bind:this={dialogs.send}>
	<h2>Message a lane</h2>
	<div id="send-note" class="mute">{sendNote}</div>
	<form id="send" onsubmit={send}>
		<select id="to" aria-label="to" bind:value={to}>
			{#each live as a (a)}<option value={a}>{a}</option>{/each}
		</select>
		<textarea id="text" rows="4" required aria-label="message" bind:value={text}></textarea>
		<div class="actions">
			<button type="button" class="quiet" data-close="send-dialog" onclick={() => close('send')}>Cancel</button><button>Send</button>
		</div>
	</form>
</dialog>

<dialog id="issue-dialog" bind:this={dialogs.issue}>
	<h2>Open an issue</h2>
	<div id="issue-note" class="mute">{issueNote}</div>
	<form id="issue" onsubmit={openIssue}>
		<select id="issue-repo" aria-label="repo" required bind:value={issueRepo}>
			<option value="">Repo</option>
			{#each st?.repos ?? [] as r (r)}<option>{r}</option>{/each}
		</select>
		<input id="issue-slug" required placeholder="Slug, such as fix-login" aria-label="slug" autocapitalize="off" autocomplete="off" spellcheck="false" bind:value={slug} />
		<input id="issue-title" required placeholder="Title" aria-label="title" bind:value={title} />
		<textarea id="issue-description" rows="4" placeholder="Description" aria-label="description" bind:value={description}></textarea>
		<div class="actions">
			<button type="button" class="quiet" data-close="issue-dialog" onclick={() => close('issue')}>Cancel</button><button>Open</button>
		</div>
	</form>
</dialog>

<dialog id="comment-dialog" bind:this={dialogs.comment}>
	<h2>Comment</h2>
	<div id="comment-note" class="mute">{commentNote}</div>
	<form id="comment" onsubmit={comment}>
		<textarea id="comment-text" rows="4" required aria-label="comment" bind:value={commentText}></textarea>
		<div class="actions">
			<button type="button" class="quiet" data-close="comment-dialog" onclick={() => close('comment')}>Cancel</button><button>Comment</button>
		</div>
	</form>
</dialog>

<dialog id="close-dialog" bind:this={dialogs.close}>
	<h2>Close the issue</h2>
	<div id="close-note" class="mute">{closeNote}</div>
	<form id="close" onsubmit={closeIssue}>
		<textarea id="close-text" rows="3" required placeholder="What was done, or why it is closed" aria-label="closing note" bind:value={closeText}></textarea>
		<div class="actions">
			<button type="button" class="quiet" data-close="close-dialog" onclick={() => close('close')}>Cancel</button><button>Close it</button>
		</div>
	</form>
</dialog>

<dialog id="cleanup-dialog" bind:this={dialogs.cleanup}>
	<h2>Clean up <span id="cleanup-label">{cleanup?.label ?? ''}</span></h2>
	<div id="cleanup-note" class="mute">{cleanupNote}</div>
	<form id="cleanup" onsubmit={runCleanup}>
		<div id="cleanup-steps">
			{#each cleanup?.steps ?? [] as s (s.step)}
				<div class="field check">
					<input type="checkbox" id="step-{s.step}" data-step={s.step} bind:checked={s.ticked} />
					<label for="step-{s.step}">{s.label}</label>
				</div>
			{/each}
		</div>
		<div id="cleanup-warnings" class="mute">
			{#if cleanup?.changes.length}
				<div data-test="changes"><b>Uncommitted changes in its worktree</b>, lost if the worktree is deleted:<pre>{cleanup.changes.join('\n')}</pre></div>
			{/if}
			{#if cleanup?.unpushed.length}
				<div data-test="unpushed"><b>Commits on no remote</b>, lost if the branch is deleted:<pre>{cleanup.unpushed.join('\n')}</pre></div>
			{/if}
		</div>
		<p class="mute">Steps run in this order. Forget tells every lane it messaged, then removes it and its messages.</p>
		<div class="actions">
			<button type="button" class="quiet" data-close="cleanup-dialog" onclick={() => close('cleanup')}>Cancel</button><button>Clean up</button>
		</div>
	</form>
</dialog>

<dialog id="settings-dialog" bind:this={dialogs.settings}>
	<h2>Server settings</h2>
	<div id="settings-note" class="mute">{settingsNote}</div>
	<form id="settings" onsubmit={saveSettings}>
		<div id="settings-fields">
			{#each fields as f (f.name)}
				{#if f.type === 'boolean'}
					<div class="field check">
						<input type="checkbox" id="set-{f.name}" data-setting={f.name} data-type="boolean" bind:checked={f.input as boolean} />
						<label for="set-{f.name}">{f.label}</label>
						<div class="mute">{f.description}</div>
					</div>
				{:else}
					<div class="field">
						<label for="set-{f.name}">{f.label}</label>
						<input id="set-{f.name}" data-setting={f.name} data-type={f.type} type={f.type === 'integer' ? 'number' : 'text'} step={f.type === 'integer' ? 1 : undefined} bind:value={f.input} />
						<div class="mute">{f.description}</div>
					</div>
				{/if}
			{/each}
		</div>
		<div class="actions">
			<button type="button" class="quiet" data-close="settings-dialog" onclick={() => close('settings')}>Cancel</button><button>Save</button>
		</div>
	</form>
</dialog>

<dialog id="start-dialog" bind:this={dialogs.start}>
	<h2>Start an agent</h2>
	<div id="start-note" class="mute">{startNote}</div>
	<form id="start" onsubmit={start}>
		<input id="key" required placeholder="Lane, such as fix-login or web/login" aria-label="lane" autocapitalize="off" autocomplete="off" spellcheck="false" bind:value={key} />
		<select id="type" aria-label="agent type" bind:value={type}>
			{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
		</select>
		<div id="type-desc" class="mute">{typeDesc}</div>
		<textarea id="task" rows="4" required placeholder="Task" aria-label="task" bind:value={task}></textarea>
		<select id="repo" aria-label="repo" required bind:value={repo}>
			<option value="">Repo</option>
			{#each st?.repos ?? [] as r (r)}<option>{r}</option>{/each}
		</select>
		<div class="actions">
			<button type="button" class="quiet" data-close="start-dialog" onclick={() => close('start')}>Cancel</button><button>Start</button>
		</div>
	</form>
</dialog>
