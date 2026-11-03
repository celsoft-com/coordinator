<!-- Service Dark Dialog: a native modal <dialog> for one focused task or confirmation. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import IconButton from './IconButton.svelte';
  import { modal } from '../actions/modal.js';

  interface Props {
    /** Bindable. Escape, the close button and a backdrop click set it to false. */
    open?: boolean;
    title: string;
    description?: string;
    /** Lucide icon name shown beside the title. */
    icon?: string;
    /** sm is 400px wide, md is 480px. */
    size?: 'sm' | 'md';
    onclose?: () => void;
    children?: Snippet;
    /** Buttons: cancel first as quiet, then the action. */
    footer?: Snippet;
  }

  let { open = $bindable(false), title, description, icon, size = 'md', onclose, children, footer }: Props = $props();

  const uid = $props.id();

  function close() {
    open = false;
    onclose?.();
  }
</script>

<dialog
  class={['sd-dialog', size === 'sm' && 'sd-dialog-sm']}
  aria-labelledby="sd-dialog-{uid}-title"
  aria-describedby={description ? `sd-dialog-${uid}-desc` : undefined}
  use:modal={{ open, onclose: close }}
>
  <header class="sd-dialog-head">
    {#if icon}<span class="sd-dialog-icon"><Icon name={icon} /></span>{/if}
    <div class="sd-dialog-titles">
      <h2 class="sd-dialog-title" id="sd-dialog-{uid}-title">{title}</h2>
      {#if description}<p class="sd-dialog-sub" id="sd-dialog-{uid}-desc">{description}</p>{/if}
    </div>
    <IconButton icon="x" label="Close" onclick={close} />
  </header>
  {#if children}<div class="sd-dialog-body">{@render children()}</div>{/if}
  {#if footer}<footer class="sd-dialog-foot">{@render footer()}</footer>{/if}
</dialog>
