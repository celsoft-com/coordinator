<script lang="ts">
	import { usePage, type DialogKind } from '#lib/page.svelte.ts';
	import { fieldError } from '#lib/schemas/check.ts';
	import { ISSUE_TYPES, IssueTitle, Slug, type IssueType } from '#lib/schemas/issue.ts';
	import { isRepo, REPO_RULE, repoFrom } from '#lib/schemas/repo.ts';
	import { SETTINGS } from '#lib/schemas/settings.ts';
	import { caseClash, Track } from '#lib/schemas/track.ts';
	import { issueHash, repoHash, sessionHash, type SettingView } from '#lib/view.ts';
	import { Bot, CircleCheck, CirclePlus, FolderGit2, FolderMinus, Forward, MessageSquare, Send, Settings, Trash2 } from 'lucide-svelte';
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
	let leash = $state<'gated' | 'free'>('gated');
	let keepOpen = $state(false);
	let repo = $state('');
	let startNote = $state('');
	const typeDesc = $derived(st?.types.find((t) => t.name === type)?.description ?? '');

	/** What is wrong with a track for a repo, as far as the page can tell: the shared Track schema, then the repo's default
	 * branch and the tracks it shows. The server checks the rest with git. */
	function trackError(name: string, repoName: string): string {
		const t = name.trim();
		if (!t) return '';
		const shape = fieldError(Track, t);
		if (shape) return shape;
		const main = st?.repos.find((r) => r.repo === repoName)?.default_branch;
		if (main && main.toLowerCase() === t.toLowerCase()) return `${t} is the default branch of ${repoName}. Name a track of its own.`;
		const other = caseClash(t, st ? Object.values(st.sessions).map((x) => x.track) : []);
		return other ? `${t} differs from ${other} only by case. Name it ${other} or something else.` : '';
	}
	const startTrackError = $derived(trackError(track, repo));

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
		!slug ? '' : fieldError(Slug, slug) || (st?.issues.some((i) => i.repo === issueRepo && i.slug === slug) ? `${issueRepo}#${slug} is taken. Choose another slug.` : '')
	);
	const titleError = $derived(title ? fieldError(IssueTitle, title) : '');

	let target = $state('');
	let commentText = $state('');
	let commentNote = $state('');
	let closeText = $state('');
	let closeNote = $state('');

	let cleanup = $state<{ session: string; label: string; steps: { step: string; label: string; ticked: boolean }[]; changes: string[]; unpushed: string[]; landed: boolean; stage: string | null } | null>(null);
	let cleanupNote = $state('');

	let fields = $state<(SettingView & { input: string | boolean })[]>([]);
	const settingValue = (f: SettingView & { input: string | boolean }) => (f.type === 'integer' ? Number(f.input) : f.input);
	const settingErrors = $derived(
		Object.fromEntries(fields.map((f) => [f.name, SETTINGS[f.name] ? fieldError(SETTINGS[f.name].schema, settingValue(f)) : '']))
	);
	let settingsNote = $state('');

	// Working an issue: a new track for it, its agent holding the issue, or the issue passed to a slot of its repo.
	const workedIssue = $derived(st?.issues.find((i) => i.address === target));
	let trackName = $state('');
	let trackType = $state('');
	let trackTask = $state('');
	let trackNote = $state('');
	let naming = $state(false);
	let trackHint = $state('');
	const issueTrackError = $derived(trackError(trackName, workedIssue?.repo ?? ''));
	/** While the track's agent starts: its own Session joins the track's repos then, which must not read as a clash. */
	let starting = $state(false);
	/** The repos already on a track by that name, which a new agent on it would join. */
	const trackRepos = $derived(
		st ? [...new Set(Object.values(st.sessions).filter((s) => s.track === trackName.trim()).map((s) => s.repo ?? ''))].sort() : []
	);
	let passTo = $state('');
	let passText = $state('');
	let passNote = $state('');
	/** Every slot the page shows in the issue's repo, the only slots that may hold it. */
	const compatible = $derived(
		st && workedIssue
			? Object.entries(st.slots)
					.filter(([slot]) => slot.startsWith(workedIssue.repo + '@'))
					.map(([slot, id]) => ({ slot, state: st.sessions[id].ended ? 'no agent running' : st.sessions[id].state }))
					.sort((a, b) => a.slot.localeCompare(b.slot))
			: []
	);

	const live = $derived(st ? Object.keys(st.slots).sort() : []);

	// Adding a repo: whatever names it is corrected to org/repo as it is typed, and Add waits until it is exactly that.
	let newRepo = $state('');
	let correctedFrom = $state('');
	let adding = $state(false);
	let repoNote = $state('');
	const keptAlready = $derived(st?.repos.find((r) => r.repo.toLowerCase() === newRepo.toLowerCase())?.repo ?? '');
	const repoError = $derived(!newRepo.trim() ? '' : !isRepo(newRepo) ? REPO_RULE : keptAlready ? `${keptAlready} is already kept.` : '');

	function typeRepo(value: string): void {
		const named = repoFrom(value);
		if (named && named !== value) {
			correctedFrom = value.trim();
			newRepo = named;
		} else {
			if (value !== newRepo) correctedFrom = '';
			newRepo = value;
		}
	}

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
			issueRepo = arg;
			issueNote = '';
			issueStep = 'write';
		}
		else if (kind === 'comment') {
			target = arg;
			commentNote = '';
		} else if (kind === 'close') {
			target = arg;
			closeNote = '';
		} else if (kind === 'track') {
			target = arg;
			const i = st?.issues.find((x) => x.address === arg);
			trackName = i?.slug ?? '';
			trackType = st?.types[0]?.name ?? '';
			trackTask =
				`Work on the issue ${arg}: ${i?.title ?? ''}.` +
				(i?.description ? `\n\n${i.description}` : '') +
				`\n\nYou hold this issue. When your work has landed, send landed with the commit it landed as and about: the issue, which closes it.`;
			trackNote = '';
			trackHint = '';
			starting = false;
			void nameTrack(arg);
		} else if (kind === 'pass') {
			target = arg;
			passTo = '';
			passText = '';
			passNote = '';
		} else if (kind === 'repo') {
			newRepo = correctedFrom = repoNote = '';
			adding = false;
		} else if (kind === 'forget-repo') {
			target = arg;
			forgetNote = '';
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

	/** The issue's slug as its track, unless a track already has that name: then a distinctive one Haiku names. */
	async function nameTrack(issue: string): Promise<void> {
		naming = true;
		const out = await page.post('track-draft', { issue });
		naming = false;
		if (out.error || target !== issue) return;
		if (out.track) trackName = out.track;
		if (out.suggested) trackHint = `${out.slug} is already a track, so this name was suggested.`;
		else if (!out.track) trackHint = `${out.slug} is already a track. Name this one something else.`;
	}

	/** Start an agent on a new track in the issue's repo, then give the issue to its slot. */
	async function startTrack(e: SubmitEvent) {
		e.preventDefault();
		const issue = workedIssue!;
		starting = true;
		const out = await page.act({ type: 'start', body: { type: trackType, track: trackName.trim(), task: trackTask, repo: issue.repo } });
		if (out.error) {
			starting = false;
			return void (trackNote = out.error);
		}
		const held = await page.act({ type: 'issue_assign', body: { issue: issue.address, to: out.started } });
		if (held.error) return void (trackNote = `Started ${out.started}, but it could not take the issue: ${held.error}`);
		close('track');
		page.go(sessionHash(out.session));
	}

	/** Give the issue to a slot of its repo, then tell the slot over the bus, which brings it up if no agent is running. */
	async function passIssue(e: SubmitEvent) {
		e.preventDefault();
		const issue = workedIssue!;
		const held = await page.act({ type: 'issue_assign', body: { issue: issue.address, to: passTo } });
		if (held.error) return void (passNote = held.error);
		const text = `You hold the issue ${issue.address} now: ${issue.title}.` + (passText.trim() ? `\n\n${passText.trim()}` : '');
		const sent = await page.act({ type: 'message', body: { to: passTo, text, about: issue.address } });
		if (sent.error) return void (passNote = `${passTo} holds it, but the message failed: ${sent.error}`);
		close('pass');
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
		const out = await page.act({ type: 'start', body: { type, track: track.trim(), task, repo, leash, keep_open: keepOpen } });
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

	async function addRepo(e: SubmitEvent) {
		e.preventDefault();
		adding = true;
		const out = await page.act({ type: 'repo_add', body: { repo: newRepo } });
		adding = false;
		if (out.error) return void (repoNote = out.error);
		close('repo');
		page.go(repoHash(out.repo.repo));
	}

	let forgetNote = $state('');

	async function forgetRepo(e: SubmitEvent) {
		e.preventDefault();
		const out = await page.act({ type: 'repo_forget', body: { repo: target } });
		if (out.error) return void (forgetNote = out.error);
		close('forget-repo');
		page.go('#repos');
	}

	async function saveSettings(e: SubmitEvent) {
		e.preventDefault();
		const values = Object.fromEntries(fields.map((f) => [f.name, settingValue(f)]));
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
	icon={Bot} action="Start agent" disabled={!!startTrackError} note={startNote} bind:el={dialogs.start} onsubmit={start}>
	<div class="sd-field">
		<label class="sd-field-label" for="track">Track</label>
		<input class="sd-input sd-input-mono" id="track" required placeholder="web/login" autocapitalize="off" autocomplete="off" spellcheck="false"
			aria-invalid={startTrackError ? 'true' : undefined} aria-describedby="track-help" bind:value={track} />
		{#if startTrackError}<span class="sd-field-error" id="track-help">{startTrackError}</span>
		{:else}<span class="sd-field-hint" id="track-help">A git branch name. Agents in several repos share a track by naming the same one.</span>{/if}
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="repo">Repo</label>
		<select class="sd-input sd-input-mono" id="repo" required bind:value={repo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r.repo)}<option>{r.repo}</option>{/each}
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
	<div class="sd-field">
		<label class="sd-field-label" for="leash">Leash</label>
		<select class="sd-input" id="leash" bind:value={leash}>
			<option value="gated">Gated: asks you before building and before landing</option>
			<option value="free">Free: builds and lands without asking first</option>
		</select>
	</div>
	<label class="check"><input type="checkbox" id="keep-open" bind:checked={keepOpen} />Keep it open after its work lands</label>
</Dialog>

<Dialog id="issue-dialog" form="issue" title="Open issue"
	sub={issueStep === 'write' ? 'Say what it is. A title, type, and slug are drafted for you to edit.' : "Check the draft. It goes last in its repo's order."}
	icon={CirclePlus} action={issueStep === 'write' ? (drafting ? 'Drafting…' : 'Draft issue') : 'Open issue'}
	disabled={drafting || (issueStep === 'edit' && (!!slugError || !!titleError))} note={issueNote} bind:el={dialogs.issue} onsubmit={openIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="issue-repo">Repo</label>
		<select class="sd-input sd-input-mono" id="issue-repo" required bind:value={issueRepo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r.repo)}<option>{r.repo}</option>{/each}
		</select>
	</div>
	{#if issueStep === 'edit'}
		<div class="sd-field">
			<label class="sd-field-label" for="issue-title">Title</label>
			<input class="sd-input" id="issue-title" required aria-invalid={titleError ? 'true' : undefined} aria-describedby="issue-title-help" bind:value={title} />
			{#if titleError}<span class="sd-field-error" id="issue-title-help">{titleError}</span>{/if}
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

<Dialog id="track-dialog" form="issue-track" title="Start track" sub="A new agent on its own track in {workedIssue?.repo ?? 'the repo'}, holding {target}."
	icon={Bot} action={naming ? 'Naming…' : starting ? 'Starting…' : 'Start track'} disabled={naming || starting || !!issueTrackError} note={trackNote} bind:el={dialogs.track} onsubmit={startTrack}>
	<div class="sd-field">
		<label class="sd-field-label" for="track-name">Track</label>
		<input class="sd-input sd-input-mono" id="track-name" required autocapitalize="off" autocomplete="off" spellcheck="false"
			aria-invalid={issueTrackError ? 'true' : undefined} aria-describedby="track-name-help" bind:value={trackName} />
		<span id="track-name-help" class="sd-field-hint">
			{#if issueTrackError && !starting}<span class="sd-field-error">{issueTrackError}</span>
			{:else if trackRepos.length && !starting}<span class="sd-field-error">{trackName.trim()} is already a track in {trackRepos.join(', ')}; starting here joins it.</span>
			{:else if trackHint}{trackHint}
			{:else}{workedIssue?.repo ?? 'org/repo'}@{trackName || 'track'}{/if}
		</span>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="track-type">Agent type</label>
		<select class="sd-input" id="track-type" bind:value={trackType}>
			{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
		</select>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="track-task">Task</label>
		<textarea class="sd-input" id="track-task" rows="6" required bind:value={trackTask}></textarea>
	</div>
</Dialog>

<Dialog id="pass-dialog" form="issue-pass" title="Pass to slot" sub="Give {target} to a slot of {workedIssue?.repo ?? 'its repo'} and tell it over the bus."
	icon={Forward} action="Pass issue" disabled={!passTo} note={passNote} bind:el={dialogs.pass} onsubmit={passIssue}>
	{#if compatible.length}
		<div class="sd-field">
			<span class="sd-field-label" id="pass-to-label">Slot</span>
			<div class="content-stack" style="gap: var(--space-2)" role="radiogroup" aria-labelledby="pass-to-label">
				{#each compatible as c (c.slot)}
					<label class="check"><input type="radio" name="pass-to" value={c.slot} data-slot={c.slot} bind:group={passTo} /><span class="mono">{c.slot}</span><span class="body-sm sub">{c.state}</span></label>
				{/each}
			</div>
			<span class="sd-field-hint">A slot with no agent running is brought back up by the message.</span>
		</div>
		<div class="sd-field">
			<label class="sd-field-label" for="pass-text">Note</label>
			<textarea class="sd-input" id="pass-text" rows="3" placeholder="Anything it should know." bind:value={passText}></textarea>
		</div>
	{:else}
		<p class="body sub" data-test="no-slots">No slot of {workedIssue?.repo ?? 'its repo'} yet. Start a track for it instead.</p>
	{/if}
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
		{#if cleanup && cleanup.stage && !cleanup.landed}
			<div data-test="not-landed"><b>Its work has not landed</b>: its stage is <span class="mono">{cleanup.stage}</span>, so the worktree and branch are left unticked.</div>
		{/if}
		{#if cleanup?.changes.length}
			<div data-test="changes"><b>Uncommitted changes in its worktree</b>, lost if the worktree is deleted:<pre>{cleanup.changes.join('\n')}</pre></div>
		{/if}
		{#if cleanup?.unpushed.length}
			<div data-test="unpushed"><b>Commits on no remote</b>, lost if the branch is deleted:<pre>{cleanup.unpushed.join('\n')}</pre></div>
		{/if}
	</div>
</Dialog>

<Dialog id="repo-dialog" form="add-repo" title="Add repo" sub="Keeps the clone at its place under repos, or clones it from GitHub there first."
	icon={FolderGit2} action={adding ? 'Adding' : 'Add repo'} disabled={adding || !isRepo(newRepo) || !!keptAlready} note={repoNote} bind:el={dialogs.repo} onsubmit={addRepo}>
	<div class="sd-field">
		<label class="sd-field-label" for="new-repo">Repo</label>
		<input class="sd-input sd-input-mono" id="new-repo" required placeholder="org/repo or a GitHub URL" autocapitalize="off" autocomplete="off" spellcheck="false"
			bind:value={() => newRepo, typeRepo} />
		{#if repoError}<span class="sd-field-error" id="new-repo-help">{repoError}</span>
		{:else if correctedFrom}<span class="sd-field-hint" id="new-repo-help">Corrected from {correctedFrom}.</span>
		{:else}<span class="sd-field-hint" id="new-repo-help">org/repo, or any GitHub URL to the repo or a page in it.</span>{/if}
	</div>
</Dialog>

<Dialog id="forget-repo-dialog" form="forget-repo-form" title="Forget {target}" sub="The bus stops keeping it: agents can no longer start in it. Its clone, branches, and worktrees stay on disk."
	icon={FolderMinus} action="Forget repo" danger size="sm" note={forgetNote} bind:el={dialogs['forget-repo']} onsubmit={forgetRepo}>
	<p class="body-sm sub">Add it again at any time.</p>
</Dialog>

<Dialog id="settings-dialog" form="settings" title="Server settings" sub="Saved on the bus; they apply at once."
	icon={Settings} action="Save" disabled={Object.values(settingErrors).some(Boolean)} note={settingsNote} bind:el={dialogs.settings} onsubmit={saveSettings}>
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
						type={f.type === 'integer' ? 'number' : 'text'} step={f.type === 'integer' ? 1 : undefined}
						aria-invalid={settingErrors[f.name] ? 'true' : undefined} bind:value={f.input} />
					{#if settingErrors[f.name]}<span class="sd-field-error" data-setting-error={f.name}>{settingErrors[f.name]}</span>{/if}
					<span class="sd-field-hint">{f.description}</span>
				</div>
			{/if}
		{/each}
	</div>
</Dialog>
