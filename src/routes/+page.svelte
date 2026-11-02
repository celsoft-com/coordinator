<script lang="ts">
	import Detail from '#lib/components/Detail.svelte';
	import Dialogs from '#lib/components/Dialogs.svelte';
	import Home from '#lib/components/Home.svelte';
	import IssueDetail from '#lib/components/IssueDetail.svelte';
	import IssuesView from '#lib/components/IssuesView.svelte';
	import KeyNode from '#lib/components/KeyNode.svelte';
	import { Page, providePage } from '#lib/page.svelte.ts';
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
	const openIssues = $derived(st ? st.issues.filter((i) => i.state === 'open').length : 0);

	onMount(() => page.start());

	$effect(() => {
		document.body.classList.toggle('open', page.navOpen);
	});

	function navClick(e: MouseEvent) {
		if ((e.target as HTMLElement).closest('a')) page.navOpen = false;
	}
</script>

<svelte:head><title>{data.title}</title></svelte:head>

<div class="app">
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
	<nav aria-label="Sessions" onclick={navClick}>
		<!-- svelte-ignore a11y_invalid_attribute -->
		<a id="home" class="item" class:sel={!(session || issue || listing)} href="#"><span class="name">Overview</span></a>
		<a id="issues-link" class="item" class:sel={!!(issue || listing)} href="#issues"
			><span class="name">Issues</span> <span class="mute" id="issue-count">{openIssues || ''}</span></a
		>
		<h2>Sessions</h2>
		<div id="sessions">
			{#if st}
				{#each st.tree as node (node.path)}<KeyNode {node} />{:else}<p class="mute">No Sessions in Herdr.</p>{/each}
			{/if}
		</div>
	</nav>
	<main>
		<header>
			<button id="menu" class="quiet" aria-label="Sessions" onclick={() => (page.navOpen = !page.navOpen)}>☰</button>
			<h1 data-test="title">{data.title}</h1>
			<button id="open-send" onclick={() => page.open('send', session?.address ?? '')}>Message</button>
			<button id="open-start" onclick={() => page.open('start')}>Start agent</button>
			<button id="open-settings" class="quiet" aria-label="Settings" title="Settings" onclick={() => page.open('settings')}>⚙</button>
		</header>
		<div id="note" role="status">{page.note}</div>
		<div id="view">
			{#if st}
				{#if session}<Detail s={session} />
				{:else if issue}<IssueDetail i={issue} />
				{:else if listing}<IssuesView />
				{:else}<Home />{/if}
			{/if}
		</div>
	</main>
</div>
<Dialogs />
