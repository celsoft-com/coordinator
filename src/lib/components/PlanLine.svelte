<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { docHash, when, type IssueView } from '#lib/view.ts';
	import { CircleCheck } from '@lucide/svelte';

	/** One of an issue's plans: its name linking to its page, whether the user approved it, and Approve plan while they have not. */
	let { i, p }: { i: IssueView; p: IssueView['plans'][number] } = $props();
	const page = usePage();
	// A plan that links to one of its issue's documents opens in the page; any other link, such as a Claude artifact, opens in a tab of its own.
	const doc = $derived(i.docs.find((d) => d.path === p.link));
	// Approved, but its document has a newer version since.
	const moved = $derived(!!doc && !!p.approved_at && p.approved_version !== null && p.approved_version !== doc.version);
</script>

<div class="row-line" data-plan={p.link}>
	{#if doc}<a href={docHash(doc.address)} data-plan-link>{p.name}</a>{:else}<a href={p.link} target="_blank" rel="noopener" data-plan-link>{p.name}</a>{/if}
	<span data-test="plan-state"
		><Badge tone={p.approved_at && !moved ? 'success' : 'warning'}
			>{p.approved_at ? (moved ? `approved version ${p.approved_version}, now ${doc!.version}` : `approved ${when(p.approved_at)}`) : 'not approved yet'}</Badge
		></span
	>
	{#if (!p.approved_at || moved) && i.state !== 'closed'}<Button variant="primary" size="sm" data-approve-plan={p.link}
		onclick={() => page.act({ type: 'issue_plan', body: { issue: i.address, link: p.link, approved: true } })} icon={CircleCheck}>Approve plan</Button>{/if}
</div>
