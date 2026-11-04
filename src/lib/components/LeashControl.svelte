<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import Switch from '#lib/service-dark/components/Switch.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import type { SessionView } from '#lib/view.ts';

	/** A slot's leash, gated or free, and whether its agent stays open after landing; each change is sent as user. */
	let { s }: { s: SessionView } = $props();
	const page = usePage();
	const set = (body: Record<string, unknown>) => page.act({ type: 'leash', body: { to: s.slot, ...body } });
</script>

<div class="leash" data-leash={s.leash}>
	<div class="leash-choice" role="radiogroup" aria-label="Leash">
		{#each [['gated', 'Gated', 'Asks you before building and before landing'], ['free', 'Free', 'Builds and lands without asking first']] as [value, label, hint] (value)}
			<Button role="radio" aria-checked={s.leash === value} title={hint} data-set-leash={value}
				size="sm" variant={s.leash === value ? 'primary' : 'secondary'}
				onclick={() => s.leash !== value && set({ leash: value })}>{label}</Button>
		{/each}
	</div>
	<span data-keep-open-row><Switch label="Keep open after landing" checked={s.keep_open} onchange={(on) => set({ keep_open: on })} /></span>
	<p class="body-sm sub">{s.leash === 'gated' ? 'It asks you before building and before landing.' : 'It builds and lands without asking first; pushes still need your approval.'}</p>
</div>
