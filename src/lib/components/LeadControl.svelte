<script lang="ts">
	import { usePage } from '#lib/page.svelte.ts';
	import type { SessionView } from '#lib/view.ts';
	import SlotLink from './SlotLink.svelte';
	import Icon from '#lib/service-dark/components/Icon.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { GitFork } from '@lucide/svelte';

	/** The slot that leads this one, chosen from the slots the bus knows, and the slots this one leads; a change is sent as user. */
	let { s }: { s: SessionView } = $props();
	const page = usePage();
	const others = $derived(Object.keys(page.st!.slots).filter((slot) => slot !== s.slot).sort());
	const set = (lead: string) => page.act({ type: 'lead', body: lead ? { to: s.slot, lead } : { to: s.slot } });
</script>

<div class="lead" data-lead={s.lead ?? ''}>
	<label class="sd-field-label" for="lead-{s.id}">Lead</label>
	<div class="sd-select-wrap">
	<select class="sd-input sd-select" id="lead-{s.id}" data-set-lead value={s.lead ?? ''} onchange={(e) => set(e.currentTarget.value)}>
		<option value="">No lead: it answers to you</option>
		{#each others as slot (slot)}<option value={slot}>{slot}</option>{/each}
	</select><Icon name="chevron-down" />
	</div>
	<p class="body-sm sub">{s.lead ? 'It takes its lead’s bus messages and approvals as yours, and asks its lead instead of you.' : 'Give it a lead to have another slot direct it in your place.'}</p>
	{#if s.followers.length}
		<p class="body-sm" data-test="followers">Leads {#each s.followers as f, i (f)}{i ? ', ' : ''}<SlotLink slot={f} />{/each}</p>
	{/if}
	<div><Button variant="secondary" size="sm" data-add-follower={s.slot} onclick={() => page.open('follower', s.slot!)}><GitFork class="sd-icon" size={16} strokeWidth={2} />Add follower repo</Button></div>
</div>
