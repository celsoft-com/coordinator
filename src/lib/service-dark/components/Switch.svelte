<!-- Service Dark Switch: an on/off setting that applies immediately. -->
<script lang="ts">
  interface Props {
    checked?: boolean;
    label?: string;
    disabled?: boolean;
    /** Accessible name when there is no visible label. */
    'aria-label'?: string;
    onchange?: (checked: boolean) => void;
  }

  let { checked = $bindable(false), label, disabled = false, onchange, ...rest }: Props = $props();

  function toggle() {
    checked = !checked;
    onchange?.(checked);
  }
</script>

<label class="sd-switch-row">
  <button
    type="button"
    role="switch"
    class="sd-switch"
    aria-checked={checked}
    {disabled}
    onclick={toggle}
    {...rest}
  ></button>
  {#if label}<span>{label}</span>{/if}
</label>
