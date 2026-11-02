<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { repoOf, sessionHash, type KeyNode as Node, type SessionView } from '#lib/view.ts';
	import Dot from './Dot.svelte';
	import KeyNode from './KeyNode.svelte';

	/** One level of the lanes in the sidebar: a lane's agent as a nav item, or a group of keys that share a path. */
	let { node }: { node: Node } = $props();
	const page = usePage();
	const sessions = $derived(node.sessions.map((id) => page.st!.sessions[id]));
	const single = $derived(sessions.length === 1 && !node.children.length);
</script>

{#snippet item(s: SessionView, name: string, repo: boolean)}
	<a class="sd-nav-item" class:ended={!!s.ended} aria-current={page.selected === s.id ? 'page' : undefined} href={sessionHash(s.id)} title={s.address}>
		<Dot session={s} /><span class="name">{name}</span>{#if repo}<span class="repo" data-test="repo">{repoOf(s)}</span>{/if}
	</a>
{/snippet}

{#if single}
	<div data-key={node.path} data-session={sessions[0].id}>{@render item(sessions[0], node.name, true)}</div>
{:else}
	<div class="lane-group" data-key={node.path}>
		<div class="lane-label"><span class="name">{node.name}</span></div>
		<div class="lane-kids">
			{#each sessions as s (s.id)}
				<div data-session={s.id}>{@render item(s, repoOf(s), false)}</div>
			{/each}
			{#each node.children as child (child.path)}
				<KeyNode node={child} />
			{/each}
		</div>
	</div>
{/if}
