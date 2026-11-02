<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import type { SessionView } from '#lib/view.ts';

	/** A slot's leash, gated or free, and whether its agent stays open after landing; each change is sent as sean. */
	let { s }: { s: SessionView } = $props();
	const page = usePage();
	const set = (body: Record<string, unknown>) => page.act({ type: 'leash', body: { to: s.slot, ...body } });
</script>

<div class="leash" data-leash={s.leash}>
	<div class="leash-choice" role="radiogroup" aria-label="Leash">
		{#each [['gated', 'Gated', 'Asks you before building and before landing'], ['free', 'Free', 'Builds and lands without asking first']] as [value, label, hint] (value)}
			<button type="button" role="radio" aria-checked={s.leash === value} title={hint} data-set-leash={value}
				class="sd-btn sd-btn-sm {s.leash === value ? 'sd-btn-primary' : 'sd-btn-secondary'}"
				onclick={() => s.leash !== value && set({ leash: value })}>{label}</button>
		{/each}
	</div>
	<label class="sd-switch-row">
		<button type="button" class="sd-switch" role="switch" aria-checked={s.keep_open} aria-label="Keep open after landing" data-keep-open
			onclick={() => set({ keep_open: !s.keep_open })}></button>
		Keep open after landing
	</label>
	<p class="body-sm sub">{s.leash === 'gated' ? 'It asks you before building and before landing.' : 'It builds and lands without asking first; pushes still need your approval.'}</p>
</div>
