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
    /** Keep the bar in place with no changes too, so Save never moves. Use it where the bar has a fixed spot. */
    persistent?: boolean;
    onsave?: () => void;
    ondiscard?: () => void;
  }

  let { changes, saving = false, error, valid = true, persistent = false, onsave, ondiscard }: Props = $props();
</script>

{#if changes > 0 || persistent}
  <div class={['sd-savebar', persistent && 'sd-savebar-persistent', changes > 0 && 'sd-savebar-dirty', changes > 0 && !valid && 'sd-savebar-invalid']} role="region" aria-label="Unsaved changes">
    <span class="sd-savebar-text" role="status">
      {#if error}<span class="sd-field-error">{error}</span>{:else if changes === 0}No changes{:else if !valid}Fix errors to save{:else}{changes === 1 ? '1 unsaved change' : `${changes} unsaved changes`}{/if}
    </span>
    <Button variant="quiet" size="sm" disabled={saving || changes === 0} onclick={() => ondiscard?.()}>Discard</Button>
    <Button variant="primary" size="sm" disabled={saving || !valid || changes === 0} onclick={() => onsave?.()}>{saving ? 'Saving' : 'Save'}</Button>
  </div>
{/if}
