<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import KitDialog from '#lib/service-dark/components/Dialog.svelte';

	/** A form in the kit's Dialog: its fields and note in the body, Cancel then the one action in the footer. The kit waits on
	 * onsubmit's promise, spinning the action and locking the fields, and closes on success; resolve to false to stay open. */
	let {
		id,
		form,
		title,
		sub,
		icon,
		action,
		danger = false,
		disabled = false,
		note = '',
		size = 'md',
		open = $bindable(false),
		onsubmit,
		children,
		extra
	}: {
		id: string;
		form: string;
		title: string;
		sub?: string;
		/** A name from the kit's icon set. */
		icon?: string | Component<any>;
		action: string;
		danger?: boolean;
		/** The action is not ready, as while a field is not yet valid. */
		disabled?: boolean;
		note?: string;
		size?: 'sm' | 'md';
		open?: boolean;
		onsubmit: () => Promise<false | void>;
		children: Snippet;
		/** A second action, between Cancel and the form's own. */
		extra?: Snippet;
	} = $props();
</script>

<div {id} class="dialog-host">
	<KitDialog bind:open {title} description={sub} {icon} {size} onsubmit={() => onsubmit()}>
		<div id={form} class="dialog-form">
			{@render children()}
			<div id="{form}-note" class="form-note" role="status">{note}</div>
		</div>
		{#snippet footer()}
			<Button variant="quiet" cancel data-close={id} onclick={() => (open = false)}>Cancel</Button>
			{@render extra?.()}
			<Button variant={danger ? 'danger' : 'primary'} type="submit" data-form={form} {disabled}>{action}</Button>
		{/snippet}
	</KitDialog>
</div>
