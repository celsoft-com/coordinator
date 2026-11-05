<script lang="ts">
	import type { Snippet } from 'svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import KitDialog from '#lib/service-dark/components/Dialog.svelte';

	/** A form in the kit's Dialog: its fields and note in the body, Cancel then the one action in the footer, which submits
	 * the form by name since the kit keeps body and footer apart. */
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
		icon?: string;
		action: string;
		danger?: boolean;
		/** The action waits, as while a draft is on its way or a field is not yet valid. */
		disabled?: boolean;
		note?: string;
		size?: 'sm' | 'md';
		open?: boolean;
		onsubmit: (e: SubmitEvent) => void;
		children: Snippet;
		/** A second action, between Cancel and the form's own. */
		extra?: Snippet;
	} = $props();
</script>

<div {id} class="dialog-host">
	<KitDialog bind:open {title} description={sub} {icon} {size}>
		<form id={form} class="dialog-form" {onsubmit}>
			{@render children()}
			<div id="{form}-note" class="form-note" role="status">{note}</div>
		</form>
		{#snippet footer()}
			<Button variant="quiet" data-close={id} onclick={() => (open = false)}>Cancel</Button>
			{@render extra?.()}
			<Button variant={danger ? 'danger' : 'primary'} type="submit" {form} {disabled}>{action}</Button>
		{/snippet}
	</KitDialog>
</div>
