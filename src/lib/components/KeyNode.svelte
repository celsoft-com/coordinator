<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import { repoOf, sessionHash, type KeyNode as Node } from '#lib/view.ts';
	import Dot from './Dot.svelte';
	import KeyNode from './KeyNode.svelte';

	let { node }: { node: Node } = $props();
	const page = usePage();
	const sessions = $derived(node.sessions.map((id) => page.st!.sessions[id]));
	const single = $derived(sessions.length === 1 && !node.children.length);
</script>

{#if single}
	{@const s = sessions[0]}
	<div data-key={node.path} data-session={s.id}>
		<a class="item" class:sel={page.selected === s.id} class:ended={!!s.ended} href={sessionHash(s.id)}>
			<div class="label"><Dot session={s} /><span class="name">{node.name}</span></div>
			<div class="mute" data-test="repo">{repoOf(s)}</div>
		</a>
	</div>
{:else}
	<div data-key={node.path}>
		<div class="item"><span class="name">{node.name}</span></div>
		<div class="kids">
			{#each sessions as s (s.id)}
				<div data-session={s.id}>
					<a class="item" class:sel={page.selected === s.id} class:ended={!!s.ended} href={sessionHash(s.id)}>
						<div class="label"><Dot session={s} /><span class="name">{repoOf(s)}</span></div>
					</a>
				</div>
			{/each}
			{#each node.children as child (child.path)}
				<KeyNode node={child} />
			{/each}
		</div>
	</div>
{/if}
