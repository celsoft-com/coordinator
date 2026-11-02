<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { issueHash, repoOf, waiting, when, type SessionView } from '#lib/view.ts';
	import Chip from './Chip.svelte';
	import LaneLink from './LaneLink.svelte';
	import MessageLine from './MessageLine.svelte';

	let { s }: { s: SessionView } = $props();
	const page = usePage();
	const st = $derived(page.st!);
	const thread = $derived(s.address ? st.messages.filter((m) => m.from === s.address || m.to === s.address).reverse() : []);
	const held = $derived(st.issues.filter((i) => i.holder && i.holder === s.address && i.state === 'open'));
</script>

<div data-detail={s.id}>
	<div class="row"><h2 style="margin:8px 0" data-test="key">{s.key}</h2><Chip session={s} /></div>
	<div class="mute" data-test="uuid" style="font-size:11px">{s.id}</div>
	<div class="mute" data-test="repo">{repoOf(s)}</div>
	{#if s.address}<div class="mute" data-test="address">{s.address}</div>{/if}
	<div class="mute">
		agent · {s.type}{#if s.parent}
			· started by {#if s.parent === 'sean'}you{:else}<LaneLink lane={s.parent} />{/if}{/if}
	</div>
	<div class="mute">started {when(s.started)}{s.pane ? ' · pane ' + s.pane : ''}</div>
	{#if waiting(s)}
		<div class="card" data-test="waiting">
			Waiting in its Herdr tab{s.pane ? ` (pane ${s.pane})` : ''}, likely on Claude's folder trust screen. Answer it there.
		</div>
	{/if}
	<div class="row" style="margin:8px 0">
		{#if s.address}<button class="quiet" data-to={s.address} onclick={() => page.open('send', s.address!)}>Message</button>{/if}
		{#if !s.ended}<button class="quiet" data-stop={s.address} onclick={() => page.act({ type: 'stop', body: { to: s.address } })}>Stop</button>{/if}
		<button class="quiet" data-trash={s.id} aria-label="Clean up" title="Clean up" onclick={() => page.open('cleanup', s.id)}>🗑 Clean up</button>
	</div>
	{#if s.status}
		<h2>Status</h2>
		<div class="card" data-test="status">{s.status}{#if s.status_at} <span class="mute">{when(s.status_at)}</span>{/if}</div>
	{/if}
	{#if s.task}<h2>Task</h2><div class="card" data-test="task">{s.task}</div>{/if}
	{#if s.started_ids.length}
		<h2>Agents it started</h2>
		{#each s.started_ids as id (id)}
			{@const child = st.sessions[id]}
			<div><LaneLink {id} /> {#if child}<Chip session={child} />{/if}</div>
		{/each}
	{/if}
	{#if held.length}
		<h2>Issues it holds</h2>
		{#each held as i (i.address)}<div><a href={issueHash(i.address)}>{i.address}</a> {i.title}</div>{/each}
	{/if}
	<h2>Messages</h2>
	<div id="thread" class="card">
		{#each thread as m (m.id)}<MessageLine {m} />{:else}<p class="mute">None yet.</p>{/each}
	</div>
</div>
