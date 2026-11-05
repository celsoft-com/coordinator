<!-- Service Dark CodeInput: one box per character for pairing and one-time codes. -->
<script lang="ts">
  import { codeInput } from '../actions/codeInput.js';

  interface Props {
    length?: number;
    /** Show a separator every N boxes. 0 for none. */
    group?: number;
    label?: string;
    hint?: string;
    /** One sentence that says what to do next. Marks every box invalid. */
    error?: string;
    /** The typed code, uppercase. Bindable. */
    value?: string;
    /** Form field name. Adds a hidden input so SvelteKit form actions receive the code. */
    name?: string;
    disabled?: boolean;
    autofocus?: boolean;
    /** 'one-time-code' only for a sign-in code sent to the person; 'off' (default) for pairing codes. */
    autocomplete?: 'off' | 'one-time-code';
    oninput?: (value: string) => void;
    oncomplete?: (value: string) => void;
  }

  let {
    length = 6,
    group = 3,
    label,
    hint,
    error,
    value = $bindable(''),
    name,
    disabled = false,
    autofocus = false,
    autocomplete = 'off',
    oninput,
    oncomplete
  }: Props = $props();

  const uid = $props.id();
  const labelId = `sd-code-${uid}`;
  const noteId = `sd-code-${uid}-note`;
  const initial = value.toUpperCase().split('');

  function typed(v: string) {
    value = v;
    oninput?.(v);
  }
</script>

<div class="sd-field">
  {#if label}<span class="sd-field-label" id={labelId}>{label}</span>{/if}
  <div class="sd-code" role="group" aria-labelledby={label ? labelId : undefined} use:codeInput={{ oninput: typed, oncomplete }}>
    {#each { length }, i}
      {#if i > 0 && group && i % group === 0}<span class="sd-code-sep" aria-hidden="true">-</span>{/if}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="sd-code-cell"
        value={initial[i] ?? ''}
        aria-label="Character {i + 1} of {length}"
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error || hint ? noteId : undefined}
        autocomplete={i === 0 ? autocomplete : 'off'}
        data-1p-ignore={autocomplete === 'off' ? true : undefined}
        data-lpignore={autocomplete === 'off' ? 'true' : undefined}
        data-form-type="other"
        autocapitalize="characters"
        spellcheck="false"
        inputmode="text"
        autofocus={autofocus && i === 0}
        {disabled}
      />
    {/each}
  </div>
  {#if name}<input type="hidden" {name} {value} />{/if}
  {#if error}
    <span class="sd-field-error" id={noteId}>{error}</span>
  {:else if hint}
    <span class="sd-field-hint" id={noteId}>{hint}</span>
  {/if}
</div>
