<!-- Service Dark SaveBar: shows unsaved changes with Discard and Save, for edits that apply only when saved. -->
<script lang="ts">
  import Button from './Button.svelte';

  interface Props {
    /** How many changes are unsaved. The bar shows only while there is at least one. */
    changes: number;
    /** True while the save is in flight: both buttons are disabled and Save reads "Saving". */
    saving?: boolean;
    /** One sentence saying why the last save failed and what to do. */
    error?: string;
    /** Save is disabled while false, such as while a change is invalid. */
    valid?: boolean;
    onsave?: () => void;
    ondiscard?: () => void;
  }

  let { changes, saving = false, error, valid = true, onsave, ondiscard }: Props = $props();
</script>

{#if changes > 0}
  <div class="sd-savebar" role="region" aria-label="Unsaved changes">
    <span class="sd-savebar-text" role="status">
      {#if error}<span class="sd-field-error">{error}</span>{:else}{changes === 1 ? '1 unsaved change' : `${changes} unsaved changes`}{/if}
    </span>
    <Button variant="quiet" size="sm" disabled={saving} onclick={() => ondiscard?.()}>Discard</Button>
    <Button variant="primary" size="sm" disabled={saving || !valid} onclick={() => onsave?.()}>{saving ? 'Saving' : 'Save'}</Button>
  </div>
{/if}
