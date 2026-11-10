<script lang="ts">
	import { tick, untrack } from 'svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { ago, issueHash, repoGithubUrl, repoSecretsHash, repoSettingsHash, STATE_BADGE, type ChangeView, type ChangesPage, type RepoDetail } from '#lib/view.ts';
	import { settingLabel } from '#lib/schemas/repoSettings.ts';
	import { actionsFor, profileHash, profilesFor } from '#lib/schemas/profiles.ts';
	import { ChevronDown, ChevronRight, ExternalLink, Folder, FolderMinus, GitBranch, GitCommitHorizontal, GitPullRequest, KeyRound, RefreshCw, Settings, SquareTerminal, Play } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Panel from './Panel.svelte';
	import PropertyList from './PropertyList.svelte';
	import SlotLink from './SlotLink.svelte';

	/** One repo: its record, its open and held issues, then its branches and worktrees from git, each branch joined to the slot on it,
	 * and last the worktrees outside the layout. Asked of the bus as user on opening, every few seconds, and on Refresh. */
	let { repo }: { repo: string } = $props();
	const page = usePage();
	let d = $state<RepoDetail | null>(null);
	let error = $state('');
	const REREAD_MS = 5000;

	async function load(fresh = false): Promise<void> {
		const asked = repo;
		const out = await page.post('act', { type: 'repos', body: fresh ? { repo: asked, fresh } : { repo: asked } });
		if (asked !== repo) return;
		error = out.error ?? '';
		d = out.error ? null : (out as RepoDetail);
	}

	let changes = $state<ChangeView[]>([]);
	let more = $state(false);

	/** The newest page of its Change Summaries, or with before the page older than the last one shown; never polled. */
	async function loadChanges(before?: number): Promise<void> {
		const asked = repo;
		const out = (await page.post('act', { type: 'changes', body: before ? { repo: asked, before } : { repo: asked } })) as ChangesPage & { error?: string };
		if (asked !== repo || out.error) return;
		changes = before ? [...changes, ...out.changes] : out.changes;
		more = out.more;
	}

	/** Open the summary a slot's link names, reading older pages until it is shown, and bring it into view. */
	async function openLinked(id: number): Promise<void> {
		await loadChanges();
		while (!changes.some((c) => c.id === id) && more) await loadChanges(changes[changes.length - 1]?.id);
		if (!changes.some((c) => c.id === id)) return;
		opened[id] = true;
		await tick();
		document.querySelector(`[data-change="${id}"]`)?.scrollIntoView({ block: 'start' });
	}

	const showOlder = () => loadChanges(changes[changes.length - 1]?.id);

	const refresh = () => Promise.all([load(true), loadChanges()]);

	$effect(() => {
		void repo;
		d = null;
		void load();
		const timer = setInterval(() => void load(), REREAD_MS);
		return () => clearInterval(timer);
	});

	$effect(() => {
		void repo;
		const linked = page.selectedChange;
		untrack(() => {
			changes = [];
			opened = {};
			void (linked ? openLinked(linked) : loadChanges());
		});
	});

	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	const stateTone = (s: string, live: boolean) => (!live ? 'neutral' : s === 'working' ? 'success' : s === 'blocked' ? 'warning' : 'neutral');
	const added = $derived(d ? `${new Date(d.added).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${d.imported ? 'imported from the development folder' : `by ${d.added_by}`}` : '');
	let opened = $state<Record<number, boolean>>({});
	/** The actions turned on for this repo that show on the repo view. */
	const offered = $derived(page.st ? actionsFor(page.st.profiles.profiles, repo, 'repo') : []);
	const busy = $derived(!!d && (d.live > 0 || d.open_issues > 0));
</script>

{#snippet profile()}
	{#each d && page.st ? profilesFor(page.st.profiles.profiles, repo, d.settings) : [] as p, n (p.name)}{n ? ', ' : ''}<a class="mono" href={profileHash(p.name)} data-profile={p.name}>{p.name}</a>{/each}
	<a class="body-sm" href={repoSettingsHash(repo)} title="Turn them on and off, and order them, in this Repo's settings">Change</a>
{/snippet}

{#snippet landing()}
	<a href={repoSettingsHash(repo)} data-landing={d?.settings.landing ?? 'none'} title="Change it in this repo's settings">{settingLabel('landing', d?.settings.landing)}</a>
{/snippet}

<div class="content-stack" data-repo-detail={repo}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{repo}</h1>
			<p class="body-sm sub">Its open and held issues, then its branches and worktrees from git, with the slots and agents on them.</p>
		</div>
		<div class="actions">
			{#each offered as a (a.profile + a.name)}
				<Button variant="secondary" data-action={a.name} title={a.description} onclick={() => page.open('action', `${a.profile}/${a.name}|${repo}`)} icon={Play}>{a.label}</Button>
			{/each}
			<Button variant="secondary" id="repo-github" title="Open it on GitHub in a new tab" onclick={() => window.open(repoGithubUrl(repo), '_blank', 'noopener')} icon="github">GitHub</Button>
			<Button variant="secondary" id="repo-terminal" title="Open a shell on its checkout in Herdr" onclick={() => page.terminal(repo)} icon={SquareTerminal}>Open a terminal</Button>
			<Button variant="secondary" id="repo-settings" onclick={() => page.go(repoSettingsHash(repo))} icon={Settings}>Settings</Button>
			<Button variant="secondary" id="repo-secrets" title="Its main checkout's .env.secrets" onclick={() => page.go(repoSecretsHash(repo))} icon={KeyRound}>Secrets</Button>
			<Button variant="secondary" id="refresh-repo" onclick={() => refresh()} icon={RefreshCw}>Refresh</Button>
			<Button variant="secondary" id="forget-repo" disabled={busy}
				title={busy ? 'Stop its agents and close its open and held issues first' : 'Stop keeping this repo'}
				onclick={() => page.open('forget-repo', repo)} icon={FolderMinus}>Forget</Button>
		</div>
	</div>
	{#if error}<p class="empty" data-test="repo-error">{error}</p>{/if}
	{#if d}
		<Panel>
			<PropertyList rows={[
				{ key: 'Checkout', value: d.path, mono: true, test: 'checkout' },
				{ key: 'Default branch', value: d.default_branch, mono: true, test: 'repo-default' },
				{ key: 'Profiles', show: profile, test: 'repo-profile' },
				{ key: 'Landing', show: landing, test: 'repo-landing' },
				{ key: 'Before landing', value: d.settings.pre_land ?? 'None', mono: !!d.settings.pre_land, test: 'repo-pre-land' },
				{ key: 'During landing', value: d.settings.during_land ? `${d.settings.during_land}, every ${d.settings.during_every} min` : 'None', mono: !!d.settings.during_land, test: 'repo-during-land' },
				{ key: 'After landing', value: d.settings.post_land ?? 'None', mono: !!d.settings.post_land, test: 'repo-post-land' },
				{ key: 'Remote', value: d.remote ?? 'none', mono: true, test: 'remote' },
				{ key: 'Added', value: added }
			]} />
		</Panel>
		<Panel title="Open and held issues" data-test="repo-issues">
			<div class="rows">
				{#each d.issues as i (i.issue)}
					<div class="row-item" data-repo-issue={i.issue}>
						<div class="row-main">
							<div class="row-line"><a class="mono" href={issueHash(i.issue)}>{i.issue.split('#')[1]}</a><span data-test="issue-state"><Badge tone={STATE_BADGE[i.state].tone} dot>{STATE_BADGE[i.state].label}</Badge></span>{#if i.blocked}<span data-test="blocked"><Badge tone="warning">Blocked</Badge></span>{/if}<span>{i.title}</span></div>
							<div class="body-sm sub">{#if i.holder}Held by <SlotLink slot={i.holder} />{:else}Not held{/if}</div>
						</div>
					</div>
				{:else}<p class="empty">No open or held issues.</p>{/each}
			</div>
		</Panel>
		<Panel title="Landings" sub="Each landing on its default branch, newest first, as its agent summed it up. Open one for what was built and what was hard." data-test="changes">
			<div class="rows">
				{#each changes as c (c.id)}
					<div class="row-item" data-change={c.id}>
						<div class="row-main">
							<button class="change-toggle" aria-expanded={!!opened[c.id]} onclick={() => (opened[c.id] = !opened[c.id])}>
								{#if opened[c.id]}<ChevronDown {...icon} />{:else}<ChevronRight {...icon} />{/if}
								<span class="change-title">{c.title}</span>
							</button>
							<div class="body-sm sub change-summary">{c.summary}</div>
							<div class="body-sm sub branch-meta">
								<a href={c.link} target="_blank" rel="noreferrer" data-test="change-link">{#if c.pr}<GitPullRequest {...icon} /> PR #{c.pr}{:else}<GitCommitHorizontal {...icon} /> <span class="mono-sm">{c.commit?.slice(0, 7)}</span>{/if}<ExternalLink {...icon} /></a>
								<SlotLink slot={c.slot} />
								{#if c.about}<a class="mono-sm" href={issueHash(c.about)}>{c.about.split('#')[1]}</a>{/if}
								<span class="num">{c.commits} {c.commits === 1 ? 'commit' : 'commits'}</span>
								{#if c.revised}<span data-test="revised"><Badge tone="warning">Revised after rebase</Badge></span>{/if}
								<span>{ago(c.at)}</span>
							</div>
							{#if opened[c.id]}
								<div class="change-body" data-test="change-body">
									<h3 class="label">What was built</h3>
									<p class="body-sm">{c.built}</p>
									<h3 class="label">Challenges</h3>
									<p class="body-sm">{c.challenges || 'None.'}</p>
								</div>
							{/if}
						</div>
					</div>
				{:else}<p class="empty">Nothing has landed since the bus began keeping summaries.</p>{/each}
			</div>
			{#if more}<div class="change-more"><Button variant="secondary" id="changes-older" onclick={() => showOlder()}>Show older landings</Button></div>{/if}
		</Panel>
		<Panel title="Branches" sub="Local branches, the default first, then by last commit." data-test="branches">
			<div class="rows">
				{#each d.branches as b (b.name)}
					<div class="row-item" data-branch={b.name}>
						<div class="row-main">
							<div class="row-line">
								<GitBranch {...icon} /><span class="mono">{b.name}</span>
								{#if b.default}<span data-test="default"><Badge tone="info">Default</Badge></span>{/if}
								{#if b.slot}
									<span data-test="branch-slot"><SlotLink slot={b.slot.slot} /></span>
									<span data-test="branch-state"><Badge tone={stateTone(b.slot.state, b.slot.live)} dot>{b.slot.live ? b.slot.state : 'ended'}</Badge></span>
									<span data-test="branch-stage"><Badge tone="accent">{b.slot.stage}</Badge></span>
								{:else if !b.default}<span data-test="no-slot"><Badge>No slot</Badge></span>{/if}
							</div>
							<div class="body-sm sub"><span class="mono-sm">{b.sha}</span> {b.subject} · {ago(b.date)}</div>
							<div class="body-sm sub branch-meta">
								{#if !b.default}<span class="num" data-test="ahead-behind">{b.ahead} ahead, {b.behind} behind {d.default_branch}</span>{/if}
								{#if b.unpushed}<span class="num" data-test="unpushed">{b.unpushed} on no remote</span>{/if}
								{#if b.worktree}<span data-test="worktree"><Folder {...icon} /> <span class="mono-sm">{b.worktree}</span></span>{:else}<span>No worktree</span>{/if}
							</div>
							{#if b.slot?.holds.length}
								<div class="body-sm sub" data-test="holds">Holds {#each b.slot.holds as h, n (h)}{n ? ', ' : ''}<a class="mono" href={issueHash(h)}>{h}</a>{/each}</div>
							{/if}
						</div>
					</div>
				{:else}<p class="empty">No local branches.</p>{/each}
			</div>
		</Panel>
		{#if d.unknown_worktrees.length}
			<Panel title="Unknown worktrees" sub="Worktrees outside the layout, listed only. The bus never adopts them." data-test="unknown-worktrees">
				<div class="rows">
					{#each d.unknown_worktrees as w (w.path)}
						<div class="row-item" data-unknown-worktree={w.path}>
							<div class="row-main">
								<div class="row-line"><Folder {...icon} /><span class="mono-sm">{w.path}</span></div>
								<div class="body-sm sub">{#if w.branch}On <span class="mono-sm">{w.branch}</span>{:else}Detached at <span class="mono-sm">{w.head}</span>{/if}{w.date ? ` · ${ago(w.date)}` : ''}</div>
							</div>
						</div>
					{/each}
				</div>
			</Panel>
		{/if}
	{:else if !error}
		<p class="empty">Reading git…</p>
	{/if}
</div>
