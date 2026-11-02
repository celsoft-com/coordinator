<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash } from '#lib/view.ts';
	import LaneLink from './LaneLink.svelte';

	const page = usePage();
	let show = $state<'open' | 'closed' | 'all'>('open');
	const listed = $derived(page.st!.issues.filter((i) => show === 'all' || i.state === show));
	const repos = $derived([...new Set(listed.map((i) => i.repo))]);
	const moves = [
		['top', '⤒', 'Move to top'],
		['up', '↑', 'Move up'],
		['down', '↓', 'Move down']
	] as const;
</script>

<div data-view="issues">
	<div class="row">
		<h2 style="margin:8px 0">Issues</h2>
		<select id="issue-filter" aria-label="which issues" bind:value={show}>
			{#each ['open', 'closed', 'all'] as v (v)}<option>{v}</option>{/each}
		</select>
		<button class="quiet" id="open-issue" onclick={() => page.open('issue', '')}>Open an issue</button>
	</div>
	{#each repos as r (r)}
		<h2 data-repo={r}>{r}</h2>
		<div class="card">
			{#each listed.filter((i) => i.repo === r) as i (i.address)}
				<div class="msg" data-issue={i.address}>
					{#if i.state === 'open'}
						<span class="moves">
							{#each moves as [to, sign, label] (to)}
								<button class="quiet" data-move={to} data-issue-move={i.address} aria-label={label} title={label}
									onclick={() => page.act({ type: 'issue_move', body: { issue: i.address, to } })}>{sign}</button>
							{/each}
						</span>
					{/if}
					<a href={issueHash(i.address)}><span class="name">{i.slug}</span></a>
					<span class="chip s-{i.state === 'open' ? 'working' : 'gone'}">{i.state}</span>
					{i.title}
					<div class="mute">
						{#if i.holder}held by <LaneLink lane={i.holder} />{:else}not held{/if}{i.request ? ` · ${i.request.by} asked for it` : ''}
					</div>
				</div>
			{/each}
		</div>
	{:else}
		<p class="mute">No {show === 'all' ? '' : show + ' '}issues.</p>
	{/each}
</div>
