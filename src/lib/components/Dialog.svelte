<script lang="ts">
	import type { ComponentType, Snippet } from 'svelte';
	import { X } from 'lucide-svelte';

	/** Service Dark's Dialog on a native <dialog>: an icon, title and description, the form's fields, and a footer with
	 * Cancel on the left of the one action. Escape, the close button, and Cancel all close it. */
	let {
		id,
		form,
		title,
		sub,
		icon: Icon,
		action,
		danger = false,
		disabled = false,
		note = '',
		size = 'md',
		el = $bindable(),
		onsubmit,
		children
	}: {
		id: string;
		form: string;
		title: string;
		sub?: string;
		// lucide-svelte's icons are class components.
		icon: ComponentType;
		action: string;
		danger?: boolean;
		/** The action waits, as while a draft is on its way or a field is not yet valid. */
		disabled?: boolean;
		note?: string;
		size?: 'sm' | 'md';
		el?: HTMLDialogElement;
		onsubmit: (e: SubmitEvent) => void;
		children: Snippet;
	} = $props();
</script>

<dialog {id} class="sd-dialog" class:sd-dialog-sm={size === 'sm'} bind:this={el} aria-labelledby="{id}-title">
	<form id={form} {onsubmit}>
		<div class="sd-dialog-head">
			<span class="sd-dialog-icon"><Icon class="sd-icon" size={16} strokeWidth={2} /></span>
			<div class="sd-dialog-titles">
				<h2 class="sd-dialog-title" id="{id}-title">{@render label()}</h2>
				{#if sub}<p class="sd-dialog-sub">{sub}</p>{/if}
			</div>
			<button type="button" class="sd-iconbtn" aria-label="Close" onclick={() => el?.close()}><X class="sd-icon" size={16} strokeWidth={2} /></button>
		</div>
		<div class="sd-dialog-body">
			{@render children()}
			<div id="{form}-note" class="form-note" role="status">{note}</div>
		</div>
		<div class="sd-dialog-foot">
			<button type="button" class="sd-btn sd-btn-quiet" data-close={id} onclick={() => el?.close()}>Cancel</button>
			<button class="sd-btn" class:sd-btn-primary={!danger} class:sd-btn-danger={danger} {disabled}>{action}</button>
		</div>
	</form>
</dialog>

{#snippet label()}{title}{/snippet}
