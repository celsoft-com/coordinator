<script lang="ts">
	import mark from '#static/favicon.svg?inline';
	import Button from '#lib/service-dark/components/Button.svelte';
	import KitDialog from '#lib/service-dark/components/Dialog.svelte';
	import Detail from '#lib/components/Detail.svelte';
	import StateIcon from '#lib/components/StateIcon.svelte';
	import Dialogs from '#lib/components/Dialogs.svelte';
	import Home from '#lib/components/Home.svelte';
	import IssueDetail from '#lib/components/IssueDetail.svelte';
	import IssuesView from '#lib/components/IssuesView.svelte';
	import SettingsView from '#lib/components/SettingsView.svelte';
	import RepoSettingsView from '#lib/components/RepoSettingsView.svelte';
	import SecretsView from '#lib/components/SecretsView.svelte';
	import RepoDetail from '#lib/components/RepoDetail.svelte';
	import ReposView from '#lib/components/ReposView.svelte';
	import SkillsView from '#lib/components/SkillsView.svelte';
	import PartDetail from '#lib/components/PartDetail.svelte';
	import ProfileView from '#lib/components/ProfileView.svelte';
	import DocDetail from '#lib/components/DocDetail.svelte';
	import { PART_KINDS, partHash, tabOf, type PartKind } from '#lib/schemas/profiles.ts';
	import ResourceMeters from '#lib/components/ResourceMeters.svelte';
	import ThrottleBanner from '#lib/components/ThrottleBanner.svelte';
	import TrackNode from '#lib/components/TrackNode.svelte';
	import { Page, providePage } from '#lib/page.svelte.ts';
	import { checkoutNotices, docHash, hashOf, issueHash, recordNotices, repoHash, stateOf } from '#lib/view.ts';
	import { Bot, ChevronRight, FolderGit2, House, Layers, ListTodo, Menu, MessageSquare, Plus, Settings } from '@lucide/svelte';
	import { resizable } from '#lib/service-dark/actions/resizable.js';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// The CSRF token is fixed for the page's life, so the first one is the one.
	// svelte-ignore state_referenced_locally
	const page = providePage(new Page(data.csrf));
	const st = $derived(page.st);
	const session = $derived(st ? st.sessions[page.selected] : undefined);
	const issue = $derived(st ? st.issues.find((i) => i.address === page.selectedIssue) : undefined);
	const slotSecrets = $derived(page.selectedSlotSecrets);
	const doc = $derived.by(() => {
		for (const i of st?.issues ?? []) for (const d of i.docs) if (d.address === page.selectedDoc) return { i, d };
		return undefined;
	});
	const listing = $derived(page.hash === '#issues' || (!!page.selectedDoc && !doc));
	const repo = $derived(st ? st.repos.find((r) => r.repo === page.selectedRepo)?.repo ?? '' : '');
	const repoSettings = $derived(st ? st.repos.find((r) => r.repo === page.selectedRepoSettings)?.repo ?? '' : '');
	const repoSecrets = $derived(st ? st.repos.find((r) => r.repo === page.selectedRepoSecrets)?.repo ?? '' : '');
	const repoListing = $derived(
		page.hash === '#repos' || (!!page.selectedRepo && !repo) || (!!page.selectedRepoSettings && !repoSettings) || (!!page.selectedRepoSecrets && !repoSecrets)
	);
	const settings = $derived(page.hash === '#settings');
	const selected = $derived.by(() => {
		const [kind, ...rest] = page.selectedPart.split(':');
		return kind in PART_KINDS && rest.length ? { kind: kind as PartKind, name: rest.join(':') } : null;
	});
	/** A Profile's page: #pf=<name>, or a link from before to #sk=profile:<name>. */
	const profileName = $derived(hashOf(page.hash, 'pf') || (selected?.kind === 'profile' ? selected.name : ''));
	const part = $derived(selected && selected.kind !== 'profile' ? selected : null);
	const profiles = $derived(page.hash.startsWith('#skills') || (!!page.selectedPart && !part && !profileName));
	const openIssues = $derived(st ? st.issues.filter((i) => i.state !== 'closed').length : 0);
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	// Short enough for a narrow tab list: no org, and no coordinator name, since the tab's icon says it.
	const bare = (address: string) => address.slice(address.indexOf('/') + 1);
	const tabTitle = $derived.by(() => {
		if (!st) return data.title;
		if (session) return bare(session.slot ?? session.track);
		if (slotSecrets) return `Secrets · ${bare(slotSecrets)}`;
		if (issue) return issue.address.slice(issue.address.indexOf('#'));
		if (listing) return 'Issues';
		if (repo) return bare(repo);
		if (repoSettings) return `Settings · ${bare(repoSettings)}`;
		if (repoSecrets) return `Secrets · ${bare(repoSecrets)}`;
		if (repoListing) return 'Repos';
		if (doc) return doc.d.title;
		if (profileName) return profileName;
		if (part) return part.name;
		if (profiles) return 'Skills';
		if (settings) return 'Settings';
		return 'Overview';
	});

	onMount(() => page.start());

	// The kit's resize handle, while the sidebar is beside the content; below 960px it is a drawer at its own width.
	let nav = $state<HTMLElement>();
	let wide = $state(true);
	onMount(() => {
		const media = matchMedia('(min-width: 961px)');
		const follow = () => (wide = media.matches);
		follow();
		media.addEventListener('change', follow);
		return () => media.removeEventListener('change', follow);
	});
	$effect(() => {
		if (wide || !nav) return;
		nav.style.width = '';
		nav.classList.remove('sd-sidebar-compact');
	});

	$effect(() => {
		document.body.classList.toggle('open', page.navOpen);
	});

	function navClick(e: MouseEvent) {
		if ((e.target as HTMLElement).closest('a')) page.navOpen = false;
	}
</script>

<svelte:head><title>{tabTitle}</title></svelte:head>

<div class="shell">
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<nav class="sd-sidebar" aria-label="Tracks" bind:this={nav} onclick={navClick}>
		<div class="sd-side-brand"><img class="brand-mark" src={mark} alt="" /><span class="sd-side-name" data-test="title">{data.title}</span></div>
		<div class="sd-side-group">
			<!-- svelte-ignore a11y_invalid_attribute -->
			<a id="home" class="sd-nav-item" aria-current={!(session || issue || listing || repo || repoSettings || repoSecrets || repoListing || settings || part || profileName || profiles || doc) ? 'page' : undefined} href="#"><House {...icon} /><span class="sd-nav-label">Overview</span></a>
			<a id="issues-link" class="sd-nav-item" aria-current={issue || listing || doc ? 'page' : undefined} href="#issues"
				><ListTodo {...icon} /><span class="sd-nav-label">Issues</span><span class="sd-nav-badge" id="issue-count">{openIssues || ''}</span></a
			>
			<a id="repos-link" class="sd-nav-item" aria-current={repo || repoSettings || repoSecrets || repoListing ? 'page' : undefined} href="#repos"
				><FolderGit2 {...icon} /><span class="sd-nav-label">Repos</span><span class="sd-nav-badge" id="repo-count">{st?.repos.length || ''}</span></a
			>
			<a id="skills-link" class="sd-nav-item" aria-current={part || profileName || profiles ? 'page' : undefined} href="#skills"
				><Layers {...icon} /><span class="sd-nav-label">Skills</span></a
			>
		</div>
		<div class="sd-side-group">
			<div class="sd-side-label">Tracks</div>
			<div id="sessions" class="tracks">
				{#if st}
					{#each st.tree as node (node.path)}<TrackNode {node} />{:else}<p class="side-empty body-sm">No agents yet.</p>{/each}
				{/if}
			</div>
		</div>
		<div class="sd-side-foot">
			{#if st?.resources}<ResourceMeters r={st.resources} throttle={st.throttle} />{/if}
			{#if st?.console}
				<div class="sd-nav-item console" data-test="console" title="Your console, in Herdr as {st.console.track}">
					<StateIcon session={st.console} /><span class="sd-nav-label">Console</span><span class="sd-nav-badge">{stateOf(st.console)}</span>
				</div>
			{/if}
			<a class="sd-nav-item" id="open-settings" title="Settings" href="#settings" aria-current={settings ? 'page' : undefined}><Settings {...icon} /><span class="sd-nav-label">Settings</span></a>
		</div>
		{#if wide}<div use:resizable={{ defaultWidth: 240, storageKey: 'coordinator-sidebar-width' }}></div>{/if}
	</nav>
	<main class="main">
		<header class="topbar">
			<button id="menu" class="sd-iconbtn" aria-label="Tracks" onclick={() => (page.navOpen = !page.navOpen)}><Menu {...icon} /></button>
			<nav class="crumbs body-sm" aria-label="Breadcrumb">
				{#if doc}
					<a href="#issues">Issues</a><ChevronRight {...icon} /><a class="mono-sm" href={issueHash(doc.i.address)}>{doc.i.address}</a><ChevronRight {...icon} /><a class="here" href={docHash(doc.d.address)}>{doc.d.title}</a>
				{:else if session}
					<!-- svelte-ignore a11y_invalid_attribute -->
					<a href="#">Tracks</a><ChevronRight {...icon} /><span>{session.track}</span><ChevronRight {...icon} /><span class="here mono-sm">{session.slot ?? session.track}</span>
				{:else if issue}
					<a href="#issues">Issues</a><ChevronRight {...icon} /><a class="here mono-sm" href={issueHash(issue.address)}>{issue.address}</a>
				{:else if listing}
					<span class="here">Issues</span>
				{:else if repo}
					<a href="#repos">Repos</a><ChevronRight {...icon} /><a class="here mono-sm" href={repoHash(repo)}>{repo}</a>
				{:else if repoSettings}
					<a href="#repos">Repos</a><ChevronRight {...icon} /><a class="mono-sm" href={repoHash(repoSettings)}>{repoSettings}</a><ChevronRight {...icon} /><span class="here">Settings</span>
				{:else if repoSecrets}
					<a href="#repos">Repos</a><ChevronRight {...icon} /><a class="mono-sm" href={repoHash(repoSecrets)}>{repoSecrets}</a><ChevronRight {...icon} /><span class="here">Secrets</span>
				{:else if repoListing}
					<span class="here">Repos</span>
				{:else if profileName}
					<a href="#skills">Skills</a><ChevronRight {...icon} /><a href="#skills=profile">Profiles</a><ChevronRight {...icon} /><span class="here mono-sm">{profileName}</span>
				{:else if part}
					<a href="#skills">Skills</a><ChevronRight {...icon} /><a href="#skills={tabOf(part.kind)}">{PART_KINDS[tabOf(part.kind)].plural}</a><ChevronRight {...icon} /><a class="here mono-sm" href={partHash(part.kind, part.name)}>{part.name}</a>
				{:else if profiles}
					<span class="here">Skills</span>
				{:else if settings}
					<span class="here">Settings</span>
				{:else}
					<span class="here">Overview</span>
				{/if}
			</nav>
			<div class="actions">
				<Button variant="secondary" id="open-issue" aria-label="Open issue" onclick={() => page.open('issue', session?.repo ?? issue?.repo ?? (repo || ''))} icon={Plus}>Open issue</Button>
				<Button variant="secondary" id="open-send" aria-label="Message" onclick={() => page.open('send', session?.slot ?? '')} icon={MessageSquare}>Message</Button>
				<Button variant="primary" id="open-start" aria-label="Start agent" onclick={() => page.open('start')} icon={Bot}>Start agent</Button>
			</div>
		</header>
		{#if st}<ThrottleBanner notices={[...st.throttle.notices, ...checkoutNotices(st.repos), ...recordNotices(st.profiles.problems)]} />{/if}
		<div id="note" role="status">{page.note}</div>
		<div id="view" class="content">
			{#if st}
				{#if doc}<DocDetail i={doc.i} d={doc.d} />
				{:else if session}<Detail s={session} />
				{:else if slotSecrets}<SecretsView target={{ slot: slotSecrets }} />
				{:else if issue}<IssueDetail i={issue} />
				{:else if listing}<IssuesView />
				{:else if repo}<RepoDetail {repo} />
				{:else if repoSettings}<RepoSettingsView repo={repoSettings} />
				{:else if repoSecrets}<SecretsView target={{ repo: repoSecrets }} />
				{:else if repoListing}<ReposView />
				{:else if profileName}<ProfileView name={profileName} />
				{:else if part}<PartDetail kind={part.kind} name={part.name} />
				{:else if profiles}<SkillsView />
				{:else if settings}<SettingsView />
				{:else}<Home />{/if}
			{/if}
		</div>
	</main>
</div>
<Dialogs />
<KitDialog open={!!page.switchWarning} size="sm" icon="terminal" title="Herdr did not switch" description="Herdr is still on the pane it was showing." onclose={() => (page.switchWarning = '')}>
	<p class="body" id="switch-warning">{page.switchWarning}</p>
	{#snippet footer()}<Button variant="primary" data-close="switch-warning" onclick={() => (page.switchWarning = '')}>OK</Button>{/snippet}
</KitDialog>
