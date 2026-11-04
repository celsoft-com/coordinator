<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { when, type IssueView } from '#lib/view.ts';
	import { CircleCheck } from '@lucide/svelte';

	/** One of an issue's plans: its name linking to its page, whether the user approved it, and Approve plan while they have not. */
	let { i, p }: { i: IssueView; p: IssueView['plans'][number] } = $props();
	const page = usePage();
</script>

<div class="row-line" data-plan={p.link}>
	<a href={p.link} target="_blank" rel="noopener" data-plan-link>{p.name}</a>
	<span data-test="plan-state"><Badge tone={p.approved_at ? 'success' : 'warning'}>{p.approved_at ? `approved ${when(p.approved_at)}` : 'not approved yet'}</Badge></span>
	{#if !p.approved_at && i.state !== 'closed'}<Button variant="primary" size="sm" data-approve-plan={p.link}
		onclick={() => page.act({ type: 'issue_plan', body: { issue: i.address, link: p.link, approved: true } })}><CircleCheck class="sd-icon" size={16} strokeWidth={2} />Approve plan</Button>{/if}
</div>
