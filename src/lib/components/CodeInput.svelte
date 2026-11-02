<script lang="ts">
	/** Service Dark's CodeInput: one box per character, uppercase A to Z and 2 to 9 without 0, O, 1 and I, anything else
	 * ignored. Typing advances, Backspace steps back, arrows move, and a paste fills from the focused box. */
	let {
		length = 6,
		group = 3,
		label,
		hint,
		error,
		value = $bindable(''),
		disabled = false,
		autofocus = false,
		oncomplete
	}: {
		length?: number;
		group?: number;
		label: string;
		hint?: string;
		error?: string;
		value?: string;
		disabled?: boolean;
		autofocus?: boolean;
		oncomplete?: (value: string) => void;
	} = $props();

	const ALLOWED = /[A-HJ-NP-Z2-9]/;
	const cells: HTMLInputElement[] = $state([]);
	const chars = $derived(Array.from({ length }, (_, n) => value[n] ?? ''));

	function clean(text: string): string {
		return [...text.toUpperCase()].filter((c) => ALLOWED.test(c)).join('');
	}

	/** Put typed characters in from box `at` on, the code kept contiguous, then move to the box after them. */
	function setFrom(at: number, typed: string): void {
		if (!typed) return;
		const start = Math.min(at, value.length);
		value = (value.slice(0, start) + typed + value.slice(start + typed.length)).slice(0, length);
		cells[Math.min(start + typed.length, length - 1)]?.focus();
		if (value.length === length) oncomplete?.(value);
	}

	function oninput(at: number, e: Event): void {
		const input = e.target as HTMLInputElement;
		const raw = clean(input.value);
		input.value = chars[at];
		// A box selects its character on focus, so typing replaces it; one typed beside it arrives after it.
		setFrom(at, raw.length > 1 && raw[0] === chars[at] ? raw.slice(1) : raw);
	}

	function onkeydown(at: number, e: KeyboardEvent): void {
		if (e.key === 'Backspace') {
			e.preventDefault();
			const from = chars[at] ? at : Math.max(at - 1, 0);
			value = value.slice(0, from);
			cells[from]?.focus();
		} else if (e.key === 'ArrowLeft') cells[Math.max(at - 1, 0)]?.focus();
		else if (e.key === 'ArrowRight') cells[Math.min(at + 1, length - 1)]?.focus();
	}

	function onpaste(at: number, e: ClipboardEvent): void {
		e.preventDefault();
		setFrom(at, clean(e.clipboardData?.getData('text') ?? ''));
	}

	$effect(() => {
		if (autofocus) cells[0]?.focus();
	});
</script>

<div class="sd-field" role="group" aria-labelledby="code-label">
	<span class="sd-field-label" id="code-label">{label}</span>
	<div class="sd-code">
		{#each chars as c, n (n)}
			{#if group && n > 0 && n % group === 0}<span class="sd-code-sep" aria-hidden="true">-</span>{/if}
			<input class="sd-code-cell" bind:this={cells[n]} value={c} {disabled} name={n === 0 ? 'code' : undefined}
				autocomplete={n === 0 ? 'one-time-code' : 'off'} autocapitalize="characters" spellcheck="false" inputmode="text" maxlength={length}
				aria-label="Character {n + 1} of {length}" aria-invalid={error ? 'true' : undefined}
				oninput={(e) => oninput(n, e)} onkeydown={(e) => onkeydown(n, e)} onpaste={(e) => onpaste(n, e)} onfocus={(e) => (e.target as HTMLInputElement).select()} />
		{/each}
	</div>
	{#if error}<span class="sd-field-error" id="note" role="alert">{error}</span>{:else if hint}<span class="sd-field-hint">{hint}</span>{/if}
</div>
