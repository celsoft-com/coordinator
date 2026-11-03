<script lang="ts">
	import Detail from '#lib/components/Detail.svelte';
	import Dot from '#lib/components/Dot.svelte';
	import Dialogs from '#lib/components/Dialogs.svelte';
	import Home from '#lib/components/Home.svelte';
	import IssueDetail from '#lib/components/IssueDetail.svelte';
	import IssuesView from '#lib/components/IssuesView.svelte';
	import RepoDetail from '#lib/components/RepoDetail.svelte';
	import ReposView from '#lib/components/ReposView.svelte';
	import ResourceMeters from '#lib/components/ResourceMeters.svelte';
	import ThrottleBanner from '#lib/components/ThrottleBanner.svelte';
	import TrackNode from '#lib/components/TrackNode.svelte';
	import { Page, providePage } from '#lib/page.svelte.ts';
	import { issueHash, repoHash, stateOf } from '#lib/view.ts';
	import { Bot, ChevronRight, FolderGit2, House, ListTodo, Menu, MessageSquare, Plus, Settings } from 'lucide-svelte';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// The CSRF token is fixed for the page's life, so the first one is the one.
	// svelte-ignore state_referenced_locally
	const page = providePage(new Page(data.csrf));
	const st = $derived(page.st);
	const session = $derived(st ? st.sessions[page.selected] : undefined);
	const issue = $derived(st ? st.issues.find((i) => i.address === page.selectedIssue) : undefined);
	const listing = $derived(page.hash === '#issues');
	const repo = $derived(st ? st.repos.find((r) => r.repo === page.selectedRepo)?.repo ?? '' : '');
	const repoListing = $derived(page.hash === '#repos' || (!!page.selectedRepo && !repo));
	const openIssues = $derived(st ? st.issues.filter((i) => i.state !== 'closed').length : 0);
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };

	onMount(() => page.start());

	$effect(() => {
		document.body.classList.toggle('open', page.navOpen);
	});

	function navClick(e: MouseEvent) {
		if ((e.target as HTMLElement).closest('a')) page.navOpen = false;
	}
</script>

<svelte:head><title>{data.title}</title></svelte:head>

<div class="shell">
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<nav class="sd-sidebar" aria-label="Tracks" onclick={navClick}>
		<div class="sd-side-brand"><span class="sd-side-mark" aria-hidden="true"></span><span data-test="title">{data.title}</span></div>
		<div class="sd-side-group">
			<!-- svelte-ignore a11y_invalid_attribute -->
			<a id="home" class="sd-nav-item" aria-current={!(session || issue || listing || repo || repoListing) ? 'page' : undefined} href="#"><House {...icon} />Overview</a>
			<a id="issues-link" class="sd-nav-item" aria-current={issue || listing ? 'page' : undefined} href="#issues"
				><ListTodo {...icon} />Issues<span class="sd-nav-badge" id="issue-count">{openIssues || ''}</span></a
			>
			<a id="repos-link" class="sd-nav-item" aria-current={repo || repoListing ? 'page' : undefined} href="#repos"
				><FolderGit2 {...icon} />Repos<span class="sd-nav-badge" id="repo-count">{st?.repos.length || ''}</span></a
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
				<div class="sd-nav-item console" data-test="console" title="Your console, in the Claude app as {st.console.track}">
					<Dot session={st.console} />Console<span class="sd-nav-badge">{stateOf(st.console)}</span>
				</div>
			{/if}
			<button class="sd-nav-item" id="open-settings" aria-label="Settings" title="Settings" onclick={() => page.open('settings')}><Settings {...icon} />Settings</button>
		</div>
	</nav>
	<main class="main">
		<header class="topbar">
			<button id="menu" class="sd-iconbtn" aria-label="Tracks" onclick={() => (page.navOpen = !page.navOpen)}><Menu {...icon} /></button>
			<nav class="crumbs body-sm" aria-label="Breadcrumb">
				{#if session}
					<!-- svelte-ignore a11y_invalid_attribute -->
					<a href="#">Tracks</a><ChevronRight {...icon} /><span>{session.track}</span><ChevronRight {...icon} /><span class="here mono-sm">{session.slot ?? session.track}</span>
				{:else if issue}
					<a href="#issues">Issues</a><ChevronRight {...icon} /><a class="here mono-sm" href={issueHash(issue.address)}>{issue.address}</a>
				{:else if listing}
					<span class="here">Issues</span>
				{:else if repo}
					<a href="#repos">Repos</a><ChevronRight {...icon} /><a class="here mono-sm" href={repoHash(repo)}>{repo}</a>
				{:else if repoListing}
					<span class="here">Repos</span>
				{:else}
					<span class="here">Overview</span>
				{/if}
			</nav>
			<div class="actions">
				<button class="sd-btn sd-btn-secondary" id="open-issue" aria-label="Open issue" onclick={() => page.open('issue', session?.repo ?? issue?.repo ?? (repo || ''))}><Plus {...icon} /><span class="label">Open issue</span></button>
				<button class="sd-btn sd-btn-secondary" id="open-send" aria-label="Message" onclick={() => page.open('send', session?.slot ?? '')}><MessageSquare {...icon} /><span class="label">Message</span></button>
				<button class="sd-btn sd-btn-primary" id="open-start" aria-label="Start agent" onclick={() => page.open('start')}><Bot {...icon} /><span class="label">Start agent</span></button>
			</div>
		</header>
		{#if st}<ThrottleBanner notices={st.throttle.notices} />{/if}
		<div id="note" role="status">{page.note}</div>
		<div id="view" class="content">
			{#if st}
				{#if session}<Detail s={session} />
				{:else if issue}<IssueDetail i={issue} />
				{:else if listing}<IssuesView />
				{:else if repo}<RepoDetail {repo} />
				{:else if repoListing}<ReposView />
				{:else}<Home />{/if}
			{/if}
		</div>
	</main>
</div>
<Dialogs />
