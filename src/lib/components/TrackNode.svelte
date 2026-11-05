<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { repoOf, sessionHash, type TrackNode as Node, type SessionView } from '#lib/view.ts';
	import { Crown } from '@lucide/svelte';
	import StateIcon from './StateIcon.svelte';
	import TrackNode from './TrackNode.svelte';

	/** One level of the tracks in the sidebar: a track with one slot as a nav item, or a track whose slots (one per repo)
	 * and deeper tracks sit under it. */
	let { node }: { node: Node } = $props();
	const page = usePage();
	const sessions = $derived(node.sessions.map((id) => page.st!.sessions[id]));
	const single = $derived(sessions.length === 1 && !node.children.length);
</script>

{#snippet item(s: SessionView, name: string, repo: boolean)}
	<a class="sd-nav-item" class:ended={!!s.ended} aria-current={page.selected === s.id ? 'page' : undefined} href={sessionHash(s.id)} title={s.slot} onclick={() => page.focus(s.id)}>
		<StateIcon session={s} /><span class="sd-nav-label">{name}</span>{#if s.followers.length}<span class="leads" data-test="leads" title="Leads {s.followers.join(', ')}" role="img" aria-label="Leads {s.followers.join(', ')}"><Crown size={12} strokeWidth={2} /></span>{/if}{#if repo}<span class="repo" data-test="repo">{repoOf(s)}</span>{/if}
	</a>
{/snippet}

{#if single}
	<div data-track={node.path} data-session={sessions[0].id}>{@render item(sessions[0], node.name, true)}</div>
{:else}
	<div class="track-group" data-track={node.path}>
		<div class="track-label"><span class="name">{node.name}</span></div>
		<div class="track-kids">
			{#each sessions as s (s.id)}
				<div data-session={s.id}>{@render item(s, repoOf(s), false)}</div>
			{/each}
			{#each node.children as child (child.path)}
				<TrackNode node={child} />
			{/each}
		</div>
	</div>
{/if}
